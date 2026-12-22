# A Floor Pledge for your collection

For the team behind an NFT collection, and for holders who want to put the idea to them: what you would do, what it
costs, what you can take back, and what to check first.

> **Not live yet.** FloorGuard is an unaudited prototype, and no public network runs it. An independent audit comes
> before any real money. What you can do today: see what your royalties would have bought with the
> [floor check](https://goldcote.github.io/FloorGuard/#/check), go through all the steps with play money in the
> [demo](https://goldcote.github.io/FloorGuard/#/pledge), and
> [tell us your collection](https://github.com/Goldcote/FloorGuard/issues/new?template=pledge.yml). That form binds you
> to nothing. With its address your real contract can be tried on a copy of Ethereum before a launch.

## What you would do

| Step | Who can | What to choose |
|---|---|---|
| 1. Open the floor bid | The account that owns the NFT contract | A base near your floor or a little below, a cap about half as high again, a climb of 10% a day, a drop of 15% after a sale. The app says how many NFTs a week that can buy: about four at one price |
| 2. Create the pledge | Anyone; do it from the same account | The share that goes to the floor, and the address that gets the rest: a wallet, a multisig, or the splitter you use today |
| 3. Make the pledge your royalty address | Whoever runs the collection on OpenSea | In [OpenSea Studio](https://support.opensea.io/en/articles/8867026), under Edit details and Creator Earnings, the recipient address. If your contract names a royalty address itself (ERC-2981), change it there too |

Steps 1 and 2 are one transaction each, on the app's pledge page. You can also set the lowest price at which the vault
may ever auction one of your NFTs.

- **Launching something new?** Name the pledge as the payout address of the mint, and the collection starts with a
  funded floor.
- **Royalties already split between several people?** Give the pledge the splitter's address as the place for the rest.
  Everybody's part then shrinks by the pledged share. Or, if your splitter can be changed, add a pledge of 100% to it as
  one more recipient, and only that part goes to the floor.
- **Paid in wrapped ETH?** Both are split. Any other token goes to you whole.

## Does your contract work with it?

A floor bid buys single NFTs (ERC-721). Some contracts restrict who may move their tokens. So each of the 121 collections
in our [royalty data](../research/royalties/README.md) was taken through a whole purchase, with its real contract and a
real token, on a copy of Ethereum:

| Of 121 | What holders do | What you do |
|---|---|---|
| 58 | Approve and sell, as on any marketplace | Nothing |
| 34 | Send the NFT to the bid, and are paid in the same transaction | Nothing |
| 27 | The same, after your step | Add two addresses to the list your contract already keeps |
| 2 | Nobody can move an NFT at the moment: the project has stopped all transfers | |

### If your contract keeps a list

Many contracts that enforce royalties ask a *transfer validator* which contracts may handle their tokens. The two that
have to be on its list are FloorGuard's `BuybackEngine` and `Vault`. With Limit Break's validator, at
`0x721C008fdff27BF06E7E123956E2Fe03B63342e3` on Ethereum, that is three calls from the account that owns the collection:

1. `createListCopy(name, sourceListId)` makes a list of your own out of the one you use now. Skip it if you have your own.
2. `addAccountsToList(id, 1, [engine, vault])` adds the two. The `1` stands for the allow-list.
3. `applyListToCollection(collection, id)` makes your collection use it.

Everything that was allowed before stays allowed. This is what the test does with each of the 27, and it was enough.

## What it buys

Royalties grow with the price, and so does the price of an NFT. So only three things count:

```
NFTs bought = royalty × pledged share × number of sales that pay it
```

With a 5% royalty and half of it pledged, that is one NFT for every forty sales. With fewer than about three purchases a
month the vault never learns a floor price, and what it holds stays there unless the protocol's owner releases it.

It buys the cheapest ones, whichever holder sells first. You cannot choose which, and you cannot choose from whom.

## If you already buy your floor by hand

You are in good company. In the 90 days we counted, 28 of the 121 projects bought back NFTs of their own collection, for
56 ETH ([how that was counted](../research/royalties/README.md#what-is-counted)). This is what changes with a pledge:

| | By hand | With a pledge |
|---|---|---|
| Who can check it | Whoever knows your wallet and follows it | Everybody: the share, each split, each NFT and its price |
| What holders can count on | That you go on doing it | The share, until your 30 days' notice or the lock runs out |
| Who gets to sell | Whoever you buy from | Whoever accepts the bid first |
| Where the NFTs go | Into your wallet, and you can sell them again | Into the vault for 90 days at least, then to a public auction that pays for more |
| The work | Somebody's, every week | A transaction now and then, which anyone may send |
| What you give up | Nothing | Choosing when to buy, which NFT, and at what price |

You can do both. A small pledge next to your own purchases is a way to try it.

## What you can change, and how fast

| | |
|---|---|
| Raise the share | At once |
| Lower the share | With the first split 30 days after you announce it on chain, for what arrives from then on |
| Promise not to lower it | Until a date you set, or for ever. The date can be moved later, never earlier |
| Change the bid's terms | At once. A higher base is climbed to; a lower one starts the bid from 0.0001 ETH again |
| Pause the bid | At once. The money waits. When you reopen it, it starts from 0.0001 ETH |
| Hand the pledge to a new team | They accept it from their own account |
| Stop | Unless you locked the share: lower it. Or name another royalty address, at any time, lock or not. Everybody can see that you did |

What nobody can do, you included: take money out of the budget again, or take an NFT out of the vault other than by
public auction, or by raffle if the deployment allows raffles.

## What it costs

- **About 1.4 million gas** for the first two steps: 0.00014 ETH when gas costs 0.1 gwei, 0.014 ETH at 10 gwei.
- **No fee to FloorGuard**, neither on the pledge nor on a sale into the bid.
- **The pledged share itself.** It is income you no longer have. Whether it counts as yours for tax, before it goes to
  the floor, is a question for your accountant.

## Before you say yes

Holders will ask these, so answer them first.

- **Can anybody still mint?** Whoever can make new tokens can sell them into the bid. Close the supply, or say in public
  why it is open.
- **Can anybody stop transfers?** Whoever can keep others from selling can wait and be the only seller at the top.
- **Does somebody hold most of the collection?** They can wait too. A lower cap and a slower climb limit what that is
  worth to them.
- **Will the team sell into the bid?** It is open to everybody, you included. Say what you intend.

[SECURITY.md](../SECURITY.md#before-you-put-money-behind-a-collection) has the numbers behind them.

## What to tell your holders

Say what it is: a public share of your royalties that buys the collection's cheapest NFTs and locks them away, by rules
that you cannot bend. Do not say that it holds up the price. It is one more buyer, as large as your royalties, and it
cannot stop a price from falling. Do not present it as a return. What you may say about it in public can depend on where
you and they live, so ask a lawyer first.

## Go first

The first two or three collections decide what a launch looks like, and what is built before it.
[Put your collection forward](https://github.com/Goldcote/FloorGuard/issues/new?template=pledge.yml): its name, its
contract, and what would have to be true for you to do it.
