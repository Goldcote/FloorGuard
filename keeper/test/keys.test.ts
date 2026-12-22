// What the keeper does with the one thing it must never give away: its private key.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.ts";
import { encryptKeystore } from "../src/keystore.ts";

// anvil's well-known development key #1 and its address
const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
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
    const secrets = { KEEPER_PRIVATE_KEY: KEY, KEEPER_KEYSTORE_PASSWORD: "correct horse" };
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
});
