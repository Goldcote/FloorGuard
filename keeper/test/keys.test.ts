// What the keeper does with the two things it must never give away: its private key and the API key.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { ConfigError, describeConfig, loadConfig, mergeConfigFile } from "../src/config.ts";
import { encryptKeystore } from "../src/keystore.ts";
import { jsonSafe } from "../src/logger.ts";
import { Secret } from "../src/secret.ts";
import { A } from "./helpers.ts";

// anvil's well-known development key #1 and its address
const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const API_KEY = "0123456789abcdef0123456789abcdef";
const on = (chainId: number, env: Record<string, string | undefined> = {}): Record<string, string | undefined> => ({
  KEEPER_RPC_URL: "http://127.0.0.1:8547",
  KEEPER_CHAIN_ID: String(chainId),
  ...env,
});

const dir = mkdtempSync(join(tmpdir(), "floorguard-keeper-keys-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a private key in the clear", () => {
  it("is accepted on local chains and the well-known test networks", () => {
    for (const chainId of [31337, 1337, 11155111, 84532, 17000, 560048, 421614, 11155420]) {
      expect(loadConfig(on(chainId, { KEEPER_PRIVATE_KEY: KEY })).account!.address, String(chainId)).toBe(ADDRESS);
    }
  });

  it("is refused everywhere else, with the way to a keystore and without the key", () => {
    // Ethereum, OP, BNB, Gnosis, Polygon, Base, Arbitrum, Avalanche, and a chain nobody has heard of
    for (const chainId of [1, 10, 56, 100, 137, 8453, 42161, 43114, 987_654_321]) {
      for (const extra of [{}, { KEEPER_DRY_RUN: "true" }]) {
        let message = "";
        try {
          loadConfig(on(chainId, { KEEPER_PRIVATE_KEY: KEY, ...extra }));
        } catch (error) {
          expect(error).toBeInstanceOf(ConfigError);
          message = (error as Error).message;
        }
        expect(message, String(chainId)).toContain(`chain ${chainId}`);
        expect(message).toContain("cast wallet import");
        expect(message).toContain("KEEPER_KEYSTORE");
        expect(message.toLowerCase()).not.toContain(KEY.slice(2, 20));
      }
    }
  });

  it("is refused before anything is done with it, whatever it looks like", () => {
    expect(() => loadConfig(on(1, { KEEPER_PRIVATE_KEY: "not a key" }))).toThrow(/cast wallet import/);
    expect(() => loadConfig(on(1, { KEEPER_PRIVATE_KEY: KEY, KEEPER_KEYSTORE: "k.json" }))).toThrow(/cast wallet import/);
  });

  it("is not needed there: a keystore works on every chain", () => {
    const file = join(dir, "floorguard-keeper");
    writeFileSync(file, encryptKeystore(KEY, "correct horse"));
    for (const chainId of [1, 8453, 31337]) {
      const config = loadConfig(on(chainId, { KEEPER_KEYSTORE: file, KEEPER_KEYSTORE_PASSWORD: "correct horse" }));
      expect(config.account!.address).toBe(ADDRESS);
      expect(config.dryRun).toBe(false);
    }
    // and without any key the keeper still runs, sending nothing
    expect(loadConfig(on(1)).dryRun).toBe(true);
  });
});

describe("the secrets in the environment", () => {
  it("are gone from it after start-up, also when start-up fails", () => {
    const secrets = { KEEPER_PRIVATE_KEY: KEY, KEEPER_KEYSTORE_PASSWORD: "correct horse", KEEPER_OPENSEA_API_KEY: API_KEY };
    const good = on(31337, secrets);
    loadConfig(good, { scrub: true });
    const refused = on(1, secrets);
    expect(() => loadConfig(refused, { scrub: true })).toThrow(/cast wallet import/);
    const broken = on(31337, { ...secrets, KEEPER_MAX_FEE_GWEI: "lots" });
    expect(() => loadConfig(broken, { scrub: true })).toThrow(/decimal/);
    for (const env of [good, refused, broken]) {
      for (const name of Object.keys(secrets)) expect(Object.hasOwn(env, name), name).toBe(false);
    }
  });

  it("are refused in a config file, the API key like the others", () => {
    const file = join(dir, "keeper.json");
    for (const name of ["KEEPER_PRIVATE_KEY", "KEEPER_KEYSTORE_PASSWORD", "KEEPER_OPENSEA_API_KEY"]) {
      writeFileSync(file, JSON.stringify({ [name]: API_KEY }));
      expect(() => mergeConfigFile({ KEEPER_CONFIG: file }), name).toThrow(/must not be in a config file/);
    }
  });
});

describe("the OpenSea API key", () => {
  const SWEEP = { KEEPER_TASK_SWEEP: "true", KEEPER_OPENSEA_API_KEY: API_KEY };

  it("never shows, however the configuration is printed", () => {
    const config = loadConfig(on(1, SWEEP));
    expect(config.openseaApiKey!.reveal()).toBe(API_KEY);
    const printed = [
      JSON.stringify(config, jsonSafe),
      JSON.stringify(describeConfig(config), jsonSafe),
      inspect(config, { depth: 10, showHidden: true }),
      `${config.openseaApiKey}`,
      String([config.openseaApiKey]),
      JSON.stringify({ ...config.openseaApiKey }),
      inspect(new Error("x", { cause: config.openseaApiKey })),
    ];
    for (const text of printed) expect(text).not.toContain(API_KEY);
    expect(describeConfig(config).openseaApiKey).toBe("set");
    expect(describeConfig(loadConfig(on(1))).openseaApiKey).toBe("not set");
    expect(JSON.stringify(new Secret("x"))).toBe('"(secret)"');
  });

  it("is needed for the sweep, and not echoed when it is malformed", () => {
    expect(() => loadConfig(on(1, { KEEPER_TASK_SWEEP: "true" }))).toThrow(/needs KEEPER_OPENSEA_API_KEY/);
    expect(loadConfig(on(1, SWEEP)).tasks.sweep).toBe(true);
    // having a key is not asking for the sweep
    expect(loadConfig(on(1, { KEEPER_OPENSEA_API_KEY: API_KEY })).tasks.sweep).toBe(false);
    for (const bad of [`${API_KEY}\nx-other: 1`, `${API_KEY} ${API_KEY}`, `${API_KEY}é`]) {
      let message = "";
      try {
        loadConfig(on(1, { ...SWEEP, KEEPER_OPENSEA_API_KEY: bad }));
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/KEEPER_OPENSEA_API_KEY/);
      expect(message).not.toContain(API_KEY);
    }
  });

  it("only goes to an encrypted address, or to this machine", () => {
    const url = (raw: string) => loadConfig(on(1, { ...SWEEP, KEEPER_OPENSEA_URL: raw })).openseaUrl;
    expect(loadConfig(on(1, SWEEP)).openseaUrl).toBe("https://api.opensea.io");
    expect(url("https://proxy.example.org/opensea/")).toBe("https://proxy.example.org/opensea");
    expect(url("http://127.0.0.1:9000")).toBe("http://127.0.0.1:9000");
    for (const bad of ["http://api.opensea.io", "http://127.0.0.1.example.org", "ftp://127.0.0.1", "api.opensea.io", "//x"]) {
      expect(() => url(bad), bad).toThrow(/KEEPER_OPENSEA_URL/);
    }
  });

  it("goes with OpenSea's name for the chain, and the sweep does not start without one", () => {
    const chain = (chainId: number, env = {}) => loadConfig(on(chainId, { ...SWEEP, ...env })).openseaChain;
    expect([1, 10, 8453, 42161].map((id) => chain(id))).toEqual(["ethereum", "optimism", "base", "arbitrum"]);
    expect(() => chain(31337)).toThrow(/OpenSea's name for chain 31337/);
    expect(chain(31337, { KEEPER_OPENSEA_CHAIN: "ethereum" })).toBe("ethereum");
    for (const bad of ["../x", "Ethereum", "a/b", "a b"]) expect(() => chain(1, { KEEPER_OPENSEA_CHAIN: bad }), bad).toThrow(/KEEPER_OPENSEA_CHAIN/);
    // without the sweep, none of this is asked for
    expect(loadConfig(on(31337)).openseaChain).toBeNull();
  });
});

it("the new settings have the documented defaults", () => {
  expect(loadConfig(on(1))).toMatchObject({
    pledgeMinWei: 10n ** 16n,
    pledgeGasMultiple: 10n,
    sweepMinProfitWei: 5n * 10n ** 15n,
    sweepGas: 800_000n,
    sweepCollections: [],
    atBudgetWarnSeconds: 604_800n,
  });
  const set = loadConfig(on(1, { KEEPER_PLEDGE_MIN_ETH: "0.5", KEEPER_PLEDGE_GAS_MULTIPLE: "0", KEEPER_SWEEP_MIN_PROFIT_ETH: "0", KEEPER_SWEEP_COLLECTIONS: `${A(1)}, ${A(2)},${A(1)}` }));
  expect(set).toMatchObject({ pledgeMinWei: 5n * 10n ** 17n, pledgeGasMultiple: 0n, sweepMinProfitWei: 0n });
  // the same collection twice would mean two sweeps in one pass
  expect(set.sweepCollections).toEqual([A(1), A(2)]);
});
