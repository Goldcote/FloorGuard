import type { Address, Hex } from "viem";

/** The contracts the keeper may send transactions to, each at its one address in the deployment file. */
export const TARGET_CONTRACTS = [
  "predictionMarket",
  "points",
  "vaultRaffle",
  "lottery",
  "ticketRaffle",
  "games",
  "vault",
  "floorSweeper",
] as const;
export type TargetContract = (typeof TARGET_CONTRACTS)[number];

/**
 * Everything an action can call: the contracts above, and pledges. There can be any number of pledges
 * and no file lists them, so an action names the one it means, and the sender asks the deployment's own
 * factory about that address before it accepts it.
 */
export type ActionContract = TargetContract | "floorPledge";

export const TASK_NAMES = [
  "prediction",
  "points",
  "vaultRaffle",
  "lottery",
  "ticketRaffle",
  "games",
  "vault",
  "pledges",
  "sweep",
  "monitor",
] as const;
export type TaskName = (typeof TASK_NAMES)[number];

/** One permissionless call the keeper wants to make. Produced by the pure decision functions. */
export interface Action {
  task: TaskName;
  contract: ActionContract;
  /** The address of the pledge, for `floorPledge`. No other contract may be named by address. */
  at?: Address;
  functionName: string;
  args: readonly unknown[];
  /** Why, for the log. */
  reason: string;
  /** Send only if `wei` is at least `times` what the gas costs at the current price. */
  worth?: { wei: bigint; times: bigint };
}

export type Level = "info" | "warn" | "error";

/** Something a human should know. `warn` and `error` set the exit code. */
export interface Finding {
  task: TaskName;
  level: Level;
  code: string;
  message: string;
  data?: Record<string, unknown>;
}

export interface Decision {
  actions: Action[];
  findings: Finding[];
  /** Chain timestamps at which this task has something to do; the watch loop wakes for the earliest. */
  wakeAt: bigint[];
}

export function emptyDecision(): Decision {
  return { actions: [], findings: [], wakeAt: [] };
}

export type ActionStatus =
  | "confirmed" // mined and succeeded
  | "reverted" // mined and reverted: gas was paid
  | "pending" // sent, not mined within the timeout
  | "dry-run" // simulated successfully, not sent
  | "waiting" // not sent: what it moves is not worth its gas yet, which is no fault
  | "skipped" // not sent: simulation reverted, budget, gas price, disabled
  | "failed"; // could not be sent

export interface ActionResult {
  action: Action;
  status: ActionStatus;
  detail?: string;
  to?: Address;
  data?: Hex;
  txHash?: Hex;
  gasUsed?: bigint;
  gasEstimate?: bigint;
  costWei?: bigint;
  replacements?: number;
}

export interface TaskReport {
  task: TaskName;
  results: ActionResult[];
  findings: Finding[];
  wakeAt: bigint[];
  metrics?: Record<string, unknown>;
  /** Extra lines for the human-readable summary. */
  summary?: string[];
  error?: string;
}

export interface RunReport {
  startedAt: string;
  chainId: number;
  block: bigint;
  chainTime: bigint;
  dryRun: boolean;
  keeper: Address | null;
  tasks: TaskReport[];
  spentWei: bigint;
  exitCode: number;
}
