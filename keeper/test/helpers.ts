import { type Abi, type Address, getAddress, parseAbi, parseEther, zeroAddress, zeroHash } from "viem";
import type { AdvancedOrder, OrderParameters } from "../src/seaport.ts";
import { type ActionContract, TASK_NAMES, type TargetContract, type TaskName } from "../src/types.ts";

/** The allowlisted functions as a hand-written ABI, so unit tests do not need Foundry's out/. */
export const ABIS: Record<ActionContract, Abi> = {
  predictionMarket: parseAbi(["function resolve(uint256 marketId)", "function placeBet(uint256 marketId, bool higher) payable", "function setOracle(address oracle)"]),
  points: parseAbi(["function flushMany(address[] users)", "function flush(address user)", "function setRate(address source, uint256 rate)"]),
  vaultRaffle: parseAbi(["function draw(uint256 raffleId)", "function resetDraw(uint256 raffleId)", "function claim(uint256 raffleId)", "function setRandomness(address r)"]),
  lottery: parseAbi(["function draw(uint256 roundId)", "function resetDraw(uint256 roundId)", "function abort(uint256 roundId)", "function buy(address c, uint32 n) payable returns (uint256)", "function withdraw()"]),
  ticketRaffle: parseAbi(["function close(uint256 raffleId)", "function settle(uint256 raffleId)", "function resetDraw(uint256 raffleId)", "function abort(uint256 raffleId)", "function withdraw()"]),
  games: parseAbi(["function refund(uint256 requestId)", "function withdraw()", "function fundBankroll() payable returns (uint256)"]),
  vault: parseAbi([
    "function sampleFloor(address collection)",
    "function requestUnlockRound()",
    "function unlock(uint256 vaultId)",
    "function releaseToPlayers(uint256 vaultId) returns (uint256)",
    "function startAuction(uint256 vaultId)",
    "function buy(uint256 vaultId) payable",
    "function governanceUnlock(uint256 vaultId)",
    "function fulfillRandomness(uint256 requestId, uint256 randomWord)",
    "function sendToRaffle(uint256 vaultId) returns (uint256)",
  ]),
  floorSweeper: parseAbi([
    "struct Purchase { address collection; uint256 tokenId; address market; uint256 cost; bytes data; }",
    "function sweep(Purchase p, uint256 minProfit) payable returns (uint256 profit)",
    "function onMorphoFlashLoan(uint256 assets, bytes data)",
  ]),
  floorPledge: parseAbi([
    "function flush() returns (uint256 toFloor, uint256 toProject)",
    "function setPledge(uint16 pledgeBps)",
    "function lockPledge(uint40 until)",
    "function transferProject(address to)",
    "function acceptProject()",
    "function withdraw(address to)",
    "function rescueToken(address token)",
    "function rescueNft(address nft, uint256 tokenId)",
  ]),
};

export const ADDRESSES: Record<TargetContract, Address> = {
  predictionMarket: "0x1000000000000000000000000000000000000001",
  points: "0x1000000000000000000000000000000000000002",
  vaultRaffle: "0x1000000000000000000000000000000000000003",
  lottery: "0x1000000000000000000000000000000000000004",
  ticketRaffle: "0x1000000000000000000000000000000000000005",
  games: "0x1000000000000000000000000000000000000006",
  vault: "0x1000000000000000000000000000000000000007",
  floorSweeper: "0x1000000000000000000000000000000000000008",
};

export const ALL_OPT_INS = { lotteryAbort: true, ticketRaffleAbort: true, vaultStartAuction: true, sweep: true };
export const NO_OPT_INS = { lotteryAbort: false, ticketRaffleAbort: false, vaultStartAuction: false, sweep: false };

export const ALL_TASKS = Object.fromEntries(TASK_NAMES.map((task) => [task, true])) as Record<TaskName, boolean>;

export const A = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
export const DAY = 86_400n;
export const HOUR = 3_600n;

/** The collection and the seller of `sellOrder`. */
export const COLLECTION = A(0xc0113c7);
export const SELLER = A(0x5e11e4);

/** A Seaport order that sells token 7 of `COLLECTION` for 1 ETH: 0.975 to the seller and 0.025 as a fee. */
export function sellOrder(parameters: Partial<OrderParameters> = {}, over: Partial<AdvancedOrder> = {}): AdvancedOrder {
  const paid = (amount: string, recipient: Address) => ({
    itemType: 0,
    token: zeroAddress,
    identifierOrCriteria: 0n,
    startAmount: parseEther(amount),
    endAmount: parseEther(amount),
    recipient,
  });
  return {
    parameters: {
      offerer: SELLER,
      zone: zeroAddress,
      offer: [{ itemType: 2, token: COLLECTION, identifierOrCriteria: 7n, startAmount: 1n, endAmount: 1n }],
      consideration: [paid("0.975", SELLER), paid("0.025", A(0xfee))],
      orderType: 0,
      startTime: 1_700_000_000n,
      endTime: 1_900_000_000n,
      zoneHash: zeroHash,
      salt: 1n,
      conduitKey: zeroHash,
      totalOriginalConsiderationItems: 2n,
      ...parameters,
    },
    numerator: 1n,
    denominator: 1n,
    signature: `0x${"ab".repeat(65)}`,
    extraData: "0x",
    ...over,
  };
}
