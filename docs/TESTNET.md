# On a test network

One command puts the whole protocol on Base Sepolia, a public network where ETH is worth nothing, with a
free test collection, a funded floor bid, a pledge and one of everything else that is optional. Ethereum
Sepolia works too, but Chainlink wants about 0.5 test ETH held there where Base Sepolia needs 0.04.

> No test network deployment exists yet. This has been rehearsed from start to finish on a copy of Base
> Sepolia, with the network's own Chainlink, WETH and Morpho contracts, and the app was used against that copy.

The way to Ethereum itself is [LAUNCH.md](LAUNCH.md).

## Before

- [Foundry](https://getfoundry.sh) and `jq`.
- An account in Foundry's encrypted keystore, used for nothing else. Never put a private key in `.env` or on
  the command line.

  ```bash
  cast wallet import floorguard-testnet --interactive
  ```

- About 0.09 test ETH in it: 0.042 stays in the Chainlink subscription, just under 0.04 goes into the test
  collection and the games, the rest is for gas. Base keeps a
  [list of faucets](https://docs.base.org/base-chain/network-information/network-faucets). The script works out
  the exact amount and sends nothing if the account has less.

## Rehearse

```bash
script/deploy-testnet.sh rehearse https://sepolia.base.org
```

This does everything on a copy of the network on your own computer. It needs no key and no test ETH. With
`KEEP=1` in front the copy keeps running afterwards, so that you can try the app against it.

## Deploy

```bash
script/deploy-testnet.sh https://sepolia.base.org --account floorguard-testnet
```

It opens and funds a Chainlink VRF subscription, deploys, lets every contract that draws use the subscription,
sets up the test collection and checks the result against this repository's code. The addresses end up in
`deployments/84532.json`. Commit that file.

Settings, all optional: `PROFILE=core` for exactly what a launch on Ethereum would contain, `OWNER`, `GUARDIAN`
and `TIMELOCK_DELAY` as described in [script/Deploy.s.sol](../script/Deploy.s.sol), and `VRF_SUB_ID` for a
subscription the account already owns. Without `OWNER` the deploying key owns everything, which is fine for test
money and nowhere else.

## The app

```bash
npm run sync --prefix app
npm run site --prefix app -- https://<where it will be>/
```

The first line gives the app the new addresses. The second builds it for its address, with the security headers it
has to be served with ([app/README.md](../app/README.md#deploying)). From then on the app opens on Base Sepolia by
itself and its front page says that the contracts run there.

## What is there

| | |
|---|---|
| Test collection | Anyone can mint ten free tiles, from the floor bid page. |
| Floor bid | 0.01 test ETH to spend. It opens at 0.0001, reaches its base of 0.0009 after about 19 hours, then climbs by half of that a day up to 0.0015. Every sale lowers it by 15%. |
| Pledge | The collection's royalties go to a pledge that passes all of them to the floor. |
| Marketplace | Two open offers: any three tiles at 0.001 each, and 0.002 for number 7. |
| Games | A house bankroll of 0.02. That allows dice bets of up to about 0.0002. |
| Ticket raffle | Tile number 10, at 0.00005 a ticket, for three days. |
| Lottery | A week at a time, 0.00001 a ticket. |
| Licences | Three tiers for tiles that are in the vault. |
| Prediction markets | Closed. They need somebody who reports prices (`PushFloorOracle.setReporter`). |

Nobody pays royalties on a test network. To see a pledge work, send it some test ETH and press "Split it now".

The vault wants something done every day: a floor sample, a draw, an answer. Anyone can press those buttons in the
app, or let the [keeper](../keeper/README.md) do it.

## Check it

Anyone can compare a deployment with this repository. At the commit that was deployed:

```bash
forge script script/CheckDeployment.s.sol --rpc-url https://sepolia.base.org
```

It compares the code at every address with what this repository builds, looks for permissions that should not be
there, and prints who holds which key and whether Chainlink will answer. If the endpoint refuses to return events
over many blocks, set `LOG_RANGE` to what it allows.

## What to try, and what to look for

1. Mint three tiles and sell one into the bid. Does the page say what you will get, and is that what you got?
2. Come back a day later. Has the bid climbed as the page said it would?
3. Create a pledge, send it test ETH, split it.
4. Place a bet and wait for Chainlink. Then press Verify. Does the arithmetic convince you?
5. Try to cheat: get more out of the bid than the page says, make it jump, take somebody else's turn. If anything
   works that should not, [SECURITY.md](../SECURITY.md) says how to report it.

What the rehearsal could not show, and a public test network can: real wallet extensions, Chainlink's real answers and
how long they take, verified source code on a block explorer, and what happens when people who have never seen
this use it. Reports of any kind are welcome as [issues](https://github.com/Goldcote/FloorGuard/issues).
