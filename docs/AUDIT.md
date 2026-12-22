# Review record and audit scope

**No professional has audited this code.** This page is for whoever does it first, and for everybody who wants to
know how far the checking has gone. It has four parts: the [scope for an audit](#scope-for-an-audit), what was
[reviewed and found](#reviews) so far, how the [tests](#what-the-tests-cover) are built, and what
[nobody has checked](#not-verified-by-anyone).

All reviews below were made by AI agents, on code that changed between them. They found real faults, and they miss
some: each round found something the round before had not seen.

## Scope for an audit

The core is what a first launch on Ethereum would contain, and all the deploy script lets onto a real network.

| File in `src/` | Lines | What it does |
|---|---|---|
| `Treasury.sol` | 100 | One ETH budget per collection, and fee shares of projects |
| `BuybackEngine.sol` | 231 | The floor bid: its climb, the sale, who may change its terms |
| `Vault.sol` | 518 | Holds what was bought: daily draw, median floor, weekly cap, auctions. Its raffle and players' share stay unused in the core |
| `FloorPledge.sol` | 150 | Splits royalties between a budget and the project |
| `FloorPledgeFactory.sol` | 61 | Creates pledges and lists them |
| `periphery/FloorSweeper.sol` | 80 | Buys a listing elsewhere and sells it into the bid in one transaction, with a flash loan if needed |
| `oracles/SalesFloorOracle.sol` | 55 | A median of recent sales, for the Vault's unlock rule |
| `randomness/ChainlinkVRFRandomness.sol` | 79 | Asks Chainlink VRF v2.5 for the Vault's daily word |
| `interfaces/IFloorGuard.sol` | 51 | |
| **Together** | **1,325** | Lines without comments and blank ones |

Worth reading with them, though not deployed: `script/DeploymentBase.sol`, `Deploy.s.sol`, `AcceptOwnership.s.sol` and
`CheckDeployment.s.sol`. The hand-over from the deploying key to the multisig depends on what they check.

**Not in scope for a first launch:** the marketplace, points, raffles, prediction markets, games, lottery and licences
(1,869 lines). Each needs an audit of its own before it goes anywhere near real money.

Solidity 0.8.28, Cancun, optimizer at 200 runs. No proxies, no upgrades, and one line of assembly, in the
sweeper, that passes on the error of the call it made. OpenZeppelin 5.4:
`Ownable2Step`, `ReentrancyGuard`, `SafeERC20`, `Math`. External contracts it calls: any ERC-721 contract somebody opens
a bid for (assume it is hostile), Chainlink's VRF coordinator, wrapped ETH, Morpho Blue for flash loans, and in the
sweeper whatever market contract the caller names, with calldata the caller supplies.

### What must always be true

Each line names the tests that state it. If one of these can be broken, it is the finding we want.

| Promise | Tests |
|---|---|
| ETH leaves a collection's budget only as the price of one of its tokens, which the Vault then holds | `testFuzz_aLyingCollectionHurtsOnlyItself`, `test_treasury_onlyEngineSpends`, `invariant_treasuryFullyAccounted` |
| Where budgets go, and who may put tokens into the Vault, can never be changed once set | `test_moneyAndNftsCannotBeRedirected` |
| Only time raises what a seller is paid, and no faster than the public climb | `testFuzz_nothingAnybodyDoesRaisesTheBid`, `testFuzz_theClimbKeepsItsSpeedLimit`, `testFuzz_everyPriceIsOpenToEverybody` |
| Whoever lowers the bid, or makes it drop less, gives up the climb | `testFuzz_whoeverLowersTheBidGivesUpTheClimb` |
| A seller gets at least the lowest price they named, in the same transaction, or keeps the token | `testFuzz_sell_accounting`, `test_sellBySending_respectsTheMinimum_andRefusesAccidents` |
| An NFT leaves the Vault only by an auction announced a day ahead, or by a raffle if the deployment did not give that up | `test_withoutARaffleForGoodPublicAuctionsAreTheOnlyWayOut`, `test_attack_auctionAndBuyInOneTransaction` |
| At most 5% of a collection's holdings (and at least one) unlock in a week, by the draw and the owner together | `test_theWeeklyReleaseCapIsShared`, `test_governanceCannotEmptyTheVault` |
| What a pledge promised goes to its collection's budget. Lowering takes 30 days, a lock holds | `testFuzz_thePledgeKeepsItsWord`, `testFuzz_flush_conserves` |
| Nobody can stop a pledge from splitting | `testFuzz_flushNeverFails`, `test_projectThatRefusesEthDoesNotBlockTheFloor` |
| The sweeper keeps nothing, and pays the profit the caller asked for or undoes everything | `test_sweep_refusesABundle`, `test_sweep_failures` |
| Only the coordinator answers a draw, and a late or replaced word is never used | `test_onlyTheConsumerMayRequestAndOnlyTheCoordinatorMayFulfil`, `test_requestUnlockRound_oncePerDayAndLateWordsIgnored`, `test_requestUnlockRound_retiresThePreviousWord` |

### Who is trusted with what

[SECURITY.md](../SECURITY.md#who-can-do-what-in-the-core) lists every power in the core. In one line each: the **owner**
is a timelock behind a multisig and can change prices, sources and terms after a public wait, but reach no budget. The
**steward** of a collection, the account its contract's `owner()` returns, sets the terms of its bid at once and should be
treated as an attacker who may also control minting and transfers. The **guardian** can only lower or pause. **Anybody**
can deposit, sell, split a pledge, take the day's floor sample, ask for the day's draw, unlock and start auctions.

### Where we would look first

- **The steward as an attacker.** Every serious finding in December was a way for a steward to be paid more than the
  market. The rules that stop it are `configureBid`, `_restart`, `_climb` and `onBudgetIncrease` in the engine.
- **The notice from the Treasury to the engine.** It is best effort and capped at 60,000 gas, and the climb depends on
  it. A deposit that leaves it too little gas has to fail as a whole (`test_theNoticeOfNewMoneyCannotBeStarved`).
- **The Vault's size.** Its raffle and players' paths are in the bytecode of a core deployment and must be out of reach.
- **The sweeper.** It makes an arbitrary call while it holds borrowed money.
- **Hostile NFT contracts**, everywhere one is called.

### How to run everything

```bash
forge test
```

```bash
MAINNET_RPC_URL=<url> forge test --threads 1 --match-path test/fork/Mainnet.t.sol
```

```bash
MAINNET_RPC_URL=<url> script/rehearse-mainnet.sh
```

The second runs the core against the real Seaport, Morpho, wrapped ETH, Safe and Chainlink contracts and a real
collection on a copy of Ethereum. The third is the whole launch, from the empty chain to a sale into the bid.

## Reviews

| Pass | Scope | Result |
|---|---|---|
| **October 2026** | | |
| Review 1 | All contracts at the time | 2 High, 3 Medium, 4 Low |
| Review 2 | Games, project fee share, fixes from review 1 | 2 Medium, 7 Low |
| Review 3 | TicketRaffle, IPLicenseManager, deploy scripts, fixes from review 2 | 1 High, 5 Medium, 7 Low |
| Review 5 | Fixes from review 3 and the full-system audit; fresh look at everything | 2 Medium, 8 Low |
| Review 6 | Slots, Lottery, fixes from review 5, deploy scripts | 1 Medium, 4 Low |
| Review 7 | Fixes from review 6; one randomised campaign across every contract at once | 2 Low; every invariant held |
| Full-system audit | Core contracts and how all modules interact | 1 High, 3 Medium, 6 Low |
| Review 8 | The reworked buyback bid and the other changes made after the economics review, with simulations | 2 Medium, 6 Low |
| Review 9 | House shares, first design | 2 High, 1 Medium, 3 Low; the design was replaced |
| Review 10 | Redesigned house shares; fixes from review 8, with simulations | 1 High, 3 Medium, 4 Low |
| Review 11 | Final house design, re-running both earlier attacks; small Vault and raffle changes | 2 Medium, 4 Low |
| Review 12 | The Vault's moving lock, players' share and prize vesting | 2 Medium, 6 Low |
| External review | An independent automated review by another model (GLM 5.3, run by the project owner through OpenClaw) of `main` at `24ce445`: contracts read in part, app, keeper, deploy scripts, dependencies | No Critical or High code finding; 1 deployment blocker, 2 Medium, 3 Low |
| Economics review | Whether the mechanism does what it claims, with models | 5 main findings; see [ECONOMICS-REVIEW.md](ECONOMICS-REVIEW.md) |
| Web app | Every write flow clicked through with a local test account; a security review of the front end | 4 bugs and 2 High fixed |
| **December 2026** | | |
| Review 13 | Hostile. Floor pledges, their factory, the sweeper, the deploy and hand-over scripts | 1 Critical, 1 High, 3 Medium, 3 Low |
| Review 14 | Hostile. The engine, the Vault and the Treasury, with stewards | 2 Critical, 1 High, 3 Medium, 6 Low |
| Review 15 | Hostile. The whole core after those fixes, and the hand-over checks | 2 High, 1 Medium, 6 Low |
| Review 16 | Hostile. The same core after the fixes of review 15, and the hand-over checks again | **Not closed.** Low findings in the contracts, serious ones in the checks; see below |
| Static analysis | Slither 0.11.6 on `src/` | 54 results rated high or medium, each looked at, none a fault; see below |

Each reviewer worked from the code, proved its serious findings with tests, and reported what it had not verified. The
December reviewers were told to do nothing but attack. The three Critical findings were all in code written for
December and never released.

## December: what the hostile reviews broke

### Review 13

| Finding | Severity | Outcome |
|---|---|---|
| A project could take all wrapped ETH out of any pledge, even one locked for ever: `rescueNft` moves an "NFT" with a call that ERC-20 tokens understand too | Critical | Fixed: wrapped ETH can never be rescued (`test_wrappedEthIsNoNft`) |
| A project could open its bid high, split its pledge and sell one token to itself in one block, and have all of the pledged ETH back | High | Fixed at the root: a bid never jumps, see below |
| Money was split at the share in force when somebody split it, not when it arrived, so a lowering reached back 30 days | Medium | Fixed: a lower share starts with the first split after its notice |
| A pledge's address could be predicted and taken by a stranger | Medium | Fixed: it depends on its creator only |
| The hand-over could report success while the deploying key kept some contracts | Medium | Fixed: the deployment file is only written by a real broadcast, and every contract in it is checked |
| An ordinary key with a delegation (EIP-7702) passed as a multisig | Low | Fixed: refused |
| A pledge that was given a share of fees could not claim it | Low | Fixed: a split collects it |
| A listing with two NFTs left one in the sweeper, for the next caller | Low | Fixed: bundles are refused |

### Review 14

| Finding | Severity | Outcome |
|---|---|---|
| A steward could shut every seller out with the pause between sales, let the price climb, and sell to itself: 100 ETH for one token worth 1 | Critical | Fixed: the pause is gone |
| The notice before a bid opened could run out unseen, or never start. A project could take back a year of a pledge "locked for ever" | Critical | Fixed: the notice is gone, a bid opens at 0.0001 ETH instead and climbs in public |
| A steward could trade with itself on the marketplace, sell into its own bid and get the fees back, keeping the points for nothing | High | Fixed for borrowed money. Somebody who owns a whole collection, with their own money and a week, still can: documented, and a test shows it (`test_limit_pointsAreFreeForWhoeverOwnsAWholeCollection`) |
| Many cheap sales could push the base below what anybody may set | Medium | Fixed: nothing falls below 0.0001 ETH |
| Changing the terms over and over made the climb compound | Medium | Bounded: the climb is capped, a doubling cannot be brought below about four hours and ten minutes |
| The owner can credit itself points and win a raffle | Medium | Documented. Not in the core |
| A steward could undo the guardian's pause in the same block | Low | Fixed: only the owner can |
| Minting straight to the engine burned a budget; a huge reserve blocked auctions; the owner could announce, start and buy an auction in one transaction | Low | Fixed |
| Money without a collection can be allocated by the owner to any collection; a token sent with a plain `transferFrom` is stuck; a contract that stops its own transfers can shut others out | Low | Documented |

### Review 15

| Finding | Severity | Outcome |
|---|---|---|
| A steward who sees sales before they are mined could refuse each of them by lowering the bid for a moment, let it climb, and sell at the top: 266 honest sales refused in 44 hours, 100 ETH for one token worth 1 | High | Fixed: whoever lowers a bid starts it from 0.0001 ETH again |
| The hand-over checks believed a file the deployer writes: a back door in a contract, a second controller of the timelock or a fake wrapped ETH all passed | High, for a dishonest deployer | Fixed: nothing in that file is believed any more, see [below](#review-16-not-closed) |
| The owner could name its own contract as the Vault's raffle and take NFTs after two public days | Medium | A choice made at deployment: `VAULT_RAFFLE=never` gives it up for good. See [LAUNCH.md](LAUNCH.md#decisions-that-cannot-be-taken-back) |
| The guardian's stop could be refused by changing the terms just before it | Low | Fixed: pausing has a function of its own that cannot fail |
| The deployer can still act between the check and the acceptance | Low | Procedure: check once more after the acceptance, before any money |
| A steward could switch off the drop for its own sales; one cheap sale could wipe out the base | Low | Fixed |
| Royalties that Blur pays into its pool were stuck in a pledge | Low | Fixed: anyone can fetch them (`unwrap`) |
| A steward can keep a bid paused for good | Low | Documented |

### Review 16, not closed

The reviewer tried to break the promises above and the checks that stand between the deploying key and the multisig.
About the contracts it reported that the promises mostly hold, with exceptions it rated low. About the checks it
reported serious problems: at that time, a passing `CheckDeployment` was not a good enough reason to put money in.

**Its detailed report was stopped by an automated safety filter.** The findings can therefore not be listed here one by
one, and nobody has worked through them.

What was done instead is a second look of our own at the contracts, which found nothing new, and a rewrite of the
checks. They used to look for known dangers. Now they start from what a clean deployment is, and everything else shows:

- The address of every contract proves its code, its constructor arguments and the block it was built for, because all
  of them are built through the [factory that networks share](https://github.com/Arachnid/deterministic-deployment-proxy).
- Every event since that block is read, of every contract that has settings. What the deployer did besides deploying,
  what the owner did and whose terms were set is told in words, and an event the script does not know is told too.
- Only an official Safe that wants two signatures or more counts as a multisig, and its signers are printed.
- A deployment file names all the optional parts or none, and on a network where ETH is worth something, none.

Nobody but their author has reviewed the new checks. **For the auditor this is an open item, not a closed one.**

### One cause behind them

Seven of the attacks above had the same shape: make the bid jump, or stand still for others, and be the only one to sell
at the right moment. Fixing them one by one had led to a pause between sales, a lowest bid, a notice before opening, and
each patch opened a new way. They were all removed for one rule: **the bid never jumps, and nobody can dip it for a
moment.** Everything about the engine's promises follows from it.

### Found by ourselves, after the reviews

| Finding | Outcome |
|---|---|
| In a core deployment the Vault hears only of the bid's own purchases. The sales oracle wanted three of them within seven days and the Vault a price no older than three, so for most collections the daily draw would never have had a median, and nothing would have left the Vault without the owner. Of 93 real collections, 20 would have had one with half of their royalties pledged | Thirty days and seven days now: 54 of the 93 (`test/CoreRelease.t.sol`). Collections whose bid buys fewer than about three tokens a month still depend on the owner, and SECURITY.md says so |

No review had asked whether the mechanism would run at the volume of a real collection. It is the kind of question an
audit of the code alone does not answer.

## October: the external review

A second model reviewed the repository read-only, after it was made public. It did not run the tests
or fuzzing and read eight contracts only in part, so it is one more automated review, not an audit.
Its verdict matches the record above: no Critical or High code finding; the main risk is trust in the
owner, the oracle reporters and the keeper's key.

| Finding | Severity given | Outcome |
|---|---|---|
| The owner can reconfigure everything; no timelock in `src/` | High (deployment blocker) | Already documented. The deploy script created a timelock only when asked. **Since December** a network where ETH is worth something is refused without a timelock of at least two days and a multisig, and the owner can no longer redirect budgets or the Vault's tokens |
| Sales oracle movable by four wash trades; push oracle trusts its reporters | Medium | Already documented. New hardening ideas (a bound on each push's change, a median of several reporters, distinct traders behind the sales median) added to #12 |
| `decode-uri-component` denial of service via WalletConnect's `query-string` | Medium | Already known; its fixed versions break `query-string` 7. Waits for WalletConnect |
| Chainlink VRF adapter never run against a live coordinator | Low | Already documented. Since December tried on copies of Ethereum and Base Sepolia, where the real coordinators accept its requests |
| Whoever takes a day's floor sample chooses its moment | Low | Already documented |
| The keeper accepts a plaintext `KEEPER_PRIVATE_KEY` | Low | **Since December** a key in the clear is refused outside local and test networks; the keeper reads an encrypted keystore |
| The app must be served with its security headers | Info | Acted on: GitHub Pages cannot send them and its origin is shared, so the hosted site is now a demo-only build with no live mode and no wallet connectors (`VITE_DEMO_ONLY`). A live build needs its own domain with the headers: #32 |

## October: review 12, the moving lock

The fixed lock (180 days and an oracle floor at 130%) was replaced by a daily
random draw from 90 days, a 30-day median of daily floor samples, a required
multiple falling from 130% to 100% over the first year, a weekly release cap, a
players' share of purchases and 30-day prize vesting. One reviewer worked from
the code with eight proof-of-concept tests. No High finding.

| Finding | Severity | Outcome |
|---|---|---|
| Players' holdings reach the raffle without the owner, and the raffle's points minimum defaulted to zero: one small fee payer could win a valuable prize | Medium | Fixed: a raffle needs activated points in proportion to what the Vault paid for the prize (`pointsPerPrizeWei`, on by default); the owner can take a holding out of the players' share |
| The median could be tipped after the draw was public: a later sample counted, and one sample pushed an old one out of the ring | Medium | Fixed: unlocks are judged on the median as of the draw request, recorded by the first sample after it; a new request retires the previous word. Holding the median down remains free and is documented |
| Pushing the median up costs about four wash trades a week, not a day | Medium (docs) | SECURITY.md corrected |
| The weekly cap is a fixed window and a race between picked holdings | Low | Documented |
| `governanceUnlock` kept a lower recorded multiple | Low | Fixed |
| The reserve invariant assumed 130% and fuzzing never unlocked older holdings | Low | Fixed: bound by the recorded multiple; handlers unlock at older ages |
| A licence on a players' holding lapsed when it went to the raffle | Low | Fixed: players' holdings cannot be licensed |
| Players' holdings could be stranded without a raffle | Low | Fixed by `removeFromPlayers` |
| Governance unlocks bypass the cap and relocks do not return a slot | Low | Documented |
| `isPicked` true for holdings outside the draw; a word stays usable after the provider is removed; old oracle samples survive `setOracle` | Info | First fixed; the others documented |

## October: High findings, all fixed

| Finding | Fix | Regression test |
|---|---|---|
| A raffle could be steered by adding points after seeing the random word | Point weights are frozen from the draw request until the result | `test_raffleWeightsAreFrozenDuringDraw` |
| Vault NFTs could be bought for 1 wei by pushing the sales oracle down | Auction reserve of 130% of the purchase price | `test_auction_reserveIgnoresOracleBelowUnlockPrice` |
| Ticket money could be locked for ever when an NFT transfer failed | Refunds no longer depend on the transfer; stuck raffles can be aborted | `test_abort_whenAWonRaffleIsNeverSettled` |
| A share holder could manufacture a bad price for someone else's deposit into, or redemption from, the games bankroll | Deposits and redemptions became requests carried out only by the requester, who names a maximum spread that the contract enforces; open wagers are capped. A bet opened in front of an execution still moves its price up to that spread | `test_house_spreadToleranceIsEnforcedOnChain` |
| A holder could keep a request standing and use it only when a later result favoured them, draining passive holders | Bets open when a request is carried out are priced against whoever carries it out | `test_house_standingRequestIsNotAFreeOption` |
| With a floor well above the reserve, a vault auction could still be bought far below market | Auctions open at 16 times the reserve, or 16 times the floor seen at unlock, and halve daily. A holding worth more than 16 times that basis can still open below market | `test_auctionCannotBeSnipedBelowMarketByPushingTheOracleDown` |

## October: Medium findings

Fixed:

- Prediction markets could be bet on with a price already known.
- Points could be farmed on a throwaway collection.
- Late randomness could be traded off against a refund or a reset, in Games and
  in both raffles.
- A games bet could be overwritten by a reused randomness request id.
- Any contract could be raffled, so a fake NFT could take buyers' money.
- A raffle with enough tickets but no randomness had no refund path.
- A randomness request could be triggered for one wei.
- A revoked licence could be bought again.
- A holding on auction could not be taken off auction.
- Anyone could replace an auction the owner had priced with an oracle-priced one.
- A ticket raffle could be aborted while its draw was pending, vetoing a result.
- The lottery could pay a round twice with a randomness provider that numbers
  its requests from zero.

Accepted and documented in [SECURITY.md](../SECURITY.md), not fixed:

- A raffle is only safe while the prize is worth less than the fees behind all
  outstanding points.
- A ticket raffle's creator can dilute buyers by buying unsold tickets late.
- A supported collection with open supply can have its budget taken by a minter.
- A prediction market settles on the price at the moment `resolve` is called, so
  it needs a keeper.
- The sales oracle can be moved with four wash trades.

## What the tests cover

- **406 tests**: unit, fuzz, stateful invariants, end to end. All of the December attacks are among them, as tests
  that fail if the attack works again.
- **Long random runs across every contract at once** (`test/Review7System.t.sol`): 51,600 actions in six runs with
  different seeds, checked after each step, until eleven rare states had all been reached, such as a jackpot or a raffle
  settled late.
- **Faults planted on purpose.** We broke the core and its deployment checks in 101 places, one at a time, and ran the
  tests. They noticed 98 at once. The three they missed (a floor sample taken after the draw that counted, an old random
  word that survived a new draw, one budget paying for another) have a test of their own now, and are noticed.
- **Copies of Ethereum.** The core against the real contracts it depends on, and
  [98 real collections](../research/royalties/README.md#does-a-floor-bid-work-with-the-collection) tried with their own
  code.
- **Rehearsals.** The launch on a copy of Ethereum, with a real Safe: 19 transactions, the hand-over through the
  timelock, then a bid that climbs for three days and a real NFT sold into it. The test network deployment on a copy of
  Base Sepolia.
- **Simulations** of a year of trading against the real engine:
  [ECONOMICS-REVIEW.md](ECONOMICS-REVIEW.md#12-december-2026-the-bid-that-never-jumps).

The invariants, checked after every random step:

- the Treasury's balance equals budgets, unallocated money and owed project shares;
- the engine, the Vault and the vault raffle never hold ETH;
- every holding not yet released is owned by the Vault, and every released one is not;
- the bid is never above its cap or its budget;
- a buyer at auction pays exactly the auction's price, and never less than its reserve;
- the marketplace holds exactly the escrow of its open offers;
- the points tree equals the sum of balances, and its freeze counter the number of draws in flight;
- every unclaimed raffle prize is in the raffle contract;
- a random word for a request that is not current always reverts;
- the prediction market covers every open claim, and the games hold exactly their bankroll, reserved funds, open wagers
  and owed winnings.

### Slither

Version 0.11.6 on `src/`, with 54 results rated high or medium. Every one was looked at:

| Detector | Results | Why it is not a fault |
|---|---|---|
| `arbitrary-send-eth` | 6 | A pledge pays its project, the modules pay recorded recipients, and the sweeper moves the caller's own money |
| `reentrancy-eth`, `reentrancy-balance` | 8 | Behind `nonReentrant`, or the state is settled before the call; the pledge's reentrancy is tested (`test_reentrancyFromThePayout`) |
| `weak-prng` | 2 | A remainder of time in a price formula, not a random number |
| `divide-before-multiply` | 8 | Rounding in prices, always against the caller or by less than a wei per step |
| `incorrect-equality` | 6 | Comparisons with zero or with a state, not with a balance somebody could nudge |
| `uninitialized-state`, `uninitialized-local` | 18 | Filled through storage pointers, or meant to start at zero |
| `unused-return` | 6 | The value is not needed there |

## What the owner of the full version can take

The core is described in [SECURITY.md](../SECURITY.md#who-can-do-what-in-the-core). In the full version, which runs on test
networks only, the owner could also take:

| Contract | Through | What |
|---|---|---|
| Vault | `setRaffle`, once | NFTs, at the weekly pace, by naming a raffle of its own |
| VaultRaffle, Games, TicketRaffle, Lottery | `setRandomness` | Undrawn prizes and bet outcomes, by choosing the random word |
| Points | `setRate` | Unlimited points for itself |
| PredictionMarket | `setOracle` | Losing stakes, by dictating the price |

It cannot reach ETH in open marketplace offers, project shares that have accrued, raffle prizes that have a winner, stakes
in a void market, funds reserved for open bets, or the games bankroll, which belongs to its share holders.

## Not verified by anyone

- **Anything, by a professional.**
- **The detailed findings of review 16**, and the hand-over checks as they were rewritten after it.
- **Any deployment on a public network.** Everything ran on local chains and on copies of Ethereum and Base Sepolia.
- **An answer from a live Chainlink coordinator.** On those copies the real coordinators accepted the requests; the
  answers were simulated, because a copy cannot get one.
- **Verified source code on a block explorer**, and the hand-over with a Safe whose signers are different people.
- **A real browser wallet in the web app**, and the web app's security since its review in October.
- **The keeper against the live OpenSea API**, which it needs for finding listings below the bid.
- **NFT contracts with unusual behaviour** beyond the 98 that were tried.
- **The games' last hardening** after review 11 (on-chain spread limit, open-wager cap, pause after refunds, six-hour
  refund): tested, not reviewed again. The campaigns that reviews 8 and 10 wrote for the house were removed when later
  changes made them invalid; no campaign exercises deposits and redemptions with bets open.
