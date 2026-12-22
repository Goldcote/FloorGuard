// The pledges task: which pledges are flushed, and what is said about the others.
import { parseEther } from "viem";
import { describe, expect, it } from "vitest";
import { type PledgeState, type PledgesState, assessPledge, decidePledges, newMoney } from "../src/tasks/pledges.ts";
import { A, COLLECTION, DAY } from "./helpers.ts";

const NOW = 1_800_000_000n;
const e = parseEther;

/** A pledge of 25% with 0.04 ETH waiting. */
const pledge = (over: Partial<PledgeState> = {}): PledgeState => ({
  address: A(0x91),
  collection: COLLECTION,
  toFloor: e("0.01"),
  toProject: e("0.03"),
  owedToProject: 0n,
  pledgeBps: 2_500n,
  nextPledgeBps: 0n,
  nextPledgeAt: 0n,
  ...over,
});
const state = (pledges: PledgeState[], over: Partial<PledgesState> = {}): PledgesState => ({ now: NOW, pledges, minWei: e("0.01"), gasMultiple: 10n, ...over });
const flushed = (s: PledgesState) => decidePledges(s).actions.map((a) => a.at);

describe("pledges: flush", () => {
  it("flushes a pledge with enough waiting, by its address, and holds the floor's share against the gas", () => {
    const { actions, findings } = decidePledges(state([pledge()]));
    expect(actions).toEqual([
      {
        task: "pledges",
        contract: "floorPledge",
        at: A(0x91),
        functionName: "flush",
        args: [],
        reason: `0.04 ETH has arrived, 0.01 ETH of it for the floor of ${COLLECTION}`,
        worth: { wei: e("0.01"), times: 10n },
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("goes by both shares together, from the threshold on", () => {
    const waiting = (toFloor: string, toProject: string) => flushed(state([pledge({ toFloor: e(toFloor), toProject: e(toProject) })]));
    expect(waiting("0.0025", "0.0075")).toHaveLength(1);
    expect(waiting("0.0025", "0.007499999999999999")).toHaveLength(0);
    expect(flushed(state([pledge({ toFloor: 1n, toProject: 0n })], { minWei: 0n }))).toHaveLength(1);
    expect(flushed(state([pledge({ toFloor: 0n, toProject: 0n })], { minWei: 0n }))).toHaveLength(0);
  });

  it("does not flush for money the project has refused, however much of it there is", () => {
    const refused = pledge({ toFloor: 0n, toProject: e("5"), owedToProject: e("5") });
    expect(newMoney(refused)).toBe(0n);
    expect(flushed(state([refused]))).toEqual([]);
    // a little new income next to it is still too little...
    const little = pledge({ toFloor: e("0.001"), toProject: e("5.003"), owedToProject: e("5") });
    expect(newMoney(little)).toBe(e("0.004"));
    expect(flushed(state([little]))).toEqual([]);
    // ...and enough is enough, whatever is owed
    const enough = pledge({ toFloor: e("0.01"), toProject: e("5.03"), owedToProject: e("5") });
    expect(flushed(state([enough]))).toHaveLength(1);
  });

  it("leaves a pledge of zero to the project: the floor has nothing to gain from it", () => {
    expect(flushed(state([pledge({ toFloor: 0n, toProject: e("3"), pledgeBps: 0n })]))).toEqual([]);
  });

  it("starts with the most for the floor", () => {
    const pledges = [pledge({ address: A(1), toFloor: e("1") }), pledge({ address: A(2), toFloor: e("3") }), pledge({ address: A(3), toFloor: e("2") })];
    expect(flushed(state(pledges))).toEqual([A(2), A(3), A(1)]);
  });
});

describe("pledges: what is worth knowing", () => {
  const say = (p: PledgeState) => assessPledge(p, NOW).map((f) => `${f.level}:${f.code}`);

  it("says nothing about a pledge that just works", () => {
    expect(say(pledge())).toEqual([]);
  });

  it("notes an announced lowering, which waits for a flush after its time", () => {
    const announced = pledge({ nextPledgeBps: 550n, nextPledgeAt: NOW + 12n * DAY });
    expect(say(announced)).toEqual(["info:pledge_lowering"]);
    const change = `the pledge ${A(0x91)} to ${COLLECTION} goes down from 25% to 5.5% with`;
    expect(assessPledge(announced, NOW)[0]!.message).toBe(`${change} the first flush after another 12.0d`);
    // its time has come, but the old share holds until somebody flushes
    expect(assessPledge({ ...announced, nextPledgeAt: NOW }, NOW)[0]!.message).toBe(`${change} the next flush`);
    // also without a wei in it
    expect(decidePledges(state([pledge({ toFloor: 0n, toProject: 0n, nextPledgeAt: NOW + 1n })])).findings).toHaveLength(1);
  });

  it("does not hold back a flush because of it: what has arrived is split as it was pledged", () => {
    expect(flushed(state([pledge({ nextPledgeAt: NOW - DAY })]))).toHaveLength(1);
    // nor flush for its sake
    expect(flushed(state([pledge({ toFloor: 0n, toProject: 0n, nextPledgeAt: NOW - DAY })]))).toHaveLength(0);
  });

  it("notes money the project could not be paid, with the way to get it", () => {
    const [finding] = assessPledge(pledge({ owedToProject: e("0.2"), toProject: e("0.23") }), NOW);
    expect(finding).toMatchObject({ level: "info", code: "pledge_undelivered", message: expect.stringMatching(/could not be paid 0.2 ETH.*withdraw\(\)/) });
  });
});
