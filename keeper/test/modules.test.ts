// Deployments that lack some modules: PROFILE=core has nothing but the floor itself, and older files do
// not know the pledge factory and the sweeper.
import { type PublicClient, zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import { type Abis, type Deployment, OPTIONAL_MODULES, Reader, isPresent, parseDeployment, targetAddresses } from "../src/chain.ts";
import { ConfigError, loadConfig } from "../src/config.ts";
import { absentModules, configFor } from "../src/runner.ts";
import { vrfFigures } from "../src/tasks/monitor.ts";
import { TASK_NAMES } from "../src/types.ts";
import { A } from "./helpers.ts";

const KEYS = [
  "treasury", "marketplace", "buybackEngine", "vault", "predictionMarket", "points", "vaultRaffle", "games", "salesFloorOracle",
  "pushFloorOracle", "randomness", "gamesRandomness", "vaultRandomness", "ticketRaffle", "ticketRaffleRandomness", "ipLicenseManager",
  "lottery", "lotteryRandomness", "floorPledgeFactory", "floorSweeper", "weth", "flashLender", "vrfCoordinator", "guardian", "governor",
  "timelock", "owner",
];
/** What script/Deploy.s.sol writes with PROFILE=full. */
const full: Record<string, string | number> = { ...Object.fromEntries(KEYS.map((key, i) => [key, A(i + 1)])), deployBlock: 1_234 };
/** And with PROFILE=core: the same keys, these at the zero address. */
const CORE_LEAVES_OUT = [
  "marketplace", "predictionMarket", "points", "vaultRaffle", "games", "ticketRaffle", "lottery", "ipLicenseManager", "pushFloorOracle",
  "randomness", "gamesRandomness", "ticketRaffleRandomness", "lotteryRandomness",
];
const core: typeof full = { ...full, ...Object.fromEntries(CORE_LEAVES_OUT.map((key) => [key, zeroAddress])) };
/** A file from before there were pledges. */
const { floorPledgeFactory: _factory, floorSweeper: _sweeper, deployBlock: _block, ...old } = full;

const config = (env: Record<string, string> = {}) => loadConfig({ KEEPER_RPC_URL: "http://127.0.0.1:8547", KEEPER_CHAIN_ID: "31337", ...env });
const tasksOff = (deployment: Deployment) => {
  const { tasks } = configFor({ ...config(), tasks: { ...config().tasks, sweep: true } }, deployment);
  return TASK_NAMES.filter((task) => !tasks[task]);
};

describe("a deployment without some modules", () => {
  it("loads what PROFILE=core writes, and calls only what is there", () => {
    const d = parseDeployment(core);
    expect(absentModules(d)).toEqual(OPTIONAL_MODULES.filter((m) => m !== "floorPledgeFactory" && m !== "floorSweeper"));
    expect(Object.keys(targetAddresses(d)).sort()).toEqual(["floorSweeper", "vault"]);
    expect([d.randomness, d.gamesRandomness, d.ticketRaffleRandomness, d.lotteryRandomness]).toEqual([null, null, null, null]);
    expect(isPresent(d, "vault")).toBe(true);
    expect(tasksOff(d)).toEqual(["prediction", "points", "vaultRaffle", "lottery", "ticketRaffle", "games"]);
    expect(parseDeployment(full).gamesRandomness).toBe(full.gamesRandomness);
    expect(tasksOff(parseDeployment(full))).toEqual([]);
  });

  it("loads a file that was written before there were pledges", () => {
    const d = parseDeployment(old);
    expect(absentModules(d)).toEqual(["floorPledgeFactory", "floorSweeper"]);
    expect(tasksOff(d)).toEqual(["pledges", "sweep"]);
    expect(d.deployBlock).toBeNull();
  });

  it("treats a module that is not mentioned like one at the zero address", () => {
    for (const module of OPTIONAL_MODULES) {
      const { [module]: _gone, ...rest } = full;
      const d = parseDeployment(rest);
      expect(absentModules(d), module).toEqual([module]);
      expect(d, module).toEqual(parseDeployment({ ...rest, [module]: zeroAddress }));
    }
  });

  it("turns points and the vault raffle off together: neither works without the other", () => {
    expect(tasksOff(parseDeployment({ ...full, points: zeroAddress }))).toEqual(["points", "vaultRaffle"]);
    expect(tasksOff(parseDeployment({ ...full, vaultRaffle: zeroAddress }))).toEqual(["points", "vaultRaffle"]);
  });

  it("still insists on the core contracts", () => {
    for (const key of ["treasury", "buybackEngine", "vault", "salesFloorOracle", "owner"]) {
      const { [key]: _gone, ...rest } = core;
      expect(() => parseDeployment(rest), key).toThrow(new RegExp(`"${key}"`));
      expect(() => parseDeployment({ ...core, [key]: zeroAddress }), key).toThrow(new RegExp(`"${key}"`));
    }
  });

  it("does not excuse a malformed address, or a module without its randomness", () => {
    for (const bad of ["", "0x", "0x12", 0, null, false]) expect(() => parseDeployment({ ...full, lottery: bad }), String(bad)).toThrow(/"lottery"/);
    for (const [provider, module] of [["randomness", "vaultRaffle"], ["gamesRandomness", "games"], ["ticketRaffleRandomness", "ticketRaffle"], ["lotteryRandomness", "lottery"]] as const) {
      const { [provider]: _gone, ...rest } = full;
      expect(() => parseDeployment(rest), provider).toThrow(new RegExp(`"${provider}"`));
      // without the module nobody needs it
      expect(parseDeployment({ ...rest, [module]: zeroAddress })[provider], provider).toBeNull();
    }
  });

  it("finds two targets at one address among those that are there", () => {
    expect(() => parseDeployment(core)).not.toThrow();
    expect(() => parseDeployment({ ...core, floorSweeper: core.vault })).toThrow(/share an address/);
    expect(() => parseDeployment({ ...core, points: core.vault })).toThrow(/share an address/);
  });

  it("reads events from the deployment's own block, unless told otherwise", () => {
    expect(configFor(config(), parseDeployment(full)).startBlock).toBe(1_234n);
    expect(configFor(config({ KEEPER_START_BLOCK: "9000" }), parseDeployment(full)).startBlock).toBe(9_000n);
    expect(configFor(config(), parseDeployment(old)).startBlock).toBe(0n);
    for (const bad of ["1234", -1, 1.5, null, 2 ** 60]) expect(() => parseDeployment({ ...full, deployBlock: bad }), String(bad)).toThrow(ConfigError);
  });

  it("drops what was configured about a module that is not there, and leaves the given configuration alone", () => {
    const asked = config({ KEEPER_EXPECTED_RANDOMNESS_GAMES: A(50), KEEPER_EXPECTED_RANDOMNESS_VAULT_RAFFLE: A(51) });
    expect(configFor(asked, parseDeployment(core)).expectedRandomness).toEqual({});
    expect(configFor(asked, parseDeployment({ ...full, games: zeroAddress })).expectedRandomness).toEqual({ vaultRaffle: A(51) });
    expect(configFor(asked, parseDeployment(full)).expectedRandomness).toEqual({ games: A(50), vaultRaffle: A(51) });
    expect(asked.tasks.games).toBe(true);
    expect(asked.expectedRandomness.games).toBe(A(50));
  });

  it("does not turn on a task that is off", () => {
    expect(configFor(config({ KEEPER_TASK_VAULT: "off" }), parseDeployment(full)).tasks).toMatchObject({ vault: false, sweep: false, pledges: true });
  });

  it("cannot read from a contract that is not there: that would be the zero address answering nothing", () => {
    const client = { readContract: () => Promise.resolve(1n) } as unknown as PublicClient;
    const r = new Reader(client, {} as Abis, parseDeployment(core), 1n);
    expect(() => r.read("lottery", "roundCount")).toThrow(/this deployment has no lottery/);
    expect(() => r.read("points", "freezeCount")).toThrow(/this deployment has no points/);
    expect(r.has("lottery")).toBe(false);
    expect(r.has("vault")).toBe(true);
  });

  it("counts what waits for randomness only where it can wait", () => {
    expect(vrfFigures([], 0n).waiting.map((w) => w.kind)).toEqual(["vaultRaffle", "lottery", "ticketRaffle", "bet"]);
    expect(vrfFigures([], 0n, ["bet"]).waiting.map((w) => w.kind)).toEqual(["bet"]);
    expect(vrfFigures([], 0n, []).waiting).toEqual([]);
  });
});
