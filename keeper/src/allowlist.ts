// The only place that says what the keeper is allowed to send.
//
// Every entry is a permissionless maintenance function, and no call ever carries ETH. The signatures are
// written out here, by hand, so that the allowlist does not depend on whatever ABI files happen to be on
// disk: an ABI that disagrees with a signature below is refused at start-up.
//
// Two entries need more than a contract and a function name. `flush` goes to pledges, which no file lists:
// an address counts as one only after the deployment's own factory has said so in this run. `sweep` hands
// calldata on to a marketplace: it may only buy through Seaport 1.6, for the sweeper itself, at a profit.
import {
  type Abi,
  type AbiFunction,
  type Address,
  type Hex,
  decodeFunctionData,
  encodeFunctionData,
  getAbiItem,
  isAddressEqual,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { SEAPORT, recipientOfBuy } from "./seaport.ts";
import { TARGET_CONTRACTS, type Action, type ActionContract, type TargetContract } from "./types.ts";

export const ALLOWLIST = {
  predictionMarket: ["resolve(uint256)"],
  points: ["flushMany(address[])"],
  vaultRaffle: ["draw(uint256)", "resetDraw(uint256)", "claim(uint256)"],
  lottery: ["draw(uint256)", "resetDraw(uint256)", "abort(uint256)"],
  ticketRaffle: ["close(uint256)", "settle(uint256)", "resetDraw(uint256)", "abort(uint256)"],
  games: ["refund(uint256)"],
  vault: [
    "sampleFloor(address)",
    "requestUnlockRound()",
    "unlock(uint256)",
    "releaseToPlayers(uint256)",
    "startAuction(uint256)",
  ],
  floorSweeper: ["sweep((address,uint256,address,uint256,bytes),uint256)"],
  floorPledge: ["flush()"],
} as const satisfies Record<ActionContract, readonly string[]>;

export const ACTION_CONTRACTS: readonly ActionContract[] = [...TARGET_CONTRACTS, "floorPledge"];

/** Calls that are on the allowlist but still need an explicit opt-in in the configuration. */
export interface OptIns {
  lotteryAbort: boolean;
  ticketRaffleAbort: boolean;
  vaultStartAuction: boolean;
  sweep: boolean;
}

const OPT_IN_OF: Record<string, keyof OptIns | undefined> = {
  "lottery.abort": "lotteryAbort",
  "ticketRaffle.abort": "ticketRaffleAbort",
  "vault.startAuction": "vaultStartAuction",
  "floorSweeper.sweep": "sweep",
};

/**
 * The one listed function that is payable: `sweep` takes ETH from callers who bring their own. The keeper
 * does not, here as everywhere: the value stays zero and the sweeper borrows the price.
 */
const PAYABLE = "floorSweeper.sweep";
const mutabilityOf = (contract: ActionContract, functionName: string) =>
  `${contract}.${functionName}` === PAYABLE ? "payable" : "nonpayable";

export class NotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotAllowedError";
  }
}

/** Where each contract is. One that the deployment does not have is not in it, and cannot be called. */
export type TargetAddresses = Partial<Record<TargetContract, Address>>;

const NO_PLEDGES: ReadonlySet<Address> = new Set();
const has = (pledges: ReadonlySet<Address>, address: Address) => [...pledges].some((pledge) => isAddressEqual(pledge, address));

const nameOf = (signature: string) => signature.slice(0, signature.indexOf("("));

/** contract -> function name -> 4-byte selector */
export const ALLOWED_SELECTORS: Record<ActionContract, Record<string, Hex>> = Object.fromEntries(
  ACTION_CONTRACTS.map((contract) => [
    contract,
    Object.fromEntries(ALLOWLIST[contract].map((s) => [nameOf(s), toFunctionSelector(s)])),
  ]),
) as Record<ActionContract, Record<string, Hex>>;

export function isAllowed(contract: string, functionName: string): contract is ActionContract {
  const entry = (ALLOWED_SELECTORS as Record<string, Record<string, Hex> | undefined>)[contract];
  return entry !== undefined && Object.hasOwn(entry, functionName);
}

/**
 * Check, once at start-up, that each allowlisted function exists in the ABI read from disk with exactly
 * the allowlisted signature and is non-payable (`sweep` alone is payable). Throws otherwise.
 */
export function verifyAbis(abis: Record<ActionContract, Abi>): void {
  for (const contract of ACTION_CONTRACTS) {
    for (const signature of ALLOWLIST[contract]) {
      const name = nameOf(signature);
      const matches = abis[contract].filter(
        (item): item is AbiFunction => item.type === "function" && item.name === name,
      );
      if (matches.length !== 1) {
        throw new NotAllowedError(`${contract}: expected exactly one function named ${name} in the ABI`);
      }
      const item = matches[0]!;
      if (toFunctionSelector(item) !== toFunctionSelector(signature)) {
        throw new NotAllowedError(`${contract}.${name}: ABI does not match the allowlisted ${signature}`);
      }
      if (item.stateMutability !== mutabilityOf(contract, name)) {
        throw new NotAllowedError(`${contract}.${name} is ${item.stateMutability}; only non-payable calls are sent`);
      }
    }
  }
}

export interface EncodedCall {
  to: Address;
  data: Hex;
  /** Always zero. The keeper never sends value. */
  value: 0n;
}

/**
 * Turn an action into calldata, refusing anything that is not on the allowlist or not opted in, and any
 * contract this deployment does not have. `pledges` are the addresses the factory confirmed in this run.
 */
export function encodeAction(
  action: Pick<Action, "contract" | "at" | "functionName" | "args">,
  abis: Record<ActionContract, Abi>,
  addresses: TargetAddresses,
  optIns: OptIns,
  pledges: ReadonlySet<Address> = NO_PLEDGES,
): EncodedCall {
  const { contract, functionName } = action;
  if (!isAllowed(contract, functionName)) {
    throw new NotAllowedError(`${contract}.${functionName} is not on the allowlist`);
  }
  const optIn = OPT_IN_OF[`${contract}.${functionName}`];
  if (optIn !== undefined && !optIns[optIn]) {
    throw new NotAllowedError(`${contract}.${functionName} is opt-in and ${optIn} is off`);
  }
  const item = getAbiItem({ abi: abis[contract], name: functionName }) as AbiFunction | undefined;
  const mutability = mutabilityOf(contract, functionName);
  if (!item || item.type !== "function" || item.stateMutability !== mutability) {
    throw new NotAllowedError(`${contract}.${functionName} is not a ${mutability === "payable" ? "payable" : "non-payable"} function in the ABI`);
  }
  const data = encodeFunctionData({ abi: [item], functionName, args: action.args as unknown[] });
  const call: EncodedCall = { to: addressOf(action, addresses, pledges), data, value: 0n };
  assertSendable(call, addresses, pledges);
  return call;
}

/** Where an action goes. Only a pledge may be named by its address; everything else is looked up. */
function addressOf({ contract, at }: Pick<Action, "contract" | "at">, addresses: TargetAddresses, pledges: ReadonlySet<Address>): Address {
  if (contract === "floorPledge") {
    if (at === undefined) throw new NotAllowedError("an action for a pledge has to say which one");
    if (!has(pledges, at)) throw new NotAllowedError(`${at} is not a pledge that this deployment's factory has confirmed`);
    return at;
  }
  if (at !== undefined) throw new NotAllowedError(`${contract} is only called where the deployment file says it is`);
  const address = addresses[contract];
  if (address === undefined) throw new NotAllowedError(`this deployment has no ${contract}`);
  return address;
}

/**
 * The last check before anything is signed. It looks only at the bytes about to be sent: no value is
 * attached, and the target is either one of the deployment's own contracts, with a selector allowlisted
 * for it, or a pledge the factory confirmed in this run, with `flush()` and nothing else.
 */
export function assertSendable(
  call: { to: Address; data: Hex; value?: bigint },
  addresses: TargetAddresses,
  pledges: ReadonlySet<Address> = NO_PLEDGES,
): void {
  if (call.value !== undefined && call.value !== 0n) {
    throw new NotAllowedError("the keeper never sends value");
  }
  if (call.data.length < 10) throw new NotAllowedError("calldata has no selector");
  if (isAddressEqual(call.to, zeroAddress)) throw new NotAllowedError("the zero address is not a keeper target");
  const data = call.data.toLowerCase() as Hex;
  const selector = data.slice(0, 10);
  // several keys may share an address only by misconfiguration; accept the call if any of them allows it
  const targets = TARGET_CONTRACTS.filter((c) => addresses[c] !== undefined && isAddressEqual(addresses[c], call.to));
  if (targets.length === 0) {
    if (!has(pledges, call.to)) throw new NotAllowedError(`${call.to} is not a keeper target`);
    if (data !== ALLOWED_SELECTORS.floorPledge.flush) {
      throw new NotAllowedError(`a pledge is only ever sent flush(), selector ${selector} is not allowlisted for ${call.to}`);
    }
    return;
  }
  const ok = targets.some((c) => Object.values(ALLOWED_SELECTORS[c]).includes(selector as Hex));
  if (!ok) throw new NotAllowedError(`selector ${selector} is not allowlisted for ${call.to}`);
  if (selector === ALLOWED_SELECTORS.floorSweeper.sweep) assertSweep(data, call.to);
}

const SWEEP_ABI = parseAbi([
  "struct Purchase { address collection; uint256 tokenId; address market; uint256 cost; bytes data; }",
  "function sweep(Purchase p, uint256 minProfit) payable returns (uint256 profit)",
]);

/** A sweep buys through Seaport 1.6 or not at all, has the NFT sent to the sweeper, and names a profit. */
function assertSweep(data: Hex, sweeper: Address): void {
  let market: Address;
  let recipient: Address | null;
  let minProfit: bigint;
  try {
    const { args } = decodeFunctionData({ abi: SWEEP_ABI, data });
    const [purchase] = args;
    // the bytes have to be exactly what these arguments encode to: nothing hidden behind or between them
    if (encodeFunctionData({ abi: SWEEP_ABI, functionName: "sweep", args }) !== data) throw new Error("not a plain sweep");
    ({ market } = purchase);
    minProfit = args[1];
    recipient = isAddressEqual(market, SEAPORT) ? recipientOfBuy(purchase.data) : null;
  } catch {
    throw new NotAllowedError("the sweep does not read back as one plain purchase");
  }
  if (recipient === null) throw new NotAllowedError(`a sweep may only buy through Seaport 1.6 (${SEAPORT}), not ${market}`);
  if (!isAddressEqual(recipient, sweeper)) {
    throw new NotAllowedError(`the NFT of a sweep has to go to the sweeper, not to ${recipient}`);
  }
  if (minProfit === 0n) throw new NotAllowedError("a sweep has to name the profit below which it reverts");
}
