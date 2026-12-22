// What the app says about a public network: which networks it offers, what it recognises by its code, and
// the amounts it starts with where everything is a thousand times smaller than on a real one.
import { existsSync, readFileSync } from "node:fs";
import { formatEther, type Hex } from "viem";
import { base, baseSepolia, mainnet, sepolia } from "viem/chains";
import { describe, expect, it } from "vitest";
import { liveChains, namesOf, publicChains } from "../src/chains";
import { firstBlock } from "../src/deployments";
import { chainlinkAdapterCode, timelockCode } from "../src/generated/codes";
import { deployments } from "../src/generated/addresses";
import { betNumber, fixed } from "../src/lib/format";
import { maxGameWager, maxSlotsWager, startingWager, type GamesState } from "../src/lib/reads";
import { fingerprint, isDelegatedKey, isKnownCode } from "../src/lib/knownCode";

describe("networks", () => {
  it("offers only networks that have contracts, and all of them while none has", () => {
    const recorded = [mainnet, base, sepolia, baseSepolia].filter((chain) => deployments[chain.id]).map((chain) => chain.id);
    expect(liveChains.map((chain) => chain.id)).toEqual(recorded);
    expect(publicChains.map((chain) => chain.id)).toEqual(recorded.length ? recorded : [mainnet.id, base.id, sepolia.id, baseSepolia.id]);
  });

  it("names them in a sentence", () => {
    expect(namesOf([])).toBe("");
    expect(namesOf([baseSepolia])).toBe("the Base Sepolia test network");
    expect(namesOf([mainnet, baseSepolia])).toBe("Ethereum and the Base Sepolia test network");
    expect(namesOf([mainnet, base, sepolia])).toBe("Ethereum, Base and the Sepolia test network");
  });

  it("reads a deployment's history from its first block", () => {
    const some = { deployBlock: 74_973_494 } as Parameters<typeof firstBlock>[0];
    expect(firstBlock(some)).toBe(74_973_494n);
    expect(firstBlock({} as Parameters<typeof firstBlock>[0])).toBe(0n);
    for (const chain of liveChains) expect(deployments[chain.id]!.deployBlock).toBeGreaterThan(0);
  });
});

// Three of these read compiled contracts. They are left out where nobody has run `forge build`, but never on GitHub.
const built = existsSync(new URL("../../out/ChainlinkVRFRandomness.sol", import.meta.url)) || Boolean(process.env.CI);
if (!built) console.warn("three tests of recognising a contract by its code are skipped: they need `forge build` in the repository root");

describe("recognising a contract by its code", () => {
  const artifact = (name: string) => JSON.parse(readFileSync(new URL(`../../out/${name}.sol/${name}.json`, import.meta.url), "utf8")).deployedBytecode.object as Hex;
  const write = (code: Hex, at: number, bytes: string) => `${code.slice(0, 2 + at * 2)}${bytes}${code.slice(2 + at * 2 + bytes.length)}` as Hex;

  it.skipIf(!built)("knows the adapter whatever it was built for", () => {
    let code = artifact("ChainlinkVRFRandomness");
    expect(isKnownCode(code, chainlinkAdapterCode)).toBe(true);
    for (const [start, length] of chainlinkAdapterCode.holes) code = write(code, start, "ab".repeat(length));
    expect(isKnownCode(code, chainlinkAdapterCode)).toBe(true);
  });

  it.skipIf(!built)("does not know it with one other byte, nor another contract, nor nothing", () => {
    const code = artifact("ChainlinkVRFRandomness");
    const [first] = chainlinkAdapterCode.holes[0];
    for (const at of [0, 100, first - 1, first + 32, code.length / 2 - 60]) {
      const other = write(code, at, code.slice(2 + at * 2, 4 + at * 2) === "5b" ? "00" : "5b");
      expect(isKnownCode(other, chainlinkAdapterCode), `byte ${at}`).toBe(false);
    }
    expect(isKnownCode(artifact("MockRandomness"), chainlinkAdapterCode)).toBe(false);
    expect(isKnownCode(artifact("TimelockController"), chainlinkAdapterCode)).toBe(false);
    expect(isKnownCode(undefined, chainlinkAdapterCode)).toBe(false);
    expect(isKnownCode("0x", chainlinkAdapterCode)).toBe(false);
  });

  it.skipIf(!built)("does not mind another comment in the source, which only changes the compiler's note at the end", () => {
    const code = artifact("TimelockController");
    expect(isKnownCode(code, timelockCode)).toBe(true);
    expect(isKnownCode(write(code, code.length / 2 - 1 - 30, "00".repeat(8)), timelockCode)).toBe(true);
  });

  it("copes with code that is all note", () => {
    expect(fingerprint("0xffff", [])).toMatch(/^0x[0-9a-f]{64}$/);
    expect(fingerprint("0x00", [])).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("takes a key with borrowed code for a key", () => {
    expect(isDelegatedKey("0xEF010063c0c19a282a1b52b07dd5a65b58948a07dae32b")).toBe(true);
    expect(isDelegatedKey("0x6080")).toBe(false);
    expect(isDelegatedKey(undefined)).toBe(false);
  });
});

describe("amounts on a test network", () => {
  it("starts with a wager the house can take", () => {
    const eth = (min: bigint, max: bigint | undefined) => formatEther(startingWager(min, max));
    expect(eth(10n ** 15n, 10n ** 17n)).toBe("0.01");
    expect(eth(10n ** 15n, undefined)).toBe("0.01");
    expect(eth(10n ** 12n, 2n * 10n ** 14n)).toBe("0.0001");
    expect(eth(10n ** 12n, 4n * 10n ** 12n)).toBe("0.000002");
    expect(eth(10n ** 12n, 11n * 10n ** 14n)).toBe("0.0005");
    expect(eth(10n ** 12n, 0n)).toBe("0.000001"); // nothing fits: the field then says why
    expect(eth(10n ** 17n, 10n ** 18n)).toBe("0.1");
  });

  it("does so for every size of bankroll, in every game", () => {
    for (const bankroll of [10n ** 16n, 2n * 10n ** 16n, 10n ** 18n, 50n * 10n ** 18n]) {
      const g = { bankroll, houseFunds: bankroll, reserved: 0n, openWagers: 0n, edgeBps: 200n, minBet: 10n ** 12n, maxExposureBps: 100n, maxWagerBps: 100n, maxTotalExposureBps: 2_000n, maxOpenWagersBps: 2_000n } as unknown as GamesState;
      for (const max of [maxGameWager(g, 5_000), maxSlotsWager(g)]) {
        const wager = startingWager(g.minBet, max);
        expect(wager <= max! && wager >= g.minBet, `${bankroll} ${max} ${wager}`).toBe(true);
      }
    }
  });

  it("keeps Chainlink's bet numbers short", () => {
    expect(betNumber(7n)).toBe("7");
    expect(betNumber(800_000_001n)).toBe("800000001");
    expect(betNumber(56_849_849_416_183_970n)).toBe("5684…3970");
    expect(betNumber(2n ** 256n - 1n)).toBe("1157…9935");
  });

  it("never shows a small amount as nothing", () => {
    expect(fixed(1.5)).toBe("1.50");
    expect(fixed(0.5)).toBe("0.50");
    expect(fixed(0.0015)).toBe("0.0015");
    expect(fixed(0.00009, 3)).toBe("0.000090");
    expect(fixed(0)).toBe("0.00");
    expect(fixed(1234.5678, 1)).toBe("1234.6");
  });
});
