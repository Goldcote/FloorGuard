// Shared by the tests that run against a local anvil chain (anvil.test.ts, parity.anvil.test.ts):
// the client, the deployment, and the way src/tx.tsx sends a transaction.
import { createTestClient, encodeAbiParameters, http, keccak256, publicActions, walletActions, type Abi, type Address, type Hex, type TransactionReceipt } from "viem";
import { anvil } from "viem/chains";
import { expect } from "vitest";
import { buybackEngineAbi, errorsAbi } from "../src/generated/abis";
import { deployments } from "../src/deployments";
import type { Call } from "../src/lib/calls";
import { decodeError, type DecodedError } from "../src/lib/errors";
import { gasLimitFor } from "../src/lib/gas";
import { readIsDeployed } from "../src/lib/reads";

export const client = createTestClient({
  mode: "anvil",
  chain: anvil,
  transport: http(process.env.ANVIL_RPC_URL ?? "http://127.0.0.1:8545"),
  // anvil mines instantly; do not wait viem's default 4s between receipt polls.
  pollingInterval: 50,
})
  .extend(publicActions)
  .extend(walletActions);

export const deployment = deployments[anvil.id];
const reachable = await client.getChainId().then(
  (id) => id === anvil.id,
  () => false,
);
/** True when anvil answers and holds a deployed and seeded protocol. */
export const ready = reachable && !!deployment?.demoCollection && (await readIsDeployed(client, deployment));

export const DAY = 86_400;

/** Mirrors the `send` step of src/tx.tsx: simulate with the merged error ABI, then send with the app's gas margin. */
export async function send(account: Address, call: Call): Promise<TransactionReceipt> {
  const request = { ...call, abi: [...call.abi, ...errorsAbi] as Abi, account };
  await client.simulateContract(request);
  const gas = gasLimitFor(await client.estimateContractGas(request));
  const hash = await client.writeContract({ ...request, gas });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    // say why: replay the call on the state just before its block
    const reason = await client.simulateContract({ ...request, blockNumber: receipt.blockNumber - 1n }).then(
      () => "the replay on the previous block succeeds",
      (error) => decodeError(error).message,
    );
    const block = await client.getBlock({ blockNumber: receipt.blockNumber });
    throw new Error(`${call.functionName} was mined but reverted (block ${receipt.blockNumber} at ${block.timestamp}, gas ${receipt.gasUsed}): ${reason}`);
  }
  expect(receipt.status).toBe("success");
  return receipt;
}

/** Simulates a call that must revert and returns what the UI would show. */
export async function revertOf(account: Address, call: Call): Promise<DecodedError> {
  try {
    await client.simulateContract({ ...call, abi: [...call.abi, ...errorsAbi] as Abi, account });
  } catch (error) {
    return decodeError(error);
  }
  throw new Error(`${call.functionName} was expected to revert`);
}

/** A call the UI has no button for (owner settings, mocks), built from a generated ABI. */
export const raw = (address: Address, abi: Abi | readonly unknown[], functionName: string, args: readonly unknown[] = [], value?: bigint): Call => ({
  address,
  abi: abi as Abi,
  functionName,
  args,
  value,
});

/** Mine a block at exactly `timestamp`. */
export async function warpTo(timestamp: number) {
  await client.setNextBlockTimestamp({ timestamp: BigInt(timestamp) });
  await client.mine({ blocks: 1 });
}

export async function timeOf(receipt: TransactionReceipt): Promise<number> {
  return Number((await client.getBlock({ blockNumber: receipt.blockNumber })).timestamp);
}

/** Storage slot of `mapping(address => ...)` number `slot` of a contract, for `collection`. */
const slotFor = (collection: Address, slot: bigint): bigint =>
  BigInt(keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [collection, slot])));
const word = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;

/**
 * Put a collection's bid at a base, as if it had climbed there. On the chain nothing but time raises a
 * bid, and 1 ETH takes more than three days; the raffles and markets of the same chain could not wait
 * for that. So the terms are set the ordinary way, and then where the climb began is written to the
 * engine's storage. Returns when it did.
 */
export async function bidAtBase(owner: Address, engine: Address, collection: Address, base: bigint, max: bigint, growth: number, stepDown: number): Promise<number> {
  const receipt = await send(owner, raw(engine, buybackEngineAbi, "configureBid", [collection, base, max, growth, stepDown, true]));
  const BIDS = 4n;
  // the second word of a `Bid`: `fromPrice` in its low 128 bits, then `lastReset` and the settings
  const index = word(slotFor(collection, BIDS) + 1n);
  const settings = BigInt((await client.getStorageAt({ address: engine, slot: index }))!) >> 128n;
  await client.setStorageAt({ address: engine, index, value: word((settings << 128n) | base) });
  const from = await client.readContract({ address: engine, abi: buybackEngineAbi, functionName: "curvePrice", args: [collection] });
  if (from !== base) throw new Error("BuybackEngine's storage has moved: bidAtBase writes the wrong slot");
  return timeOf(receipt);
}

/** Start a new release week for a collection without moving the clock the other tests rely on. */
export async function newReleaseWeek(vault: Address, collection: Address) {
  const RELEASE_WINDOWS = 20n;
  await client.setStorageAt({ address: vault, index: word(slotFor(collection, RELEASE_WINDOWS)), value: word(0n) });
}

/** ETH an account gained over a transaction it sent itself, the gas it paid added back. */
export async function gained(account: Address, before: bigint, receipt: TransactionReceipt): Promise<bigint> {
  return (await client.getBalance({ address: account })) - before + receipt.gasUsed * receipt.effectiveGasPrice;
}
