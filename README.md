# FloorGuard

[![test](https://github.com/Goldcote/FloorGuard/actions/workflows/test.yml/badge.svg)](https://github.com/Goldcote/FloorGuard/actions/workflows/test.yml)

**Royalties that buy the floor.** A Floor Pledge is an address that splits whatever it receives. The share a
project has pledged buys the cheapest NFTs of its own collection and locks them away; the rest is sent to the
project. Make it the collection's royalty address, and every sale that pays a royalty, on any marketplace, buys
a little of the floor.

> **Unaudited prototype. Do not use it with real money.** It has been through many reviews by AI agents and no
> professional audit, and no public network runs it yet. [SECURITY.md](SECURITY.md) says what can go wrong.

**[Try the demo](https://goldcote.github.io/FloorGuard/)** (in your browser, with play money and no wallet) ·
**[Read the design paper](docs/FLOORGUARD-V1.md)** (or as [PDF and Word](https://github.com/Goldcote/FloorGuard/releases/latest)) ·
**[Put your collection forward](https://github.com/Goldcote/FloorGuard/issues/new?template=pledge.yml)**

[![The front page of the web app: look up a collection and see what its royalties of the last 90 days would have bought](docs/img/app-landing.webp)](https://goldcote.github.io/FloorGuard/)

## For a project: two transactions and one setting

1. **Open your floor bid.** A standing offer for any NFT of your collection. It starts at almost nothing and climbs
   until a holder sells into it, up to a cap you set.
2. **Create your pledge** and choose the share. You can raise it any day. Lowering it takes 30 days' public notice,
   and you can lock it for longer.
3. **Make the pledge your royalty address.** On OpenSea that is one field, under Creator Earnings. For a new
   collection it can also be the payout address of the mint.

Whoever owns the NFT contract does this alone. Nobody has to approve it, nobody holds the money in between, and
FloorGuard takes nothing from it. There is nothing for holders to buy or to move to.

What it costs, which contracts it works with, what can be taken back and what to check first:
**[the guide for collections](docs/FOR-COLLECTIONS.md)**.

## How it works

```mermaid
flowchart LR
    S([Sales on any marketplace]) -->|royalties| P[Floor Pledge]
    P -->|the pledged share| B[Budget<br/>one per collection]
    P -->|the rest| T([The project])
    B --> C[Climbing bid]
    H([Any holder]) -->|sells an NFT| C
    C --> V[Vault<br/>locked for 90 days at least]
    V -->|auction proceeds| B
```

- **The bid finds the floor by itself.** It doubles every six hours up to its base, then climbs slowly. When someone
  sells into it, it drops a step and climbs again. So it finds the lowest price a holder will take, without a price
  feed anybody could push.
- **Only time raises it.** New money, new terms or the owner cannot make it jump. That one rule is what is left after
  a series of reviews that did nothing but attack it.
- **What it buys stays locked.** From 90 days on, a daily random draw decides which NFTs may leave, only if the
  month's median floor is at or above what was paid, and never more than 5% of a collection's holdings in a week.
  They leave by a public auction, and what it brings goes back into the same budget.
- **Nobody can take the money.** A budget can be spent on its own collection's NFTs and on nothing else, whoever owns
  the contracts. Other changes, such as the source of a price, wait at least two days in public.

It buys as much as the royalties pay for, and no more. It does not set a price and cannot stop one from falling. If
half of a 5% royalty is pledged, about one NFT is bought for every forty that are sold.

## Is there anything left to pledge?

Yes, where a collection's contract asks for royalties. In the 90 days to 22 December 2026 the creators of 4,068
collections were paid 460 ETH on Seaport, the exchange behind OpenSea. Some of them, and what all of it was worth in
their own NFTs at each week's floor:

| Collection | Paid to its creators | In floor NFTs | Works with a floor bid |
|---|---|---|---|
| Quirkies | 21.86 ETH | 25 of 5,000 | After one step by the project |
| Normies | 17.59 ETH | 87 of 6,829 | Yes |
| Good Vibes Club | 12.60 ETH | 77 of 6,969 | Yes |
| Blokyz | 12.50 ETH | 238 of 9,996 | After one step by the project |

Who is paid is nearly all or nothing. Of the 121 collections we list, 78 were paid on more than 80% of their sales and
36 on 20% or fewer. Not one of those 36 has a contract that keeps unapproved marketplaces out; 59 of the 78 do
([the royalty report](https://goldcote.github.io/FloorGuard/#/royalties)).

Some projects already spend their royalties on their floor, by hand: in those 90 days 28 of the 121 bought back NFTs of
their own collection, for 56 ETH. A pledge turns that into a rule that holders can check and rely on.

These are past sales, not a forecast, and none of these collections is connected with FloorGuard. How it was counted,
and how each contract was tried on a copy of Ethereum: [research/royalties](research/royalties/README.md).

## Where it stands

| | |
|---|---|
| Core contracts | Finished: pledges, budgets, floor bids, the vault. More than 400 tests, among them long random runs across every contract at once |
| Audit | **None yet.** The scope is ready: 1,325 lines, [docs/AUDIT.md](docs/AUDIT.md). Reviews by AI agents and what they found are recorded there too |
| Public networks | None yet. One command puts it on a test network, [docs/TESTNET.md](docs/TESTNET.md). The launch on Ethereum has been rehearsed from start to finish on a copy of it, [docs/LAUNCH.md](docs/LAUNCH.md) |
| Web app | Runs as a demo, and against a local chain. Not tried yet with a real browser wallet. [app/README.md](app/README.md) |
| Keeper | A bot for the daily steps anyone may take. [keeper/README.md](keeper/README.md) |
| Token | None today, and nothing here needs one |

## The full version

A first launch would hold the core only. The repository has more, built and tested, for test networks and the demo.
Each part is a source of fees for the budgets, and each needs its own audit. Games, lotteries and paid raffles are
regulated or prohibited in many places.

- **A marketplace without listings.** Buyers make offers, holders accept. There is nothing to undercut, and part of the
  2% fee goes to the collection's budget.
- **Prediction markets** on a collection's floor.
- **Dice, coinflip and slots** against a bankroll that anyone can fund, and a **lottery** per collection. How their
  results can be checked: [docs/FAIRNESS.md](docs/FAIRNESS.md).
- **Raffles**: of an NFT for paid tickets, and of NFTs from the vault among those who paid fees, weighted by points.
- **Artwork licences** for NFTs in the vault.

## Run it yourself

You need [Foundry](https://getfoundry.sh) and Node 22.

```bash
git clone --recurse-submodules https://github.com/Goldcote/FloorGuard.git
```

```bash
forge test
```

The app's demo needs no chain at all:

```bash
npm install --prefix app
```

```bash
npm run dev --prefix app
```

To run the real contracts, start `anvil` in one terminal. In another, deploy everything with a demo collection. The
key below is anvil's public test account, which has money on your own machine only.

```bash
forge script script/Deploy.s.sol --rpc-url local --broadcast --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
```

```bash
forge script script/SeedLocal.s.sol --rpc-url local --broadcast --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
```

```bash
npm run sync --prefix app -- --local
```

Start the app again and switch it to Live.

## What is where

```
src/            the contracts; oracles/, randomness/, periphery/ and testnet/ inside
test/           unit, fuzz, invariant and end-to-end tests; test/fork/ runs on copies of Ethereum
script/         deployment, its checks, the hand-over and the two rehearsals
app/            the web app and its demo
keeper/         the bot for the daily steps
research/       what royalties are really paid, and which collections work
docs/           the guide for collections, the paper, architecture, reviews, test network and launch
paper/          the text of the paper, and what builds it as Markdown, PDF and Word
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains every contract. The idea started as a
[2024 article](https://x.com/captainPURU/status/1825613065502462081) and the
[v0.1 concept](docs/WHITEPAPER-v0.1.md), both kept as history.

## Taking part

The most useful things right now: **a collection that wants to go first**, someone who tries to **break the core**,
and people who **use the app and say what confuses them**. [CONTRIBUTING.md](CONTRIBUTING.md) says where to start, and
the [open problems](docs/FLOORGUARD-V1.md#13-open-problems) are listed as issues. Report a vulnerability privately, as
described in [SECURITY.md](SECURITY.md).

## Supporting development

FloorGuard is built in the open. There is no token today, no team allocation and no protocol fee for its developers. If
you want to support the work, donations are welcome at:

**`goldcote.eth`**

Check what the name resolves to yourself before sending anything. Donations go to the developers, not to a collection's
budget, and buy nothing: no points, no rights and no say over the protocol.

## Licence

[MIT](LICENSE)
