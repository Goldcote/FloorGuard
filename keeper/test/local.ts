// A FloorGuard of the test's own: a local chain on a free port, the contracts as the repository's own
// scripts deploy them, the people who use them, and a keeper. All it needs is Foundry.
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Abi, type Address, type Hex, createTestClient, createWalletClient, getAddress, http, publicActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { type Deployment, makeChain, namedOutputs, parseDeployment } from "../src/chain.ts";
import { KEEPER_DIR, REPO_DIR, loadConfig } from "../src/config.ts";
import type { Ctx } from "../src/context.ts";
import { type Logger, silentLogger } from "../src/logger.ts";
import { createContext, runOnce } from "../src/runner.ts";
import { type ActionResult, type Finding, type RunReport, TASK_NAMES, type TaskName } from "../src/types.ts";

export const CHAIN_ID = 31337;
// anvil's well-known development keys (accounts 0 to 3); they are public and hold nothing anywhere else
export const KEYS = {
  owner: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  keeper: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  alice: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  bob: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
} as const;
type Who = keyof typeof KEYS;

const installed = (program: string): boolean => {
  try {
    execFileSync(program, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
export const hasFoundry = installed("anvil") && installed("forge");
if (!hasFoundry) console.warn("end-to-end test skipped: it needs anvil and forge (https://getfoundry.sh)");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A port nobody uses. The system picks it from the high numbers, so it is never the 8545 of a chain in use. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Run forge in the repository. When it fails, say what it said. */
function forge(args: string[], env: Record<string, string> = {}): void {
  try {
    execFileSync("forge", args, { cwd: REPO_DIR, stdio: "pipe", env: { ...process.env, ...env } });
  } catch (error) {
    const { stdout, stderr } = error as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(`forge ${args.slice(0, 2).join(" ")} failed:\n${`${stdout ?? ""}\n${stderr ?? error}`.trim().slice(-2_000)}`);
  }
}

const readArtifact = (outDir: string, file: string, name: string) =>
  JSON.parse(readFileSync(join(outDir, file, `${name}.json`), "utf8")) as { abi: Abi; bytecode: { object: Hex }; deployedBytecode: { object: Hex } };

const clientFor = (rpc: string) =>
  createTestClient({ chain: makeChain({ chainId: CHAIN_ID, rpcUrl: rpc }), mode: "anvil", transport: http(rpc), pollingInterval: 50 }).extend(publicActions);

/**
 * A gas limit above the estimate. The bare estimate is not enough for a call that notes the time, such as
 * one that adds to a budget: writing the second that is already there is cheaper than writing the next one,
 * and the clock may tick over between the estimate and the block.
 */
const withRoom = (estimate: bigint) => (estimate * 3n) / 2n;

/** What a run did, for comparing: `contract.function:status` of every action, in order. */
export const results = (report: RunReport): ActionResult[] => report.tasks.flatMap((t) => t.results);
export const calls = (report: RunReport): string[] => results(report).map((r) => `${r.action.contract}.${r.action.functionName}:${r.status}`);
export const findings = (report: RunReport): Finding[] => report.tasks.flatMap((t) => t.findings);

/** Task switches that leave only the named tasks on. */
export const only = (...tasks: TaskName[]): Record<string, string> =>
  Object.fromEntries(TASK_NAMES.map((t) => [`KEEPER_TASK_${t.replace(/[A-Z]/g, "_$&").toUpperCase()}`, tasks.includes(t) ? "on" : "off"]));

/** Its functions can be taken out of it before `startChain`, which has to come before they are called. */
export class Local {
  readonly accounts = Object.fromEntries(Object.entries(KEYS).map(([name, key]) => [name, privateKeyToAccount(key)])) as Record<Who, ReturnType<typeof privateKeyToAccount>>;
  rpc = "";
  /** A folder of this test's own: the deployment file the keeper reads is in it. */
  dir = "";
  test!: ReturnType<typeof clientFor>;
  /** The deployment as the keeper reads it, and the whole file. */
  d!: Deployment;
  json!: Record<string, unknown>;
  /** Gas used by every confirmed action of the keeper. */
  readonly gas: Record<string, bigint[]> = {};
  private anvil: ChildProcess | null = null;
  private readonly abis = new Map<string, Abi>();

  get deploymentFile(): string {
    return join(this.dir, "deployment.json");
  }

  async startChain(): Promise<void> {
    this.dir = mkdtempSync(join(tmpdir(), "floorguard-keeper-"));
    const port = await freePort();
    this.rpc = `http://127.0.0.1:${port}`;
    this.test = clientFor(this.rpc);
    const anvil = spawn("anvil", ["--host", "127.0.0.1", "--port", String(port), "--chain-id", String(CHAIN_ID), "--silent"], { stdio: "ignore" });
    this.anvil = anvil;
    let ended = false;
    anvil.once("error", () => (ended = true)).once("exit", () => (ended = true));
    // a test that is cut short must not leave a chain behind
    process.once("exit", () => anvil.kill());
    for (let i = 0; i < 200 && !ended; i++) {
      if ((await this.test.getChainId().catch(() => null)) === CHAIN_ID) return;
      await sleep(50);
    }
    throw new Error(`anvil did not start on port ${port}`);
  }

  async stop(): Promise<void> {
    const { anvil } = this;
    if (anvil !== null && anvil.exitCode === null) {
      const ended = new Promise((resolve) => anvil.once("exit", resolve));
      anvil.kill();
      await ended;
    }
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    const rows = Object.entries(this.gas)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([call, used]) => `${call.padEnd(26)} ${used.map(String).join(", ")}`);
    console.log(["gas used per keeper action (anvil):", ...rows].join("\n"));
  }

  /** Deploy with script/Deploy.s.sol, whatever this machine's environment or .env asks for otherwise. */
  deploy(profile: "core" | "full"): void {
    // everything the tests read ABIs from, and nothing that somebody may be in the middle of changing
    forge(["build", "src", "script", "test/mocks"]);
    this.script("Deploy", { PROFILE: profile, OWNER: "", GUARDIAN: "", TIMELOCK_DELAY: "" });
    this.d = parseDeployment(this.json);
  }

  /** Bring the deployment to life with script/SeedLocal.s.sol. Returns its test collection. */
  seed(): Address {
    this.script("SeedLocal");
    return getAddress(this.json.demoCollection as string);
  }

  /**
   * Run one of the repository's scripts as the owner. They work on deployments/31337.json, which may be in
   * use for another chain: ours takes its place for the run, and what was there before is put back.
   */
  private script(name: string, env: Record<string, string> = {}): void {
    const shared = join(REPO_DIR, "deployments", `${CHAIN_ID}.json`);
    const before = existsSync(shared) ? readFileSync(shared, "utf8") : null;
    try {
      if (existsSync(this.deploymentFile)) writeFileSync(shared, readFileSync(this.deploymentFile, "utf8"));
      forge(["script", `script/${name}.s.sol`, "--rpc-url", this.rpc, "--broadcast", "--private-key", KEYS.owner], env);
      const written = readFileSync(shared, "utf8");
      writeFileSync(this.deploymentFile, written);
      this.json = JSON.parse(written) as Record<string, unknown>;
    } finally {
      if (before !== null) writeFileSync(shared, before);
      else if (existsSync(shared)) unlinkSync(shared);
    }
  }

  /** Put the runtime code of a contract of test/contracts/Mocks.sol at an address. */
  async place(address: Address, name: string): Promise<void> {
    const out = join(this.dir, "out");
    if (!existsSync(out)) forge(["build", join(KEEPER_DIR, "test", "contracts"), "--out", out, "--cache-path", join(this.dir, "cache")]);
    const artifact = readArtifact(out, "Mocks.sol", name);
    this.abis.set(name, artifact.abi);
    await this.test.setCode({ address, bytecode: artifact.deployedBytecode.object });
  }

  /** Deploy a contract without constructor arguments from Foundry's output, as the owner. */
  create = async (name: string): Promise<Address> => {
    const { abi, bytecode } = readArtifact(join(REPO_DIR, "out"), `${name}.sol`, name);
    const hash = await this.wallet.deployContract({ account: this.accounts.owner, chain: this.test.chain, abi, bytecode: bytecode.object });
    return getAddress((await this.test.waitForTransactionReceipt({ hash })).contractAddress!);
  };

  private get wallet() {
    return createWalletClient({ chain: this.test.chain, transport: http(this.rpc) });
  }

  private abi(name: string): Abi {
    const known = this.abis.get(name) ?? readArtifact(join(REPO_DIR, "out"), `${name}.sol`, name).abi;
    this.abis.set(name, known);
    return known;
  }

  /** Send a transaction as one of the test accounts, or from an address anvil lets us use, and wait for it. */
  send = async (who: Who | Address, to: Address, abiName: string, functionName: string, args: unknown[] = [], value = 0n) => {
    const account = who.startsWith("0x") ? (who as Address) : this.accounts[who as Who];
    const call = { account, address: to, abi: this.abi(abiName), functionName, args, value };
    const gas = withRoom(await this.test.estimateContractGas(call));
    const hash = await this.wallet.writeContract({ ...call, chain: this.test.chain, gas });
    const receipt = await this.test.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${abiName}.${functionName} reverted`);
    return receipt;
  };

  /** Send plain ETH as one of the test accounts. */
  pay = async (who: Who, to: Address, value: bigint): Promise<void> => {
    const payment = { account: this.accounts[who], to, value };
    const gas = withRoom(await this.test.estimateGas(payment));
    const hash = await this.wallet.sendTransaction({ ...payment, chain: this.test.chain, gas });
    const receipt = await this.test.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`paying ${to} failed`);
  };

  read = <T>(to: Address, abiName: string, functionName: string, args: unknown[] = []) =>
    this.test.readContract({ address: to, abi: this.abi(abiName), functionName, args }) as Promise<T>;

  struct = async <T>(to: Address, abiName: string, functionName: string, args: unknown[]) =>
    namedOutputs(this.abi(abiName), functionName, await this.read(to, abiName, functionName, args)) as T;

  now = async (): Promise<bigint> => (await this.test.getBlock()).timestamp;

  /** Mine a block at exactly this time, unless it has passed. The clock goes on from there. */
  warpTo = async (timestamp: bigint): Promise<void> => {
    if (timestamp <= (await this.now())) return;
    await this.test.setNextBlockTimestamp({ timestamp });
    await this.test.mine({ blocks: 1 });
  };

  /** Mine a block exactly this long after the latest one. */
  warp = async (seconds: number): Promise<void> => this.warpTo((await this.now()) + BigInt(seconds));

  /** The environment of a keeper for this deployment. */
  env = (overrides: Record<string, string> = {}): Record<string, string> => ({
    KEEPER_RPC_URL: this.rpc,
    KEEPER_CHAIN_ID: String(CHAIN_ID),
    KEEPER_DEPLOYMENT_FILE: this.deploymentFile,
    KEEPER_MAX_SPEND_PER_RUN_ETH: "1",
    KEEPER_MAX_SPEND_PER_DAY_ETH: "5",
    KEEPER_TX_TIMEOUT_SECONDS: "20",
    ...overrides,
  });

  /** One pass of a keeper as a fresh process would make it: state from the chain, and the cache file if any. */
  keeper = async (overrides: Record<string, string> = {}, key: Hex | null = KEYS.keeper, log: Logger = silentLogger): Promise<{ ctx: Ctx; report: RunReport }> => {
    const env = this.env(overrides);
    if (key) env.KEEPER_PRIVATE_KEY = key;
    const ctx = await createContext(loadConfig(env), log);
    const report = await runOnce(ctx);
    for (const r of results(report)) {
      if (r.status === "confirmed") (this.gas[`${r.action.contract}.${r.action.functionName}`] ??= []).push(r.gasUsed!);
    }
    return { ctx, report };
  };

  /** Run the command line as cron would, with nothing in its environment but the keeper's own settings. */
  run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "src/index.ts", ...args], {
      cwd: KEEPER_DIR,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", ...this.env(env) },
    });

  /** Every transaction the keeper's account has ever sent. */
  sentByKeeper = async () => {
    const sent = [];
    const head = await this.test.getBlockNumber();
    for (let blockNumber = 0n; blockNumber <= head; blockNumber++) {
      const block = await this.test.getBlock({ blockNumber, includeTransactions: true });
      sent.push(...block.transactions.filter((tx) => tx.from.toLowerCase() === this.accounts.keeper.address.toLowerCase()));
    }
    return sent;
  };
}
