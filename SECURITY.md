# Security

**This code is unaudited and experimental. Do not deploy it with real funds.**

FloorGuard has had no professional audit, no formal verification and no time on a
public test network. It has been through many automated reviews by AI agents, whose
findings were acted on; [docs/AUDIT.md](docs/AUDIT.md) records them. That is not a
professional audit, and tests that pass are not the same as being safe.

This page says who can do what, and what can go wrong. The first part is about the
core: budgets, floor bids, the vault and floor pledges. That is all a first launch
on a real network would contain; the deploy script refuses anything else there.
The second part is about the full version (marketplace, points, raffles, prediction
markets, games, licences), which today runs on test networks and in the demo only.

## Who can do what in the core

On a real network the owner of every contract is a public timelock: each of its
actions is visible for at least two days before it happens. Behind the timelock
stands a multisig. The deploy script refuses to run without both.

**Nobody can do this, the owner included:**

- take ETH out of a collection's budget, other than by selling one of its tokens
  into its bid;
- change where budgets go (the Treasury's spender) or who may put tokens in the
  Vault (its engine): both were set once and are fixed;
- raise what a seller is paid within a transaction, or faster than the bid climbs;
- take an NFT out of the Vault other than through a public auction, announced a
  day ahead, that opens at 16 times what the token cost or more and halves once a
  day, or through a raffle, if the deployment has one;
- unlock more than 5% of a collection's holdings (and at least one) in a week;
- touch a pledge: a pledge belongs to its project, and what it pledged goes to the
  collection's budget and nowhere else.

**The owner can do this, after the public wait:**

- name a raffle for the Vault, once, unless the deployment gave that up for good
  (`VAULT_RAFFLE=never`; then `raffleRenounced()` is true and auctions are the only
  way out). A raffle sends tokens to whoever its own rules pick, so naming one is
  the most powerful thing the owner can do: it is why the choice has to be made at
  deployment;
- change the terms of any collection's bid, and name a steward for a collection
  whose contract has no owner that can act;
- unlock or relock a holding, start an auction early, and start an exit auction,
  whose price may fall lower than usual (it still opens as high as any other and
  falls once a day in public);
- decide where ETH goes that arrived without a collection, and give a project up to
  half of the fees its collection generates from then on;
- change the source of floor samples and of the daily draw;
- shorten its own wait. OpenZeppelin's timelock can change its delay like anything
  else: it takes one public wait of the old length, after which there may be none.
  An `updateDelay` in the queue is a reason to look closely.

**Some can act at once, and only in the safe direction:**

- the guardian can lower a collection's prices or pause its bid. It can never raise
  or reopen one, and only the owner can lift its pause.

**A project can do this for its own collection, without asking anybody:**

- open, change, lower or pause its floor bid, and set the lowest price its tokens
  may be auctioned for. "Its own" means the account that the NFT contract's
  `owner()` returns, called the steward.
- raise a pledge at once; lower it with 30 days' notice, for what arrives after
  that; lock it until a date or for ever.

## Before you put money behind a collection

Budgets can only be spent on the collection's own tokens. That does not mean they
are spent well. **Look at the collection's contract and at its bid first:**

- **Whoever can mint more tokens can sell them into the bid.** Only a collection
  whose supply is closed is safe from its own creator.
- **Whoever can stop other people's transfers, or holds most of the collection, can
  wait for a high price and take it.** The bid climbs until somebody sells. It finds
  the lowest price only where sellers compete. With one patient party selling and
  everybody else silent, a review counted 6 sales at one and a half times the floor
  in ten days at the usual terms (10% climb a day, 15% drop after a sale), 95 at 50%
  and 5%, and 480 at 50% and 1%. The steeper the climb and the smaller the drop, the
  more such a party takes. The cap is the last limit.
- **A steward can spend the budget badly.** With a drop of zero the whole budget can
  go at one price in one transaction. The cap, the climb and the drop are public:
  read them.
- **A steward can keep a bid shut.** Pausing again and again freezes the money that
  others put in, for good. The owner can reopen the bid, and the steward can pause it
  again. Nobody can take the money, but nobody gets it back either.
- **A deposit cannot be returned.** Neither can a pledge's share once it is split.

## The floor bid

- **It never jumps, up or down.** A bid opens at 0.0001 ETH, doubles every six hours
  up to its base and climbs slowly from there. Money that arrives late does not raise
  it. Whoever lowers it below where it stands, or makes it drop less after a sale,
  starts it from 0.0001 ETH again. This is what stops a steward from refusing the
  sales they see coming and then selling at the top themselves.
- **Opening takes time.** A base of 1 ETH is reached after about 79 hours if nobody
  sells before. Someone who keeps restarting the climb can shorten a doubling to
  about four hours and ten minutes, no further.
- **It can be held down by selling to it cheaply.** At the usual terms that takes a
  token sold below the floor about every other day, and the collection's own budget
  keeps those tokens.
- **A cheap sale lowers the base** by half and one step at most.
- **Always name the lowest price you accept.** Every way of selling asks for it.
  Between signing and inclusion somebody else may sell first, and then the bid is
  one step lower.
- **Send with `safeTransferFrom` and a price, never with a plain transfer.** A token
  that reaches the engine by plain `transferFrom` is neither bought nor returned.
- **Add a margin to an estimated gas limit.** Paying into a budget, or splitting a
  pledge, can cost about 2,800 gas more in the block it is mined than in the estimate
  made a second earlier, and then the whole transaction fails. The app, the keeper
  and `forge script` add a margin. A bare `cast send` or a contract with a fixed gas
  limit does not.

## Floor pledges

- **A pledge binds what arrives at it, in ETH and wrapped ETH.** It cannot stop a
  project from pointing its royalties somewhere else. Anyone can see that in the
  sales that follow. Other tokens that end up in a pledge go to the project whole.
- **Anyone can create a pledge to any collection.** Only one that belongs to the
  collection's owner is the project's word. The app shows which is which, and
  `pledgesBy(owner)` is a list that nobody else can add to.
- **A lower pledge takes effect with the first split after its notice.** If nobody
  splits, the old share still applies to what is waiting.

## The vault

- **Unlocking follows a market that can be nudged.** A holding unlocks when the daily
  draw picks it (from 90 days) and the 30-day median of daily floor samples is high
  enough. Anyone may take the day's sample, so whoever samples first chooses the
  moment. In a core deployment the only sales recorded are those into the bid. Nobody
  can raise what the bid pays, so nobody can push the readings up; pushing them down
  costs a token each time, sold below the market. With the marketplace of the full
  version, pushing `SalesFloorOracle` down is free (the fee on a sale of 1 wei rounds
  to zero), so holding the median down for more than half of a month keeps a
  collection's holdings locked, and holding it up costs the fee on about four inflated
  sales a week. Unlocks are judged on the median as it stood when the draw was
  requested. None of this makes the Vault sell below its reserve.
- **Quiet collections stay locked.** The median needs about three purchases by the bid
  a month. With fewer, nothing unlocks by itself: the tokens wait, and only the owner
  can unlock them, in public and within the weekly cap.
- **The first caller chooses.** If a draw picks more holdings than the weekly cap
  allows, whoever calls `unlock` first decides which of them come out.
- **The draw needs Chainlink and somebody who pays it.** Until the subscription is
  funded and the adapter is one of its consumers there is no draw, and nothing
  unlocks by itself. The operator of the randomness, or a rollup's sequencer, could
  withhold a day's word it dislikes; that moves an unlock to another day.
- **A buyer decides an auction's price.** A high oracle reading can hold an auction
  above the market until it is restarted.

## Collections that restrict transfers

Many collections that enforce royalties let only approved contracts move their
tokens. Holders of most of these can still sell by sending the token to the bid
themselves. The strictest need one step by the project: adding FloorGuard's two
addresses (the engine and the vault) to the allow-list it already keeps. A project
that takes them off later, or stops all transfers, locks its collection's tokens in
the Vault until it undoes that. Of the 121 collections with royalties that were tried
on a copy of Ethereum, 92 worked as they are and 27 after that step. The projects of
the other two have stopped all transfers since:
[research/royalties](research/royalties/README.md). Tokens with transfer hooks,
blocklists or other surprises have been tested only as far as that.

## Handing over a deployment

The deploying key owns every contract until the final owner accepts, which with a
timelock takes at least its delay. **No money before that.** The scripts take nothing
from the deployer on trust:

- Every contract's address follows from this repository's code, the arguments it was
  built with and the block. An address that fits proves how the contract began.
- They read everything that has happened to it since, and name whatever a clean
  deployment does not do, what they do not know included.
- They read from the contracts what each one points to now.
- They print who controls what: the multisig with its signers, the guardian, who pays
  for the randomness. Whether those are the right people is for a person to judge.

The deployer can still act between that check and the acceptance, so
`script/CheckDeployment.s.sol` has to run once more afterwards, from a clean checkout
of the same commit and against a network endpoint of your own choice, before any money
goes in.

## The full version

None of this is part of a core deployment.

- **Oracle manipulation.** `SalesFloorOracle` can be moved by four wash trades in a
  single transaction, whatever the organic volume. Do not point the PredictionMarket
  at it. `PushFloorOracle` trusts its reporters completely.
- **Prediction settlement needs a keeper.** A market settles on the oracle price at
  the moment `resolve` is called, provided it was published after the settlement
  time. If nobody resolves promptly, whoever benefits can wait for a price they like.
  A price is rejected once it is a day old. Betting closes at most a tenth of the way
  through a market, but later bettors still see more recent prices than earlier ones.
- **A bet on the floor can pay for a flood.** Whoever bets on a lower floor gains from
  selling into it. [docs/ECONOMICS-REVIEW.md](docs/ECONOMICS-REVIEW.md) has the sums.
- **Raffle prizes are supply.** Every holding sent to a raffle, including the players'
  share of purchases in collections that take part, returns a token to circulation,
  for nothing, after 30 days of vesting. A prize can be sold anywhere.
- **Points can be bought by paying fees to oneself.** One point per unit of fee, and a
  farmer who also sells into the bid gets part of the fee back. Somebody who owns a
  whole collection outright, with their own money and a week of patience, still gets
  points for nothing. A raffle is safe only while the prize is worth much less than
  the fees behind the activated points: as a rule of thumb, at most a quarter. Set
  `minPointsToDraw` accordingly, run `flushMany` for holders before each draw, and
  prefer an auction, which always returns more to the budget. Points are not weighted
  by time and are shared across collections; the owner decides which contracts can
  credit them.
- **Points need activating.** Pending points do not count in a raffle. Someone has to
  call `flushMany` for holders before each draw, or holders activate their own.
- **Other things that need a keeper.** A ticket raffle with a winner has to be settled
  within a week of its draw or anyone can turn it into refunds. A lottery round or
  raffle not drawn within a week of its end is refunded. `keeper/` is a bot that does
  all of this; it has not been run on a public network.
- **Games and paid raffles.** Operating games of chance and paid raffles is regulated
  or prohibited in many jurisdictions; deploying `Games`, `Lottery` or `TicketRaffle`
  is the operator's legal responsibility. The same question applies to `VaultRaffle`,
  where the chance of a prize comes from paying fees, and to `PredictionMarket`, which
  takes bets on a price reported by a party the operator appoints. The bankroll
  carries variance: a run of player wins can shrink or exhaust it. On Ethereum mainnet
  a randomness request can cost many times the fee on a small wager: set `minBet` so
  the fee covers it. The fairness of every bet rests on the randomness provider.
- **House shares.** Anyone can fund the games bankroll for shares and redeem them
  later. Share holders can lose part or all of what they put in when players win;
  nothing is guaranteed, and the half of the edge the bankroll keeps only tilts the
  average. Three reviews in a row broke or bent the pricing design. What stands now: a
  request waits for the bets open when it was made, and bets open when it is carried
  out are priced against whoever carries it out, up to a spread the requester names
  and the contract enforces. Whatever spread a requester tolerates another holder can
  make them pay by opening bets, so tolerate little. On a busy table a fair-value exit
  can take hours or never come. While randomness is down, bets are free (they are
  refunded in full), so someone can keep funds set aside until the six-hour refund and
  the ten-minute pause after it. The account that funds the bankroll owns the shares,
  and shares cannot be transferred: do not fund it from a deployment key. Offering a
  share in a gambling bankroll may be a regulated activity of its own, separate from
  operating the games. The latest hardening has tests but no independent review.
- **One randomness subscription for all.** The full profile puts all five consumers on
  one Chainlink subscription. Many minimum-size bets can drain it and stall every draw
  until it is refilled. Use separate subscriptions and a `minBet` that covers the cost
  of a request.
- **No slippage guard on bets.** The owner can change the games edge (up to 10%)
  between a player signing a bet and it being mined.
- **Ticket raffle dilution.** A raffle's creator can buy most of the unsold tickets
  just before the end. Their own ticket money comes back to them less the fee, so this
  cheaply cuts other buyers' odds. Judge odds against the maximum number of tickets,
  not the number sold so far.
- **IP licences are records, not rights.** `IPLicenseManager` records payments. Whether
  the Vault can sublicense a collection's artwork depends on that collection's terms.
- **Owner changes that reach open positions.** A licence tier's duration can be changed
  between a buyer signing and the purchase being mined; only the price is checked. Fees
  and minimum pots are fixed per market, raffle and round when they are created.
- **Stranded ETH.** Rounding dust in the PredictionMarket is never swept. Games, ticket
  raffle and lottery payouts go only to the account that earned them, so a contract
  that cannot receive ETH cannot collect.

## Reporting a vulnerability

Please do not open a public issue for a vulnerability. Use GitHub's private
vulnerability reporting on this repository ("Security" tab, "Report a
vulnerability").
