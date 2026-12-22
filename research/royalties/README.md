# What royalties would buy

The numbers behind the floor check in the web app: what the creators of NFT collections were really paid
on sales over 90 days, and how many of the collection's cheapest NFTs that money was worth.

| | |
|---|---|
| Sales counted | 853,325, of 8,807 collections |
| Traded | 39,718 ETH |
| Paid to creators | 460.5 ETH, 1.16% of it |
| Collections whose creators got anything | 4,068 |
| 1 ETH or more | 68 |
| 10 ETH or more | 12 |
| Listed projects that bought back NFTs of their own | 28 of 121: 1,307 NFTs for 55.9 ETH |
| Period | 22 September to 22 December 2026, Ethereum blocks 26,034,374 to 26,682,374 |

Five things it shows:

- **Most old blue chips no longer earn from trading.** Sales that paid the creator: Pudgy Penguins 4%,
  Bored Ape Yacht Club 7%, Azuki 3%, Milady Maker 4%.
- **It is nearly all or nothing.** Of the 121 collections listed here, 78 were paid on more than 80% of
  their sales: 230 ETH on 4,270 ETH traded. The 36 that were paid on 20% of their sales or fewer got
  28 ETH on 15,366 ETH. Seven are in between.
- **The paid ones mostly have a contract that says no.** 59 of the 78 turned a contract away that their
  project had not let in, so they only trade where royalties are honoured. Of the 36 not one did. That is a
  pattern, not a proof of the cause: 19 are paid without it.
- **For a mid-sized collection the sums matter.** All of Good Vibes Club's 12.60 ETH was worth 77 of its
  6,969 NFTs at each week's floor, Quirkies' 21.86 ETH 25 of 5,000, Normies' 17.59 ETH about 87 of 6,829.
- **Some projects already buy their own floor, by hand.** In 28 of the 121 a wallet of the project bought more of
  the collection on the market than it sold. One of them spent practically all of its royalties that way.

It describes sales that happened. It is not a forecast and not advice, and no collection named here is
connected with FloorGuard.

## Files

| File | What it is |
|---|---|
| `royalties.py` | Reads the sales from Ethereum, counts, writes the tables. Python's standard library only. |
| `collections.csv` | The 121 collections shown in the app, with royalties and floors week by week. |
| `compatibility.csv` | How each collection's own contract behaves with a floor bid, tried on a copy of Ethereum. |

`collections.csv` is what [`app/src/generated/royalties.json`](../../app/src/generated/royalties.json)
holds in another form; one run writes both.

## What is counted

- **Sales** are the `OrderFulfilled` events of Seaport 1.6 and 1.5, the contracts OpenSea and several
  other marketplaces settle on: one ERC-721 token against ETH or wrapped ETH. When an offer is accepted
  Seaport reports two orders for one sale; it is counted once. A token sold by an address to itself is
  not counted.
- **A royalty** is what a sale paid to an address that is neither the buyer, nor the seller, nor a
  marketplace. An address counts as a marketplace's or an aggregator's if it is paid in five
  collections or more, no collection names it as its royalty recipient (ERC-2981), and no collection
  pays it on nearly every sale. The program prints the addresses it left out for that reason.
- **The floor of a week** is the 10th percentile of that week's prices, after leaving out sales below a
  quarter of the week's median (mostly transfers between friends or one's own wallets). A week with
  fewer than three sales takes the floor of the week before.
- **Floor NFTs** are each week's royalties divided by that week's floor, summed over the weeks.
- **Bought back** is what a project's own wallets bought of its collection: the address that got the most of the
  royalties, and the contract's owner. If they sold as many as they bought, or more, it counts as none. An NFT
  they bought twice is one NFT, and both prices count. The program prints the list. All 1,324 of these purchases
  were looked up one by one: in each of them the NFT ended in that wallet.

**Listed** are collections whose creators got at least 0.25 ETH, and those traded for 50 ETH or more that
paid them on at least one sale in a hundred. So the list is not the most traded collections: where sales pay
nothing at all, the project most likely asks for no royalty, and nothing is missing. (In these 90 days the
largest of that kind were Credits, Argonauts and identity.md.) The 121 make up 51% of everything that was
traded and 61% of everything that creators were paid.

Left out: collections with fewer than 30 sales or a floor under 0.005 ETH, contracts shared by several
artists (all of Art Blocks and the like, where one floor says nothing), and collections whose tokens changed
hands more than three times each in the period, which are traded for something other than the NFTs. Where a
contract does not say how many tokens exist, those that were sold stand in for them.

## How far to trust it

- **It ignores its own effect.** Buying that many tokens would have moved the floor, so a pledge would
  have bought fewer than the count says.
- **Only Seaport is read.** Blur's own exchange, CryptoPunks' market, sales on other chains and private
  deals are missing. For a collection that trades there too, the real sums are larger.
- **Some of the volume is not trade.** Rewards make people sell to themselves through a second wallet,
  and nothing on the chain says which sales those are. Royalties paid on such sales were really paid,
  but they stop when the rewards do.
- **An optional royalty can be misread.** An artist who is also a regular buyer or seller, or a
  marketplace that only works with four collections, ends up on the wrong side of the rules above.
- **Why a wallet bought is not on the chain.** It may have been for the floor, for a giveaway or for a
  collector who also owns the contract. A team that buys from another wallet is missed. Two collections that change
  hands very often make up 590 of the 1,307 NFTs bought back, and 7.5 of the 55.9 ETH.
- **Royalties are not income to a project alone.** Many recipients are splits between several people.
- **Somebody else counted too.** [CoinPaprika](https://coinpaprika.com/education/nft-royalties/) read four days
  of October 2026 and published what twelve collections paid. Eleven of them are single NFTs sold for ETH and in
  this count too; for the same days seven of the eleven come out within half a point. The two differ most where many
  sales are accepted offers, such as Blokyz (5.0% here, 2.5% there). Seaport writes two records for such a sale,
  and only one of them names the fees. The 69 accepted offers for Blokyz and Cambria Islands in those days were
  looked up: the royalty arrived in every one.

## Does a floor bid work with the collection?

FloorGuard buys a token by receiving it. Some contracts restrict who may move their tokens, so every
listed collection was taken through a whole purchase with its real contract and a real token of it, on a
copy of Ethereum at block 26,682,700: sold into the bid, locked in the vault, released, auctioned, and out
to a new owner. ([`test/fork/Collection.t.sol`](../../test/fork/Collection.t.sol))

| Result | Of 121 | Meaning |
|---|---|---|
| `sell` | 58 | An owner approves the bid and sells, as on any marketplace. |
| `send` | 34 | Contracts may not pull tokens, so the owner sends the token to the bid and is paid in the same transaction. |
| `ask` | 27 | Nothing gets in or out until the project adds FloorGuard's two addresses to the allow-list it already keeps. The test does that and shows it is enough. |
| `locked` | 2 | No holder can move a token at the moment: the project has stopped all transfers. |
| `no` | 0 | Tokens move, but not to FloorGuard, not even after the project's step. |

(`compatibility.csv` holds 126: five that were tried are not listed for one of the reasons above.)

Try any other collection:

```bash
MAINNET_RPC_URL=<url> COLLECTION=<address> forge test --match-path test/fork/Collection.t.sol -vv
```

## Run it again

```bash
python3 royalties.py fetch  sales.jsonl.gz --days 90 --head 26682374   # about 55 MB of sales
python3 royalties.py lookup sales.jsonl.gz names.json                  # names, supplies, royalty recipients
python3 royalties.py build  sales.jsonl.gz names.json --compat compatibility.csv --out out
```

`RPC_URL` sets your own endpoint (several, separated by commas). With the same `--head` the counts come out
the same; names and supplies are read as they are on the day. Copy `out/royalties.json` over
`app/src/generated/royalties.json` to show new numbers in the app. Corrections are welcome as an issue or a
pull request: say which address was read wrongly and why.
