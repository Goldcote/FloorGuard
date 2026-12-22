# Launching on Ethereum

What has to be decided, done and paid for before FloorGuard holds real money, in the order it has to happen. The
scripts enforce part of it: on a network where ETH is worth something they refuse to run without a multisig and a
public delay, and they deploy the core only (budgets, floor bids, the vault, pledges).

> Nothing is deployed on Ethereum. The whole procedure has been rehearsed on a copy of it, with the real Safe,
> Chainlink, wrapped ETH and Morpho contracts: `script/rehearse-mainnet.sh`. Nobody has audited the code.

**There are no upgrades.** A mistake is corrected by deploying again, and money that is already in a budget stays in
the old one, where only that collection's sellers can get it. That is what makes the promise worth something, and it
is why the first months should be small.

## The stages

| Stage | Done when |
|---|---|
| 1. Test network | It has run in public for a few weeks, strangers have used it, and what they found is fixed. [TESTNET.md](TESTNET.md) |
| 2. Audit | An independent firm has been through the core and the scripts that hand it over, what it found is fixed, and it has looked at the fixes. [AUDIT.md](AUDIT.md) has the scope: 1,325 lines. Our own last review is [not closed](AUDIT.md#review-16-not-closed), and has to be by then. |
| 3. First collections | Two or three projects have said which share of their royalties they will pledge, and their contracts have been tried on a copy of Ethereum. |
| 4. Launch | Everything on this page. |
| 5. Open to everybody | The first collections have gone through a few climbs, sales and splits, and nothing surprised anybody. |

## Decisions that cannot be taken back

| Decision | Choices | What follows |
|---|---|---|
| Can the vault ever have a raffle? `VAULT_RAFFLE` | `never` | NFTs leave the vault only through public auctions, whoever the owner is. Raffles and the players' share can never be added to this deployment. |
| | `later` | The owner can name a raffle, once. Until then, holders have to trust that it will be a fair one. |
| Who owns it? `OWNER` | A multisig, such as a Safe with two signatures out of three, on devices in different hands | It can hand the ownership on later. It can never reach budgets. |
| How long do owner actions wait? `TIMELOCK_DELAY` | 172800 seconds (two days) or more | Everybody sees a change this long before it happens. The delay can be changed later, by waiting it out. |

`never` is the stronger promise and the simpler audit. A version with games and raffles can still be deployed later,
next to this one, on the strength of its own audit.

Two more choices can be changed later: the **guardian** (`GUARDIAN`), who can lower or pause a bid at once and do
nothing else, and the **steward** of a collection whose contract has no owner.

## What it costs

| | |
|---|---|
| Deploying | 19 transactions, 12.2 million gas: 0.0012 ETH at 0.1 gwei, 0.12 ETH at 10 gwei. The hand-over and the multisig's own transactions come on top. |
| Randomness | One draw a day at most, paid from a Chainlink subscription in ETH. The subscription has to **hold 0.2 ETH** on Ethereum before Chainlink answers at all, whatever a draw costs. It is not spent, and its owner can take it out again. |
| Daily upkeep | A floor sample per collection and a draw, each a small transaction. Anyone can send them; the [keeper](../keeper/README.md) does it by itself. |
| The site | Static files on a domain of its own. |
| The audit | By far the largest part. Ask several firms for a quote on the scope in [AUDIT.md](AUDIT.md). In April 2026 the Ethereum Foundation [announced](https://www.theblock.co/post/397427/ethereum-foundation-launches-1-million-crypto-security-subsidy-providing-access-to-over-20-audit-firms) a programme that pays up to 30% of an audit for Ethereum projects. Check that it is still open. |

## The day

Everything happens from a clean checkout of the audited commit, tagged, with nothing changed since.

1. **Rehearse** once more at exactly this commit:

   ```bash
   MAINNET_RPC_URL=<url> script/rehearse-mainnet.sh
   ```

2. **Create the multisig** at [app.safe.global](https://app.safe.global) and send one small transaction through it, to
   be sure that the signers can sign.

3. **Create the Chainlink subscription** at [vrf.chain.link](https://vrf.chain.link), on Ethereum, from an account that
   will still be there in a year. Put in 0.25 **ETH**, not LINK. Whoever owns the subscription can stop the draws, by
   taking the money out or the consumer off, and that is all: it has no influence on what is drawn.

4. **Fill in `.env`** (copy `.env.example`): `OWNER`, `GUARDIAN`, `TIMELOCK_DELAY`, `VAULT_RAFFLE`, `VRF_SUB_ID` and
   `VRF_KEY_HASH`. The key hash of the 200 gwei lane is
   `0x8077df514608a09f83e4e8d300645594e5d7234665448ba83f51a50f842bd3d9`; compare it with
   [Chainlink's list](https://docs.chain.link/vrf/v2-5/supported-networks). The script refuses one that Chainlink does
   not know.

5. **Deploy.** Without `--broadcast` it is a dry run that sends nothing. Do that first and read what it prints.

   ```bash
   forge script script/Deploy.s.sol --rpc-url <url> --account <keystore name>
   ```

   ```bash
   forge script script/Deploy.s.sol --rpc-url <url> --account <keystore name> --broadcast --slow
   ```

   The addresses end up in `deployments/1.json`. If it stops halfway, delete that file and start again; what is
   already there holds nothing and can stay. Every signer gets that file. The repository each of them clones
   themselves, at the audited commit, and the network endpoint is one of their own choice.

6. **Add the consumer.** The owner of the Chainlink subscription adds the `vaultRandomness` address from that file.

7. **Accept.** Each signer runs the check on a machine of their own. It proves that every contract was built by this
   repository's code, refuses if the deployer did anything else with it, and prints who controls what: the multisig
   with its signers, the guardian, who pays for the randomness. Whether those are the right people is for the
   signers to know.

   ```bash
   STEP=schedule forge script script/AcceptOwnership.s.sol --rpc-url <url>
   ```

   It writes `deployments/safe/1-ownership-schedule.json`, which the Transaction Builder of the Safe app opens. The
   signers compare what they see there with what the script printed, sign it, and wait two days. Then the same again
   with `STEP=execute`.

8. **Check once more, after the acceptance.** Until this moment the key that deployed could still change things.

   ```bash
   forge script script/CheckDeployment.s.sol --rpc-url <url>
   ```

   Read every line. No `NOT READY FOR MONEY`, no `NO DRAW YET`, and nothing done by the deployer or the owner that
   you cannot explain. **No money goes in before this.**

9. **Publish.** Commit `deployments/1.json` and tag the commit. Publish the source code on a block explorer
   (`forge verify-contract`; this could not be rehearsed, because a copy of the network has no explorer). Then the app:

   ```bash
   npm run sync --prefix app
   npm run site --prefix app -- https://<its address>/
   ```

   Host `app/dist` on a domain of its own and look at the headers the live site really sends
   ([app/README.md](../app/README.md#deploying)).

10. **Start the keeper**, or agree on who presses the buttons in the app every day.

## The first collections

What a collection's team does and has to know is in [FOR-COLLECTIONS.md](FOR-COLLECTIONS.md). For each of them, before
it pledges:

1. **Try its real contract** on a copy of Ethereum. The answer is one of four, explained in
   [research/royalties](../research/royalties/README.md#does-a-floor-bid-work-with-the-collection):

   ```bash
   MAINNET_RPC_URL=<url> COLLECTION=<address> forge test --match-path test/fork/Collection.t.sol -vv
   ```

2. **Can anybody still mint, and can anybody stop transfers?** If so, that party can drain the budget
   ([SECURITY.md](../SECURITY.md#before-you-put-money-behind-a-collection)). Say so in public or leave it out.

3. **Would the pledge buy about three tokens a month or more?** With fewer, the vault never learns a floor and
   nothing leaves it unless the owner says so ([SECURITY.md](../SECURITY.md#the-vault)). The
   [royalty data](../research/royalties/README.md) answers it for collections that were traded this autumn.

4. **The project opens its bid** with its own wallet, on the app's pledge page: a base near its floor or a little below,
   a cap about half as high again, 10% a day and 15% after a sale to begin with, and a lowest auction price.

5. **It creates its pledge** and makes the pledge's address its payout address, on OpenSea and in its contract. If its
   tokens only move through listed contracts, it first adds the engine and the vault to its list.

6. **Watch the first climb.** A base of 1 ETH is reached after about 79 hours. Then the first sale, the first split.

Start with a sum that everybody involved could lose, and say so.

## When something goes wrong

| What | Who can do it | How fast |
|---|---|---|
| Lower or stop one collection's bid (`lowerBid`, `pauseBid`) | The guardian, or the collection's owner | At once |
| Stop royalties from arriving | The project, by changing its payout address | At once |
| Change a price source, the randomness or a bid's terms | The owner | After the public wait |
| Get money out of a budget, or an NFT out of the vault | Nobody | Never. Budgets are spent on sales into the bid, NFTs leave by auction |

Decide before the launch who watches, who holds the guardian key, and where you will tell people. If a bug is found in
the engine, the guardian pauses the bids one by one; the money then waits, and a new deployment does not get it.

## After the launch

- Run `CheckDeployment` every now and then. It names everything the owner has done since the launch, and what the
  owner has announced and not done yet. An `updateDelay` there is a reason to ask questions.
- Keep the Chainlink subscription above what it has to hold, or the draws stop.
