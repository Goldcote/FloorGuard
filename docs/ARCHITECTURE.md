# Architecture

This document describes what the contracts in `src/` do today. The original
concept documents are kept for history in
[WHITEPAPER-v0.1.md](WHITEPAPER-v0.1.md); where the two differ, this file and the
code are right. The differences are listed at the end.

## Two sizes

The contracts can be deployed in two profiles.

- **Core** is what a project needs to have its royalties buy its floor: the Treasury, the BuybackEngine, the
  Vault with its randomness adapter, the SalesFloorOracle, the FloorPledgeFactory and the FloorSweeper. It is
  all the deploy script will put on a network where ETH is worth something: 19 transactions, about 12.2
  million gas.
- **Full** adds the marketplace, points and raffles, prediction markets, games, the lottery, ticket raffles
  and licences. It runs on test networks and local chains, about 33 million gas.

A part that was not deployed is recorded as the zero address, and the app and the keeper leave out what is
not there.

## Contracts

| Contract | Profile | Role |
|---|---|---|
| `Treasury` | core | Holds a separate buyback budget per collection. Only the BuybackEngine can spend from it. |
| `BuybackEngine` | core | Quotes a standing bid per collection that climbs until a holder sells into it. Pays from the collection's budget and sends the NFT to the Vault. |
| `Vault` | core | Locks bought NFTs. From 90 days a daily random draw picks holdings to unlock, if the 30-day median floor is high enough, under a weekly cap. Then a public Dutch auction, or a raffle if there is one. |
| `FloorPledge` | core | A royalty address. Splits what arrives between a collection's budget and the project. |
| `FloorPledgeFactory` | core | Creates pledges and keeps the list of them. Has no owner and holds nothing. |
| `FloorSweeper` | core | Lets anyone buy a listing below the bid and sell it into the bid in one transaction, with borrowed money if needed. Holds nothing. |
| `SalesFloorOracle` | core | Floor from the protocol's own floor-type sales (lower median of the last 7). |
| `ChainlinkVRFRandomness` | core | Adapter from the randomness interface to Chainlink VRF v2.5. |
| `Marketplace` | full | Escrowed ETH offers on one token or on any token of a collection. A holder accepts to swap. 2% fee to the Treasury, ERC-2981 royalties honoured up to a cap. |
| `PredictionMarket` | full | Pooled higher/lower bets on a collection's floor. 3% fee on winnings to the Treasury. |
| `Games` | full | Dice, coinflip and slots against a house bankroll. Half of the edge on each wager goes to the Treasury; the bankroll keeps the other half. |
| `Lottery` | full | A pooled ETH lottery per collection. 5% of each pot goes to the Treasury. |
| `TicketRaffle` | full | Anyone raffles an NFT for paid tickets. 5% of ticket revenue goes to the Treasury. |
| `IPLicenseManager` | full | Sells time-limited licences for NFTs held in the Vault. Licence fees go to the Treasury. |
| `Points` | full | Non-transferable points earned per ETH of fees generated. Raffle weights. |
| `VaultRaffle` | full | Raffles vault NFTs to points holders using a randomness provider. |
| `PushFloorOracle` | full | Floor pushed by trusted reporters from off-chain data. |

```mermaid
flowchart TD
    S[Sales on any marketplace<br/>that pays royalties] -->|royalty| P[FloorPledge<br/>the project's payout address]
    P -->|pledged share| T[Treasury<br/>budget per collection]
    P -->|the rest| PR([Project])
    M[Full version: marketplace,<br/>games, prediction markets] -.->|fees, per collection| T
    T -->|pays the seller| B[BuybackEngine<br/>climbing floor bid]
    H([Holder]) -->|sells any token| B
    B -->|NFT| V[Vault<br/>moving lock from 90 days]
    V -->|public auction, proceeds| T
    V -.->|full version: prize| R[VaultRaffle]
    B -.->|sales| O[SalesFloorOracle]
    O -.->|floor| V
```

## Floor pledges

A project creates a `FloorPledge` through the factory and names it as the payout address for its creator
earnings, on OpenSea or anywhere else that pays royalties, or as the place its mint proceeds go. Nothing
about the collection or where it trades has to change.

- **Splitting.** `flush()` can be called by anyone. Of all the ETH and wrapped ETH that arrived, the pledged
  share goes to the collection's budget and the rest to the project. If the project's address cannot take
  ETH, its part waits in the pledge (`owedToProject`) and the floor's share goes ahead without it; the
  project can collect it elsewhere with `withdraw`.
- **The pledge** (`pledgeBps`) can be raised at once. A lower one is announced on chain and takes effect with
  the first split after 30 days, for what arrives from then on. `lockPledge` promises not to lower it before a
  date, or ever.
- **What it cannot do.** It binds what arrives at it. It cannot stop a project from pointing its royalties
  somewhere else, which anyone can see from the sales that follow.
- **Other tokens** go to the project whole (`rescueToken`, `rescueNft`). Wrapped ETH is income and leaves only
  through `flush`. `unwrap(wrapper)` turns the balance a pledge has in a pool that works like wrapped ETH,
  such as Blur's bidding pool, into ETH, so that it is split like everything else. Anyone may call it.
- Each pledge is a contract of its own and not a proxy, so receiving ETH costs almost nothing: a mint
  contract that pays out with `transfer` and its 2,300 gas can still pay it.
- `FloorPledgeFactory` keeps two lists: `pledgesOf(collection)`, to which anyone can add, and
  `pledgesBy(creator)`, to which only the creator can. The second is how the app finds a project's own pledge.

## Marketplace

There are no listings. A buyer escrows ETH in an offer, either for one token
(`makeOffer`) or for any `quantity` tokens of a collection
(`makeCollectionOffer`). A holder calls `acceptOffer(offerId, tokenId,
minProceeds)` and the swap is atomic. The offerer can cancel the unfilled part at
any time.

On each sale the price is split three ways:

- **Fee** (`feeBps`, default 2%, hard cap 5%) goes to the Treasury as budget for
  that collection.
- **Royalty** is read from ERC-2981 and truncated at `royaltyCapBps` (default 5%,
  hard cap 10%). If the receiver cannot take ETH, the royalty is added to the
  protocol fee instead and treated like it.
- **The rest** goes to the seller. `minProceeds` protects the seller from a fee
  or royalty change between signing and inclusion.

Any ERC-721 contract can be traded, but only collections the owner marks as
supported take part in the flywheel. For an unsupported contract the fee goes to
the Treasury's unallocated pool, no points are earned and no sale is recorded in
the oracle. This stops someone deploying a throwaway collection to farm points.

## Treasury and budgets

Money is not pooled. `deposit(collection)` credits that collection's budget, so
a collection's royalties and fees are spent on buying that collection's tokens
and one collection cannot spend another's. ETH sent without a collection sits in
`unallocated` until the owner assigns it with `allocate`.

The address that may spend budgets (`spender`, the BuybackEngine) is set once, at
deployment, and cannot be changed by anyone afterwards. Neither can the Vault's
engine. So no owner action redirects a budget: it leaves only to somebody who sells
a token of that collection into its bid.

### Where the money sits

| Pot | Filled by | Leaves to | Who decides |
|---|---|---|---|
| A pledge | Royalties and whatever else is sent to it | The collection's budget and the project | Its project sets the share; anyone may split |
| Collection budget (`budgetOf`) | Pledges, fees on that collection, vault auction proceeds, donations | Holders who sell into the floor bid | Nobody per payment; the collection's steward sets the bid's terms |
| Project share (`owedTo`) | The owner-set share of a collection's fees, at most 50% | The project's recipient address, when it claims | The owner sets recipient and share |
| Unallocated | Plain ETH transfers, fees from unsupported collections | A collection budget | The owner, with `allocate` |
| Games bankroll | Depositors, who receive shares; losing stakes; half of each edge | Winning players, and share holders who redeem | Share holders. The owner cannot withdraw it |
| Marketplace escrow | Open offers | The seller on acceptance, or back to the offerer | The offerer and the seller |
| Prediction pools | Bets | Winners, or refunds when void | The oracle price |
| Ticket raffle revenue | Ticket sales | The raffle's creator, 5% to the Treasury, or refunds | The raffle outcome |
| Lottery pots | Ticket sales | The round's winner, 5% to the Treasury, or refunds | The draw |

There is no team wallet and no staking pool, and no token today. Vault auction proceeds are
recycled capital and are not split with the project.

### Who controls it

Every contract except the pledges, their factory and the sweeper has one `owner`, set at deployment. On a
network where ETH is worth something the deploy script accepts only one arrangement: an OpenZeppelin
`TimelockController` with a delay of at least two days owns every contract, and a multisig (`OWNER`) is its
only proposer and executor. Each owner action is then public for the delay before it can run. On a test
network the owner may be a plain key.

[SECURITY.md](../SECURITY.md) lists what nobody can do, what the owner can do after its wait, what the
guardian can do at once, and what a project can do for its own collection. In short: the owner cannot reach
budgets, and NFTs leave the Vault only by public auction or, where a raffle exists, as its prizes.

Whether a raffle can exist is a choice at deployment. With `VAULT_RAFFLE=never` the Vault gives up naming one
for good (`renounceRaffle`), and nobody, whoever the owner is, can take an NFT out except by buying it in a
public auction. With `VAULT_RAFFLE=later` the owner can still name one, once.

Every contract is built through the factory at `0x4e59b44847b379578588920cA78FbF26c0B4956C` that all networks
share, with the block as the salt. Its address then follows from its creation code, its constructor's arguments
and the block, so an address proves how the contract behind it began.

Ownership transfers are two-step. `script/AcceptOwnership.s.sol` completes the hand-over: it first recomputes
every address from this repository's code, checks where each contract points, reads everything that has happened
to it since, and refuses if the deployer did anything that a clean deployment does not do.
`script/CheckDeployment.s.sol` does the same for anyone, at any time, without a key.

### Adding a collection

Nobody has to be asked. Whoever owns the NFT contract (what its `owner()` returns) is the collection's
*steward* and can open and run its floor bid, set its lowest auction price (`setMinReserve`), and point a pledge
at it. For a contract without an owner that can act, the protocol's owner can name a steward
(`appointSteward`). In the full version the owner still chooses which collections take part in the marketplace,
points, players' share, prediction markets, games and raffles; `script/AddCollection.s.sol` does all of that in
one run.

After that, no bot is needed to carry out buybacks: holders sell into the bid themselves.

## BuybackEngine: the climbing bid

The engine needs to buy at the lowest price a holder will accept without being told what that price is. So the
bid starts at almost nothing and climbs until somebody sells. For each collection the steward sets four terms:

| Term | Meaning |
|---|---|
| `basePrice` | Up to here the bid climbs fast. Near the floor, or a little below. |
| `maxPrice` | The bid never goes above this. |
| `growthBpsPerDay` | The slow climb above the base, as a share of the base a day (at most 50%). |
| `stepDownBps` | The drop after each sale (at most 50%). |

```
climb(t) = from * 2^(t / 6 hours)                         until it meets basePrice
           basePrice * (1 + growthBpsPerDay * days since) from there, up to maxPrice
bid(t)   = min(climb(t), the collection's budget)
```

(Each doubling is drawn as a straight line.) A new bid starts from 0.0001 ETH, so a base of 1 ETH is reached
after about 79 hours if nobody sells before. A sale starts the next round one step below its price.

Any holder can sell any token of the collection at the bid as it stands: `sell(collection, tokenId, minPrice)`
after an approval, or in one transaction and without one by sending the token to the engine with
`safeTransferFrom` and the lowest price they accept. The second way also works for collections that let owners
move their tokens but stop contracts from pulling them.

### The bid never jumps

One rule keeps this safe for people who do not trust each other: **nothing anybody does raises what a seller
is paid within a transaction. Only time raises it.** That holds for the steward changing the terms, for the
owner, and for money arriving.

- **Late money does not raise the bid.** With a thin budget the bid is the budget itself. When a budget grows,
  the Treasury tells the engine, and if the budget did not cover the climb until then, the climb goes on from
  the old budget. This is why paying into a budget has to be sent with enough gas for that notice: a call that
  leaves too little for it reverts.
- **New terms go on from the standing bid.** A higher base is reached by climbing to it, at the usual speed.
- **Every price is open to everybody before a higher one is.** So nobody can shut the others out, let the
  price rise, and sell to themselves.

And the other way round: **nobody can dip the bid for a moment.** Terms whose base or cap is below the standing
bid, a smaller drop after a sale, and reopening after a pause all start the bid from 0.0001 ETH again. Whoever
turns away a seller they see coming gives up the whole climb.

### The base follows the market

A sale far below the base, on the way up or because the budget is thin, lowers the base by three steps, but
never by more than half before the usual step. A few such sales bring the base to a fallen market, and one
token given away does not wipe it out.

### Guardian and pause

A `guardian`, if set, can lower a collection's base and cap (`lowerBid`) or stop its bid (`pauseBid`), at once.
Of a price given and the price that stands, the lower counts, so nothing that comes first can make its call
fail. It can never raise anything, and only the protocol's owner can let a bid run again that the guardian
paused: a fast key for a bad day while the owner sits behind a timelock.

### What it pays

No oracle is involved. Holders compete to be the first to accept once the bid reaches the lowest price any of
them will take. In simulations with competing sellers the bid never paid more than the floor, in steady, rising
and falling markets and when a lump of money arrived after a crash. The rule needs other sellers: a single
patient holder who dominates a collection can wait for a higher price, up to the cap, and whoever can mint more
tokens can sell those. [ECONOMICS-REVIEW.md](ECONOMICS-REVIEW.md) has the numbers and
[SECURITY.md](../SECURITY.md) says what to look at before funding a collection.

Speed has a price too. The bid buys one token per climb, so a very large budget is spent slowly: at 10% a day
and a 15% drop, about 0.57 floor tokens a day at most. A steward who expects more sets a steeper climb or a
smaller drop and accepts that a patient seller can take more.

### Buying what is listed cheaper

Where a listing on another marketplace is cheaper than the bid, `FloorSweeper` lets anyone buy it and sell it
into the bid in one transaction, borrowing the money for that transaction if the network has a flash lender.
Whoever calls it keeps the difference, less gas. It refuses bundles, reverts unless the promised profit is left,
and holds nothing between transactions. So an undercut listing is somebody's reason to sell into the bid.

## Vault

Each buyback creates a holding with its purchase price and time.

### The moving lock

A fixed unlock date is a date traders can wait for, and an unlock triggered by
one oracle reading is a trigger anyone can watch or push. Holdings therefore
unlock on dates nobody knows in advance, against a floor nobody can move in a
moment, and never all at once.

- **No unlock before 90 days** (`MIN_LOCK`).
- **A daily draw.** Anyone can call `requestUnlockRound` once a day; the Vault's
  randomness provider answers with one word, and a word that arrives a day or
  more late is ignored. The word picks each holding whose 90 days had passed
  when the draw was requested with a chance that rises with its age, from 0.5%
  at 90 days to 5% at a year (`drawChanceBps`). With the floor condition met,
  about two in three holdings unlock by six months and nearly all by a year, but the
  day is unknown until it comes. A word can be used for a day after it arrives.
- **A floor that takes a month to move.** Anyone can call `sampleFloor` once a
  day per collection to record the oracle's floor. The unlock condition reads
  the lower median of the last 30 days of samples, usable with at least 15, as
  it stood when the day's draw was requested (`drawMedianFloor`): the first
  sample after a request records that median before it can push an old sample
  out, so a sample taken once the draw is known cannot change the outcome.
  Moving the median takes more than half of a month's samples, not one moment.
- **Readings from the bid's own purchases.** A core deployment has no
  marketplace, so the sales oracle hears only of what the bid buys. It gives a
  price once it has seen three sales within thirty days, and the Vault takes a
  sample from it for seven days after the last one. A bid that buys about three
  tokens a month is enough for a median (`test/CoreRelease.t.sol`). Below that
  a collection's holdings unlock only by governance, or once the Vault reads
  another oracle. Of the 121 collections in
  [research/royalties](../research/royalties/README.md), 68 would have been
  above that line in the last 90 days with half of their royalties pledged, and
  80 with all of them.
- **A required floor that falls with age.** A picked holding unlocks only if
  that median is at least `requiredFloorBps(age)` of its purchase price: 130% at
  90 days, falling in a straight line to 100% at a year. A holding bought near a
  peak is not locked forever once the market has come back, but the Vault never
  sells below what it paid. The multiple used is recorded (`unlockBpsOf`) and
  is the holding's unlock price for its auction.
- **A weekly release cap.** At most 5% of a collection's holdings (counted when
  the window opens, players' holdings included), and at least one, can unlock in
  a seven-day window that opens with the first unlock after the last one closed
  (`releaseAllowance`), so a rally cannot release a whole vintage at once. The
  windows are fixed, not rolling: up to twice the cap less one can unlock close
  together across a boundary. Picked holdings compete for the cap, and whoever
  calls `unlock` first chooses which of them uses it. The owner's unlocks count
  like any other, so nobody can empty the Vault onto the market, and a relock does
  not return the slot.
- `unlock` is permissionless and succeeds when all of the above hold
  (`canUnlock`).
- The owner can `governanceUnlock` early, or `relock` to extend. Without a
  randomness provider, holdings unlock only by governance (a word already
  received stays usable for the rest of its day). Anyone can trigger one paid
  randomness request a day, even when no holding could unlock.

### The players' share

This is part of the full version: it needs a raffle. In collections the owner has
switched it on for (`setPlayersCollection`), `playersShareBps` of purchases (20%, one
in five, by default; the owner can set 0 to 50%) are set aside for players when they
are bought, spread evenly by a running remainder. It is a choice per collection
because anyone can open a bid for a contract of their own, whose tokens should not
become prizes. Such a holding is locked for 30 days (`PLAYERS_LOCK`) and
never goes through the draw: after 30 days anyone can call `releaseToPlayers`,
which sends it to the vault raffle, where points holders (traders and players
alike) compete for it. The owner can take a holding out of the players' share
(`removeFromPlayers`), for example while points are too thin for a fair raffle;
it then joins the moving lock, never before 90 days. Players' holdings cannot be
licensed. Every token given to players is a token back in
circulation, so the share trades supply reduction for something to play for:
with the default, the bid still buys one token for every fifty traded, but
about one in sixty-two stays off the market.

### Release

- While a holding is unlocked, the owner can `relock` it, `startAuction`, or `sendToRaffle` if there is a
  raffle. If it is still unlocked 30 days after it unlocked (or after an auction on it was cancelled), anyone
  can start the auction.
- **An auction is announced a day ahead.** Whoever starts it, it can first be bought `AUCTION_NOTICE` (one day)
  later, so nobody can start and buy before others have seen it.
- The reserve is the highest of the unlock price (the multiple recorded at unlock, 130% after a governance
  unlock, times the purchase price), the oracle floor if there is a fresh one, and the collection's own minimum
  (`minReserveOf`, set by its steward or the owner). An auction does not need a working oracle.
- It opens at 16 times its reserve, or 16 times the median floor recorded when the holding unlocked if that is
  higher. The price halves every day and holds at the reserve. The opening price is deliberately far above the
  market, so the sale price is found by buyers competing on the way down. With a single interested buyer the
  sale price is the reserve. This matters because the sales oracle can be pushed down for free: a low reading
  lowers the reserve towards the unlock price but cannot make the auction open below market, unless the market
  is more than 16 times that opening basis. The recorded floor is a 30-day median, which is harder to move than
  one reading but still a help, not a guarantee: `minReserveOf` is the protection to rely on.
- An auction that has rested at its reserve for a day or two without a buyer can be restarted by anyone.
  Proceeds go to the collection's budget.
- `startExitAuction` lets the owner choose how far the price may fall, to leave a collection that has collapsed.
  It opens as high as any other auction and falls once a day in public, so everyone else can buy before it gets
  cheap. Only the owner can restart or replace such an auction. `cancelAuction` takes a holding off auction and
  starts the 30-day window again.

## PredictionMarket

Anyone can open a market on a supported collection. The floor is snapshotted at
creation, betting is open for `bettingPeriod` (at most a tenth of `duration`), and
the market settles on a floor price published at or after `duration`. A price
from before the settlement time is never accepted, so nobody can bet on the
price the market will settle on. A market can only be created on a price at
most an hour old. Later bettors still know more than earlier ones, which is why
the betting period is kept short.

- Winners split the losing pool in proportion to their stake. The fee is taken
  from their winnings, not their stake.
- A market is void, with full refunds, if one side has no bets, the price moved
  by less than the dead band (2% of the start price by default), or the oracle
  has no fresh price for three days after settlement.
- A market settles on the oracle price at the moment `resolve` is called, so
  someone has to call it promptly; see [SECURITY.md](../SECURITY.md).

## Games

`Games` has two games on one bankroll. In dice the player picks a chance of
winning from 1% to 95%, and a coinflip is a 50% roll. Slots pay a fixed table
from one roll: 50x at 0.2%, 10x at 1%, 5x at 4%, 2x at 15% and 1x at 30%, which
averages exactly 1x the stake. The edge (default 2%) is taken from the wager. Half of it is paid to the
Treasury as a fee for the collection the player chose to back, and half stays in
the bankroll. The
rest is played at fair odds against the house bankroll, so the stake itself gives the bankroll no expected gain or loss. The bankroll
keeps a share of the edge (`bankrollShareBps`, half by default) to pay for the
risk it carries; the other half goes to the Treasury as buyback budget. With
the share set to zero the whole edge funds buybacks, but the bankroll then
earns nothing, and its typical path is downward even though its average is
flat.

### The house

Anyone can fund the bankroll and receives shares in it; the holders of shares
are the house. Shares gain value from the bankroll's half of the edge and from
players' losses, and lose value when players win. The owner has no way to
withdraw the bankroll.

Deposits and redemptions are requests, and two rules price them:

1. **A request waits for the bets open when it was made.** `deposit` and
   `redeem` record the request; it can be carried out, by the account that made
   it, once every one of those bets has been settled or refunded. The request is
   therefore always priced after those results are in, and a bet opened in front
   of the request itself only makes it wait.
2. **Bets open when a request is carried out count against whoever carries it
   out.** A deposit is then priced as if the house wins every open bet, and a
   redemption as if it loses them all (it pays the shares' part of the free
   bankroll only). With full knowledge of every open bet's result, carrying out
   a request never leaves the requester better off than waiting, so a request
   left standing is not a free option.

With no bet open both rules do nothing: the request is carried out at once, at
the house's funds per share. `shareValue` gives that fair value at any time;
`previewRedeem` and `previewDeposit` give what would be paid or issued right
now.

Every request names the most it will give up against fair value
(`maxSpreadBps`). The contract checks that against the fair value at the moment
of execution; if carrying it out would cost more, a `deposit` or `redeem` stays
pending and an `executeDeposit` or `executeRedeem` reverts. Zero means "only at
fair value". This is the protection against another holder opening bets in
front of an execution: whatever spread a requester tolerates, someone else can
make them pay, so tolerate little and wait for a quiet moment.

What carrying out a request with bets open can cost is bounded:

- on the way out, the shares' part of what is set aside for open bets, which is
  at most a fifth of the house's funds when the bets are placed;
- on the way in, the open wagers against the house's funds, which are capped at
  a fifth when bets are placed, so at most a sixth.

How often a quiet moment comes depends on how busy the table is. In a review's
model with eight-second randomness, a holder asking for at most 1% waits
seconds with one bet open on average, about a minute and a half with ten, over
an hour with twenty, and with fifty the moment did not come in the simulation
at all. A busy house is expensive to leave.

A pending deposit is held apart from the bankroll and can be cancelled. Shares
with a pending redemption stay at risk until it is carried out. The last holder
cannot redeem everything while bets are open; a holder who leaves while only
dust holdings remain still leaves what is set aside to nobody.

If randomness stops arriving, bets are refundable after six hours
(`REFUND_TIMEOUT`); `refundMany` refunds several at once. After any refund no
new bet is accepted for ten minutes, so a table that someone keeps full with
free, refundable bets during an outage has to empty, and requests can then be
carried out at fair value.

Both pricing rules came from reviews breaking a design that had only one of
them; [AUDIT.md](AUDIT.md) has the history.

The house's side of each bet is set aside when the bet is placed, so every
outcome can always be paid. One wager can be at most 1% of the free bankroll, one bet can risk at most 1% of
it, and
all open bets together at most 20% of the house's funds, with their wagers capped at 20% as well. Both limits are checked
when a bet is placed; a later win or redemption can leave open bets
above 20% of what remains, but their payouts stay fully set aside. A bet whose randomness
has not arrived within six hours is refunded, and randomness that arrives later than
that is ignored, so nobody can choose between a late result and a refund.

Each bet costs the operator one randomness request, which on Ethereum mainnet is
likely to exceed the fee on a small wager. Set `minBet` accordingly.

## Lottery

`Lottery` runs rounds per collection. The owner sets a ticket price and a round
length for a collection; the first ticket bought opens a round, and the first
ticket bought after a round has ended opens the next. When a round ends, anyone
can `draw` it: one random ticket wins the pot, 5% of which goes to the
collection's buyback budget. A round whose pot is below `minPot` is refunded
instead of drawn, and a round still undrawn a week after its end can be aborted
into refunds by anyone, though never while an answer to a pending draw would
still be accepted. From that time on, `draw` itself opens refunds instead of
requesting randomness again. Ticket price, fee and minimum pot are fixed for a round when
it opens.

## Ticket raffles

`TicketRaffle` lets anyone raffle an NFT they own, from a collection the owner
has approved. The creator sets a ticket price, a minimum and maximum number of
tickets and a duration, and the NFT is held in escrow. When the raffle ends,
anyone can `close` it:

- if the minimum was reached and the ticket revenue is at least `minPot`, a
  random ticket wins the NFT, the creator receives the ticket revenue and 5%
  goes to the Treasury as a fee for the collection (so the project share, if
  any, is taken from it first);
- if not, every buyer can take a refund and the creator can reclaim the NFT.

The creator can cancel only while no ticket has been sold, and the fee is fixed
when the raffle is created. Late randomness is ignored, as in the other modules.

Buyers can always reach either a draw or a refund. If a raffle cannot finish,
because its randomness never arrives or the NFT cannot be transferred, anyone
can `abort` it into refunds a week after it ended (its scheduled end, or the
moment it was closed if it sold out earlier), or a week after its draw was
requested if a winner was drawn but nobody could settle. A raffle cannot be
aborted while an answer to its pending draw would still be accepted, and once
the abort time has passed `close` opens refunds instead of requesting a draw.

## IP licensing

`IPLicenseManager` sells time-limited licences for the artwork of NFTs held in
the Vault. The owner defines numbered tiers per collection, each with a price
and a duration. The licence fee goes to the Treasury as a fee for that
collection, so the project share, if any, is taken from it first. Only locked
holdings can be licensed, and licences are tracked per tier: holding one tier
never hides or shortens another.

A licence is in force until its term ends or it is revoked, while the Vault
holds the NFT outside an auction. It is suspended while the NFT is on auction,
in force again if the auction is cancelled, and over for good once the NFT is
sold or raffled, which can happen before the term is up. Revoking any licence
bans that licensee from the holding: none of their licences for it is valid and
they cannot buy another until the owner lifts the ban.

The contract records who paid for which licence and nothing more. Whether the
Vault may sublicense a collection's artwork depends on that collection's own
terms, and the licence text has to exist off-chain.

## Points and raffles

Points are credited per ETH of **fees that reach the buyback budget**, not per
ETH of volume, at a rate set per module. A project's share of a fee earns no
points. Three modules credit points: the Marketplace, the PredictionMarket and
Games. Ticket raffle, lottery and licence fees fund buybacks but earn none. Each fee is credited once. On the Marketplace it is split equally between buyer
and seller, in Games the player is credited for the edge on each wager, and on
the PredictionMarket half goes to the winners who pay the fee and half to the
losers whose stakes funded it. Points follow fees, so farming them pays into
buyback budgets, but a farmer who also sells into the bid takes part of that
back.

Earning points is a single storage write to `pendingOf`, which keeps trades
cheap enough for Ethereum mainnet. Pending points do not count in raffles until
they are activated with `flush(user)`, which anyone can call for anyone. The
seven-day announce period before each draw is the time to do it. Activation
stops for everyone the moment anyone calls `draw`, which can be the first block
after the announce period, so someone should run `flushMany` for holders before
then. The owner can require a minimum of activated points before any draw
(`minPointsToDraw`); a raffle is only a fair distribution when the fees behind
the activated points are large against the prize.

Activated balances are the leaves of a 16-ary sum tree, six levels deep (about
16.7 million holders). Activating writes seven slots. Picking the holder of a
random point reads at most 96 slots and never loops over users.

`VaultRaffle.draw` requests randomness once the seven-day announce period has
passed, and freezes point weights until the randomness arrives. Only one draw
can be in flight at a time, and after any draw ends there is an hour before the
next can be requested, so points can be activated in between. Points cannot be
activated in that window, so they count from the next raffle. Without the
freeze, anyone who saw the random word before it landed could add just enough
points to steer the result. The winner keeps 20% of their points. Randomness
that arrives more than a day late resets the draw instead of picking a winner,
a request abandoned through `resetDraw` is never accepted later, and a reset
draw cannot be requested again for an hour.

A raffle cannot be drawn until the activated points are at least
`minPointsRequired`: the larger of the owner's `minPointsToDraw` and
`pointsPerPrizeWei` (10,000 by default) times what the Vault paid for the prize.
At the deployed rate of 2,500 points per ETH of fees that means fees of at least
four times the prize's cost behind the activated points, the bound below which
a raffle can be farmed for profit. Prizes waiting for enough points stay in the
raffle contract.

A won prize vests for `vestingPeriod` (30 days by default, at most 180) before
`claim` will deliver it. Once a prize is in the winner's wallet it can be sold
anywhere, like any NFT; the vesting only means a token won for nothing is not
dumped on the market the day it is won.

## Oracles

Both implement `IFloorOracle.floorPrice(collection) -> (price, updatedAt)` and
revert when they have no price. Consumers apply their own staleness limit.

- `SalesFloorOracle` records only floor-type sales: collection-offer fills and
  buyback fills. In both, the seller chooses which token to give up, so the price
  reflects the cheapest token. Sales of specific tokens are ignored because they
  may be rares.
- `PushFloorOracle` stores what its reporters push.

The bid itself reads neither. Deployed defaults: the Vault reads the sales oracle
and the PredictionMarket reads the push oracle. The Vault's unlock condition reads its own 30-day median
of daily samples of its oracle, not the oracle directly. The sales oracle uses sales up to 30 days old
(`maxAge`) and the Vault a price up to 7 days old (`maxOracleAge`). An old price can make an unlock early
or late, but no auction sells below what the holding needed to unlock.

## Differences from the v0.1 whitepaper

| Whitepaper | Code | Why |
|---|---|---|
| Fees of its own marketplace fund everything | Royalties from any marketplace, through a pledge; the own marketplace is part of the full version | A new marketplace has no trades to begin with. Royalties that are already being paid do not have to be moved |
| Engine "accepts an offer" to buy | Engine quotes a climbing bid that holders sell into | The marketplace has bids only, so there was nothing for the engine to buy from |
| Treasury triggers a buyback inside `receive()` | Buybacks happen when a holder calls `sell` | Every fee payment would have carried the gas and reentrancy risk of a purchase |
| One shared treasury | A budget per collection | Fees from a collection defend that collection |
| Chainlink NFT floor feeds, Reservoir | Pluggable oracle with two implementations | Avoids depending on one external feed |
| Points per ETH of volume | Points per ETH of fees | Volume can be wash traded for free in some modules; fees cannot |
| Snapshot of points at raffle time | Weights frozen from the draw request until randomness arrives | Same effect as a snapshot without copying every balance |
| Royalties not mentioned | ERC-2981 honoured, capped | The 2024 paper's starting point was zero-royalty venues |
| Vault unlock after a fixed lock at a price threshold | A daily random draw from 90 days, a 30-day median floor, a falling threshold and a weekly cap | A fixed date and a one-reading trigger let traders anticipate and force supply |

## Chains

The contracts are plain Solidity 0.8.28 compiled for the Cancun EVM, pay in
native ETH and trade standard ERC-721 tokens. They deploy unchanged to Ethereum
mainnet and to EVM rollups such as Base, Arbitrum and Optimism. The largest
contract, the Vault, is 16.2 KB, under the 24 KB limit.

## Not built yet

- Revenue-share and exclusive licences
- A governance token. There is none today; the owner is a multisig behind a timelock
- Pledges in other currencies than ETH and wrapped ETH
- Points that count only for the collection that earned them (see [SECURITY.md](../SECURITY.md))
- Burning vault NFTs
- Streak, referral and daily bonuses for points
- A share of prediction fees for the NFT project
- AI or bot strategies and pooled strategies from the 2024 paper
- The desktop (Tauri) shell around the web app
