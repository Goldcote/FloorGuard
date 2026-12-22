import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Abi, type AbiFunction, type Address, type Hex, concat, encodeFunctionData, parseAbi, toFunctionSelector, zeroAddress, zeroHash } from "viem";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ACTION_CONTRACTS,
  ALLOWED_SELECTORS,
  ALLOWLIST,
  NotAllowedError,
  assertSendable,
  encodeAction,
  isAllowed,
  verifyAbis,
} from "../src/allowlist.ts";
import { loadAbis } from "../src/chain.ts";
import { REPO_DIR } from "../src/config.ts";
import { type AdvancedOrder, SEAPORT, SEAPORT_ABI, encodeBuy } from "../src/seaport.ts";
import { type ActionContract, TARGET_CONTRACTS, type TargetContract } from "../src/types.ts";
import { A, ABIS, ADDRESSES, ALL_OPT_INS, COLLECTION, NO_OPT_INS, sellOrder } from "./helpers.ts";

/** A pledge the factory has confirmed, and the set a sender would hold after asking about it. */
const PLEDGE = A(0x91ed6e);
const PLEDGES: ReadonlySet<Address> = new Set([PLEDGE]);

describe("allowlist", () => {
  it("is exactly these twenty calls", () => {
    // Selectors computed independently with `cast sig`. Adding to the allowlist means changing this too.
    expect(ALLOWED_SELECTORS).toEqual({
      predictionMarket: { resolve: "0x4f896d4f" },
      points: { flushMany: "0x7159ca96" },
      vaultRaffle: { draw: "0x3b304147", resetDraw: "0xe1cfc041", claim: "0x379607f5" },
      lottery: { draw: "0x3b304147", resetDraw: "0xe1cfc041", abort: "0xe50701f4" },
      ticketRaffle: { close: "0x0aebeb4e", settle: "0x8df82800", resetDraw: "0xe1cfc041", abort: "0xe50701f4" },
      games: { refund: "0x278ecde1" },
      vault: {
        sampleFloor: "0x3ab2f409",
        requestUnlockRound: "0x303bb381",
        unlock: "0x6198e339",
        releaseToPlayers: "0xca4bafe2",
        startAuction: "0x065de74c",
      },
      floorSweeper: { sweep: "0x3d434288" },
      floorPledge: { flush: "0x6b9f96ea" },
    });
    expect(Object.values(ALLOWLIST).flat()).toHaveLength(20);
  });

  it("encodes an allowlisted call with no value", () => {
    const call = encodeAction({ contract: "predictionMarket", functionName: "resolve", args: [7n] }, ABIS, ADDRESSES, NO_OPT_INS);
    expect(call.to).toBe(ADDRESSES.predictionMarket);
    expect(call.value).toBe(0n);
    expect(call.data).toBe(encodeFunctionData({ abi: ABIS.predictionMarket, functionName: "resolve", args: [7n] }));
  });

  it("refuses every other function of the hand-written ABIs", () => {
    for (const contract of ACTION_CONTRACTS) {
      const at = contract === "floorPledge" ? { at: PLEDGE } : {};
      for (const item of ABIS[contract].filter((i): i is AbiFunction => i.type === "function")) {
        if (isAllowed(contract, item.name)) continue;
        expect(() => encodeAction({ contract, ...at, functionName: item.name, args: [] }, ABIS, ADDRESSES, ALL_OPT_INS, PLEDGES), `${contract}.${item.name}`).toThrow(
          NotAllowedError,
        );
      }
    }
  });

  it("refuses unknown contracts and prototype names", () => {
    const bad = (contract: string, functionName: string) => () =>
      encodeAction({ contract: contract as TargetContract, functionName, args: [] }, ABIS, ADDRESSES, ALL_OPT_INS);
    expect(bad("treasury", "spend")).toThrow(NotAllowedError);
    expect(bad("buybackEngine", "sell")).toThrow(NotAllowedError);
    expect(bad("vault", "constructor")).toThrow(NotAllowedError);
    expect(bad("vault", "toString")).toThrow(NotAllowedError);
    expect(bad("__proto__", "resolve")).toThrow(NotAllowedError);
  });

  it("keeps abort and startAuction behind their opt-ins", () => {
    const encode = (contract: TargetContract, functionName: string, optIns = NO_OPT_INS) => () =>
      encodeAction({ contract, functionName, args: [1n] }, ABIS, ADDRESSES, optIns);
    expect(encode("lottery", "abort")).toThrow(/opt-in/);
    expect(encode("ticketRaffle", "abort")).toThrow(/opt-in/);
    expect(encode("vault", "startAuction")).toThrow(/opt-in/);
    expect(encode("lottery", "abort", { ...NO_OPT_INS, lotteryAbort: true })).not.toThrow();
    // one opt-in does not open another
    expect(encode("ticketRaffle", "abort", { ...NO_OPT_INS, lotteryAbort: true })).toThrow(/opt-in/);
    expect(encode("vault", "startAuction", { ...NO_OPT_INS, vaultStartAuction: true })).not.toThrow();
    // calls without an opt-in are unaffected
    expect(encode("lottery", "draw")).not.toThrow();
  });

  it("refuses an ABI in which an allowlisted function is payable or has other arguments", () => {
    expect(() => verifyAbis(ABIS)).not.toThrow();
    const payable = { ...ABIS, games: parseAbi(["function refund(uint256 requestId) payable"]) as Abi };
    expect(() => verifyAbis(payable)).toThrow(/payable/);
    const other = { ...ABIS, vault: [...ABIS.vault.filter((i) => !("name" in i) || i.name !== "unlock"), ...parseAbi(["function unlock(address who)"])] as Abi };
    expect(() => verifyAbis(other)).toThrow(/does not match/);
    const missing = { ...ABIS, points: parseAbi(["function flush(address user)"]) as Abi };
    expect(() => verifyAbis(missing)).toThrow(/exactly one/);
    // encodeAction checks mutability again on its own
    expect(() => encodeAction({ contract: "games", functionName: "refund", args: [1n] }, payable, ADDRESSES, NO_OPT_INS)).toThrow(/non-payable/);
  });

  it("knows one payable function, sweep, and expects it to be exactly that", () => {
    // the exception does not reach the pledge, the other call that moves other people's money
    const flush = { ...ABIS, floorPledge: parseAbi(["function flush() payable returns (uint256, uint256)"]) as Abi };
    expect(() => verifyAbis(flush)).toThrow(/floorPledge.flush is payable/);
    const sweep = { ...ABIS, floorSweeper: parseAbi(["function sweep((address,uint256,address,uint256,bytes) p, uint256 minProfit)"]) as Abi };
    expect(() => verifyAbis(sweep)).toThrow(/floorSweeper.sweep is nonpayable/);
  });

  describe("assertSendable, the check on the bytes about to be signed", () => {
    const resolve = encodeFunctionData({ abi: ABIS.predictionMarket, functionName: "resolve", args: [1n] });

    it("accepts an allowlisted selector on its own contract", () => {
      expect(() => assertSendable({ to: ADDRESSES.predictionMarket, data: resolve, value: 0n }, ADDRESSES)).not.toThrow();
      expect(() => assertSendable({ to: ADDRESSES.predictionMarket, data: resolve }, ADDRESSES)).not.toThrow();
    });

    it("refuses any value", () => {
      expect(() => assertSendable({ to: ADDRESSES.predictionMarket, data: resolve, value: 1n }, ADDRESSES)).toThrow(/never sends value/);
    });

    it("refuses a target that is not one of the eight contracts", () => {
      expect(() => assertSendable({ to: A(0xdead), data: resolve, value: 0n }, ADDRESSES)).toThrow(/not a keeper target/);
    });

    it("refuses a selector that is allowlisted for a different contract", () => {
      // resolve() belongs to the prediction market, not the vault
      expect(() => assertSendable({ to: ADDRESSES.vault, data: resolve, value: 0n }, ADDRESSES)).toThrow(/not allowlisted/);
      const unlock = encodeFunctionData({ abi: ABIS.vault, functionName: "unlock", args: [1n] });
      expect(() => assertSendable({ to: ADDRESSES.games, data: unlock, value: 0n }, ADDRESSES)).toThrow(/not allowlisted/);
    });

    it("refuses owner functions, payable functions and empty calldata", () => {
      const governanceUnlock = encodeFunctionData({ abi: ABIS.vault, functionName: "governanceUnlock", args: [1n] });
      expect(() => assertSendable({ to: ADDRESSES.vault, data: governanceUnlock, value: 0n }, ADDRESSES)).toThrow(/not allowlisted/);
      const buy = encodeFunctionData({ abi: ABIS.vault, functionName: "buy", args: [1n] });
      expect(() => assertSendable({ to: ADDRESSES.vault, data: buy, value: 0n }, ADDRESSES)).toThrow(/not allowlisted/);
      expect(() => assertSendable({ to: ADDRESSES.vault, data: "0x", value: 0n }, ADDRESSES)).toThrow(/no selector/);
    });

    it("refuses the Vault's randomness callback and owner-only raffle path, and accepts the new maintenance calls", () => {
      // fulfillRandomness is permissioned to the provider; a keeper calling it could only fail, and must not try
      const fulfill = encodeFunctionData({ abi: ABIS.vault, functionName: "fulfillRandomness", args: [1n, 2n] });
      expect(() => assertSendable({ to: ADDRESSES.vault, data: fulfill, value: 0n }, ADDRESSES)).toThrow(/not allowlisted/);
      const sendToRaffle = encodeFunctionData({ abi: ABIS.vault, functionName: "sendToRaffle", args: [1n] });
      expect(() => assertSendable({ to: ADDRESSES.vault, data: sendToRaffle, value: 0n }, ADDRESSES)).toThrow(/not allowlisted/);
      for (const [functionName, args] of [
        ["sampleFloor", [A(1)]],
        ["requestUnlockRound", []],
        ["releaseToPlayers", [3n]],
      ] as const) {
        const call = encodeAction({ contract: "vault", functionName, args }, ABIS, ADDRESSES, NO_OPT_INS);
        expect(call.to).toBe(ADDRESSES.vault);
        expect(call.value).toBe(0n);
        expect(call.data).toBe(encodeFunctionData({ abi: ABIS.vault, functionName, args } as never));
      }
      // the same selectors are refused on any other target
      const sample = encodeFunctionData({ abi: ABIS.vault, functionName: "sampleFloor", args: [A(1)] });
      expect(() => assertSendable({ to: ADDRESSES.vaultRaffle, data: sample, value: 0n }, ADDRESSES)).toThrow(/not allowlisted/);
    });
  });

  describe("a contract this deployment does not have", () => {
    const { lottery: _lottery, floorSweeper: _floorSweeper, ...core } = ADDRESSES;

    it("cannot be called, by name or by address", () => {
      expect(() => encodeAction({ contract: "lottery", functionName: "draw", args: [1n] }, ABIS, core, ALL_OPT_INS)).toThrow(/this deployment has no lottery/);
      const draw = encodeFunctionData({ abi: ABIS.lottery, functionName: "draw", args: [1n] });
      expect(() => assertSendable({ to: ADDRESSES.lottery, data: draw, value: 0n }, core)).toThrow(/not a keeper target/);
    });

    it("cannot be reached at the zero address, even if that is where the addresses say it is", () => {
      const draw = encodeFunctionData({ abi: ABIS.lottery, functionName: "draw", args: [1n] });
      expect(() => assertSendable({ to: zeroAddress, data: draw, value: 0n }, core)).toThrow(/zero address/);
      const zero = { ...core, lottery: zeroAddress };
      expect(() => assertSendable({ to: zeroAddress, data: draw, value: 0n }, zero)).toThrow(/zero address/);
      expect(() => encodeAction({ contract: "lottery", functionName: "draw", args: [1n] }, ABIS, zero, ALL_OPT_INS)).toThrow(/zero address/);
      // nor as a pledge
      expect(() => assertSendable({ to: zeroAddress, data: ALLOWED_SELECTORS.floorPledge.flush!, value: 0n }, core, new Set([zeroAddress]))).toThrow(/zero address/);
    });
  });

  describe("pledges: flush(), and only to what the factory has confirmed", () => {
    const flush = ALLOWED_SELECTORS.floorPledge.flush!;
    const action = { contract: "floorPledge", at: PLEDGE, functionName: "flush", args: [] } as const;

    it("encodes flush() to a confirmed pledge", () => {
      expect(encodeAction(action, ABIS, ADDRESSES, NO_OPT_INS, PLEDGES)).toEqual({ to: PLEDGE, data: flush, value: 0n });
    });

    it("refuses an address the factory has not confirmed", () => {
      expect(() => encodeAction(action, ABIS, ADDRESSES, ALL_OPT_INS)).toThrow(/not a pledge/);
      expect(() => encodeAction({ ...action, at: A(0xbad) }, ABIS, ADDRESSES, ALL_OPT_INS, PLEDGES)).toThrow(/not a pledge/);
      expect(() => assertSendable({ to: PLEDGE, data: flush, value: 0n }, ADDRESSES)).toThrow(/not a keeper target/);
      expect(() => assertSendable({ to: A(0xbad), data: flush, value: 0n }, ADDRESSES, PLEDGES)).toThrow(/not a keeper target/);
    });

    it("refuses anything but flush() to a confirmed pledge", () => {
      for (const [functionName, args] of [
        ["setPledge", [0]],
        ["lockPledge", [2 ** 40 - 1]],
        ["transferProject", [A(0xbad)]],
        ["acceptProject", []],
        ["withdraw", [A(0xbad)]],
        ["rescueToken", [A(0xbad)]],
        ["rescueNft", [A(0xbad), 1n]],
      ] as const) {
        const data = encodeFunctionData({ abi: ABIS.floorPledge, functionName, args } as never);
        expect(() => encodeAction({ ...action, functionName, args }, ABIS, ADDRESSES, ALL_OPT_INS, PLEDGES), functionName).toThrow(/not on the allowlist/);
        expect(() => assertSendable({ to: PLEDGE, data, value: 0n }, ADDRESSES, PLEDGES), functionName).toThrow(/only ever sent flush\(\)/);
      }
      // calls that are fine elsewhere are not fine here
      const unlock = encodeFunctionData({ abi: ABIS.vault, functionName: "unlock", args: [1n] });
      expect(() => assertSendable({ to: PLEDGE, data: unlock, value: 0n }, ADDRESSES, PLEDGES)).toThrow(/only ever sent flush\(\)/);
      expect(() => assertSendable({ to: PLEDGE, data: "0x", value: 0n }, ADDRESSES, PLEDGES)).toThrow(/no selector/);
    });

    it("refuses flush() with anything behind it, and flush() with ETH", () => {
      expect(() => assertSendable({ to: PLEDGE, data: concat([flush, "0x00"]), value: 0n }, ADDRESSES, PLEDGES)).toThrow(/only ever sent flush\(\)/);
      expect(() => assertSendable({ to: PLEDGE, data: concat([flush, zeroHash]), value: 0n }, ADDRESSES, PLEDGES)).toThrow(/only ever sent flush\(\)/);
      expect(() => assertSendable({ to: PLEDGE, data: flush, value: 1n }, ADDRESSES, PLEDGES)).toThrow(/never sends value/);
    });

    it("does not let flush() out to the other contracts, nor a pledge's address into their actions", () => {
      for (const contract of TARGET_CONTRACTS) {
        expect(() => assertSendable({ to: ADDRESSES[contract], data: flush, value: 0n }, ADDRESSES, PLEDGES), contract).toThrow(/not allowlisted/);
        // not even if someone managed to have it confirmed as a pledge
        expect(() => assertSendable({ to: ADDRESSES[contract], data: flush, value: 0n }, ADDRESSES, new Set([ADDRESSES[contract]])), contract).toThrow(/not allowlisted/);
      }
      const elsewhere = { contract: "vault", at: PLEDGE, functionName: "unlock", args: [1n] } as const;
      expect(() => encodeAction(elsewhere, ABIS, ADDRESSES, ALL_OPT_INS, PLEDGES)).toThrow(/only called where the deployment file says/);
      expect(() => encodeAction({ ...action, at: undefined }, ABIS, ADDRESSES, ALL_OPT_INS, PLEDGES)).toThrow(/has to say which one/);
    });
  });

  describe("sweep: through Seaport 1.6, for the sweeper, at a profit", () => {
    const SWEEPER = ADDRESSES.floorSweeper;
    interface Purchase {
      collection: Address;
      tokenId: bigint;
      market: Address;
      cost: bigint;
      data: Hex;
    }
    const purchase = (over: Partial<Purchase> = {}): Purchase => ({
      collection: COLLECTION,
      tokenId: 7n,
      market: SEAPORT,
      cost: 10n ** 18n,
      data: encodeBuy(sellOrder(), SWEEPER),
      ...over,
    });
    const encode = (p: Purchase, minProfit = 1n, optIns = ALL_OPT_INS) =>
      encodeAction({ contract: "floorSweeper", functionName: "sweep", args: [p, minProfit] }, ABIS, ADDRESSES, optIns);
    const bytes = (p: Purchase, minProfit = 1n) => encodeFunctionData({ abi: ABIS.floorSweeper, functionName: "sweep", args: [p, minProfit] });
    const send = (data: Hex, over: { to?: Address; value?: bigint } = {}) => () => assertSendable({ to: SWEEPER, data, value: 0n, ...over }, ADDRESSES, PLEDGES);
    /** `fulfillAdvancedOrder` with arguments `encodeBuy` never writes. */
    const buy = (over: { order?: AdvancedOrder; resolvers?: unknown[]; conduitKey?: Hex; recipient?: Address } = {}) =>
      encodeFunctionData({
        abi: SEAPORT_ABI,
        functionName: "fulfillAdvancedOrder",
        args: [over.order ?? sellOrder(), (over.resolvers ?? []) as [], over.conduitKey ?? zeroHash, over.recipient ?? SWEEPER],
      });

    it("encodes a purchase through Seaport with no value, and only when the task is on", () => {
      const call = encode(purchase());
      expect(call).toEqual({ to: SWEEPER, data: bytes(purchase()), value: 0n });
      expect(call.data.slice(0, 10)).toBe("0x3d434288");
      expect(() => encode(purchase(), 1n, { ...ALL_OPT_INS, sweep: false })).toThrow(/opt-in/);
    });

    it("refuses any other market, whatever it is called with", () => {
      const seaport15 = "0x00000000000000ADc04C56Bf30aC9d3c0aAF14dC";
      for (const market of [A(0xbad), seaport15, zeroAddress, COLLECTION, SWEEPER, ADDRESSES.vault] as const) {
        expect(() => encode(purchase({ market })), market).toThrow(/only buy through Seaport 1.6/);
        expect(send(bytes(purchase({ market }))), market).toThrow(/only buy through Seaport 1.6/);
      }
    });

    it("refuses any ETH, although the function is payable", () => {
      expect(send(bytes(purchase()))).not.toThrow();
      expect(send(bytes(purchase()), { value: 1n })).toThrow(/never sends value/);
      expect(send(bytes(purchase()), { value: 10n ** 18n })).toThrow(/never sends value/);
    });

    it("refuses to have the NFT sent to anyone but the sweeper", () => {
      for (const recipient of [zeroAddress, A(0xbad), ADDRESSES.vault]) {
        expect(() => encode(purchase({ data: buy({ recipient }) })), recipient).toThrow(/has to go to the sweeper/);
      }
    });

    it("refuses every other call to Seaport", () => {
      const other = parseAbi([
        "function incrementCounter() returns (uint256)",
        "function cancel((address,address,(uint8,address,uint256,uint256,uint256)[],(uint8,address,uint256,uint256,uint256,address)[],uint8,uint256,uint256,bytes32,uint256,bytes32,uint256)[] orders) returns (bool)",
      ]);
      for (const data of [
        "0x",
        "0x3d434288",
        encodeFunctionData({ abi: other, functionName: "incrementCounter" }),
        encodeFunctionData({ abi: other, functionName: "cancel", args: [[]] }),
        // the right function, with what the keeper would not write
        buy({ conduitKey: `0x${"11".repeat(32)}` }),
        buy({ resolvers: [{ orderIndex: 0n, side: 0, index: 0n, identifier: 9n, criteriaProof: [] }] }),
        concat([buy(), "0x00"]),
        concat([buy(), zeroHash]),
        buy().slice(0, -2) as Hex,
      ] as Hex[]) {
        expect(() => encode(purchase({ data })), data.slice(0, 12)).toThrow(/does not read back/);
      }
      expect(() => encode(purchase({ data: buy() }))).not.toThrow();
    });

    it("refuses a sweep that would go through without a profit", () => {
      expect(() => encode(purchase(), 0n)).toThrow(/name the profit/);
      expect(send(bytes(purchase(), 0n))).toThrow(/name the profit/);
    });

    it("refuses bytes that hide anything around the purchase", () => {
      const good = bytes(purchase());
      expect(send(concat([good, "0x00"]))).toThrow(/does not read back/);
      expect(send(concat([good, zeroHash]))).toThrow(/does not read back/);
      expect(send(good.slice(0, -64) as Hex)).toThrow(/does not read back/);
      expect(send("0x3d434288")).toThrow(/does not read back/);
      // the same bytes in capitals are the same bytes
      expect(send(`0x${good.slice(2).toUpperCase()}`)).not.toThrow();
    });

    it("is refused by every other contract, and as a pledge", () => {
      for (const contract of TARGET_CONTRACTS) {
        if (contract === "floorSweeper") continue;
        expect(send(bytes(purchase()), { to: ADDRESSES[contract] }), contract).toThrow(/not allowlisted/);
      }
      expect(send(bytes(purchase()), { to: PLEDGE })).toThrow(/only ever sent flush\(\)/);
      const callback = encodeFunctionData({ abi: ABIS.floorSweeper, functionName: "onMorphoFlashLoan", args: [1n, "0x"] });
      expect(send(callback)).toThrow(/not allowlisted/);
    });
  });

  // The real ABIs. Left out where nobody has run `forge build`, but never on GitHub.
  const built = existsSync(join(REPO_DIR, "out", "Vault.sol", "Vault.json")) || Boolean(process.env.CI);
  if (!built) console.warn("the allowlist against the real contracts is skipped: it needs `forge build` in the repository root");
  describe.skipIf(!built)("against Foundry's out/", () => {
    let targets: Record<ActionContract, Abi>;
    // Not in the block itself: that runs even when the block is skipped.
    beforeAll(() => {
      const abis = loadAbis(join(REPO_DIR, "out"));
      targets = Object.fromEntries(ACTION_CONTRACTS.map((c) => [c, abis[c]])) as Record<ActionContract, Abi>;
    });

    it("every allowlisted function exists, matches its signature and, but for sweep, is non-payable", () => {
      expect(() => verifyAbis(targets)).not.toThrow();
    });

    it("refuses every function of a pledge but flush()", () => {
      const functions = targets.floorPledge.filter((i): i is AbiFunction => i.type === "function");
      const refused = functions.filter((item) => {
        try {
          assertSendable({ to: PLEDGE, data: toFunctionSelector(item), value: 0n }, ADDRESSES, PLEDGES);
          return false;
        } catch (error) {
          return error instanceof NotAllowedError;
        }
      });
      expect(functions.filter((item) => !refused.includes(item)).map((item) => item.name)).toEqual(["flush"]);
      expect(refused.length).toBeGreaterThan(20);
    });

    it("refuses every function of the eight contracts that is not allowlisted", () => {
      let refused = 0;
      for (const contract of TARGET_CONTRACTS) {
        for (const item of targets[contract].filter((i): i is AbiFunction => i.type === "function")) {
          const allowed = Object.values(ALLOWED_SELECTORS[contract]).includes(toFunctionSelector(item));
          if (allowed) continue;
          refused++;
          expect(() => assertSendable({ to: ADDRESSES[contract], data: toFunctionSelector(item), value: 0n }, ADDRESSES), `${contract}.${item.name}`).toThrow(
            NotAllowedError,
          );
        }
      }
      expect(refused).toBeGreaterThan(100);
    });
  });
});
