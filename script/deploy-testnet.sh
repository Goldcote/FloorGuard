#!/usr/bin/env bash
# Puts FloorGuard on a public test network, ready to try, in one go:
#   1. opens a Chainlink VRF subscription and puts in the test ETH it has to hold
#   2. deploys, with script/Deploy.s.sol
#   3. lets every contract that draws use the subscription
#   4. opens a free test collection with a funded bid and a pledge, with script/SeedTestnet.s.sol
#   5. checks the result, with script/CheckDeployment.s.sol
#
# First on a copy of the network that lives on this computer. Nothing is sent and no key is needed:
#
#   script/deploy-testnet.sh rehearse https://sepolia.base.org
#
# Then for real, with an account from Foundry's encrypted keystore (`cast wallet import <name> --interactive`)
# that holds a little test ETH. Everything after the URL is handed to forge and cast:
#
#   script/deploy-testnet.sh https://sepolia.base.org --account <name>
#
# Environment: PROFILE (default full), OWNER, GUARDIAN, TIMELOCK_DELAY, see script/Deploy.s.sol, and
# VRF_SUB_ID to use a subscription this account already owns. The test collection is set up by the deployer,
# so with an OWNER the protocol belongs to the deployer until that one accepts.
# With KEEP=1 a rehearsal leaves its copy running, so that the app can be tried against it.
#
# Needs foundry and jq.
set -euo pipefail
cd "$(dirname "$0")/.."

REHEARSE=
if [ "${1:-}" = rehearse ]; then REHEARSE=1; shift; fi
URL=${1:?give the RPC endpoint of the test network}; shift
CHAIN=$(cast chain-id --rpc-url "$URL")
# coordinator and key hash: docs.chain.link/vrf/v2-5/supported-networks
case $CHAIN in
    84532) COORDINATOR=0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE
        export VRF_KEY_HASH=0x9e1344a1247c8a1785d0a4681a27152bffdb43666ae5bf7d14d24a5efd44bf71 ;;
    11155111) COORDINATOR=0x9DdfaCa8183c41ad55329BdeeD9F6A8d53168B1B
        export VRF_KEY_HASH=0x787d74caea10b2b357790d5b5247c2f63d1d91572a9846f780606e4d953677ae ;;
    *) echo "chain $CHAIN is not one of the test networks this knows: Base Sepolia, Sepolia" >&2; exit 1 ;;
esac
FILE=deployments/$CHAIN.json
if [ -e "$FILE" ]; then
    echo "$FILE exists: a deployment is recorded there, and this would overwrite it." >&2
    exit 1
fi
LOG=$(mktemp -d)
say() { printf '\n%s\n' "$*"; }

if [ "$REHEARSE" ]; then
    PORT=${PORT:-8546}
    export FOUNDRY_BROADCAST="$LOG/broadcast" # so that nobody takes this record for a real deployment's
    anvil --fork-url "$URL" --chain-id "$CHAIN" --port "$PORT" --silent &
    ANVIL=$!
    cleanup() {
        if [ "${KEEP:-}" ] && [ "${DONE:-}" ]; then
            say "The copy is still running: $RPC, process $ANVIL. Afterwards stop it and delete $FILE."
            return
        fi
        kill "$ANVIL" 2>/dev/null || true
        rm -f "$FILE"
    }
    trap cleanup EXIT
    RPC=http://127.0.0.1:$PORT
    for _ in $(seq 60); do cast block-number --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done
    # anvil's own published test key; it holds nothing anywhere else
    set -- --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
else
    RPC=$URL
fi
SIGNER=("$@")
ME=$(cast wallet address "${SIGNER[@]}")

call() { cast call --rpc-url "$RPC" "$@"; }
# Cast calls a transaction sent even when it failed on the chain, so look at the receipt.
send() {
    local receipt
    receipt=$(cast send --rpc-url "$RPC" --gas-estimate-multiplier 150 --json "${SIGNER[@]}" "$@") || { echo "not sent: $*" >&2; exit 1; }
    [ "$(jq -r .status <<<"$receipt")" = 0x1 ] || { echo "failed on the chain: $* $receipt" >&2; exit 1; }
    printf '%s' "$receipt"
}
script() { forge script "$@" --rpc-url "$RPC" >"$LOG/out" 2>&1 || { cat "$LOG/out" >&2; exit 1; }; }
gwei() { awk -v g="$1" 'BEGIN { printf "%.4f ETH", g / 1e9 }'; }

# What Chainlink wants the subscription to hold before it answers: 200,000 gas for the proof and the 600,000
# our contracts ask for, at the highest gas price of the lane, plus its premium. In gwei, and a tenth more.
LANE=$(call $COORDINATOR "s_provingKeys(bytes32)(bool,uint64)" "$VRF_KEY_HASH" | sed -n 2p | awk '{print $1}')
PREMIUM=$(call $COORDINATOR "s_config()(uint16,uint32,bool,uint32,uint32,uint32,uint32,uint8,uint8)" | sed -n 8p)
HOLD=$((LANE / 1000000000 * 800000 * (100 + PREMIUM) / 100 * 11 / 10))
SEED=40000000 # what script/SeedTestnet.s.sol spends at most, in gwei
GAS=$(($(cast gas-price --rpc-url "$URL") * 50000000 / 1000000000 * 2 + 100000)) # twice today's price
NEEDED=$((SEED + GAS))
if [ -z "${VRF_SUB_ID:-}" ]; then NEEDED=$((NEEDED + HOLD)); fi
HAVE=$(($(cast balance --rpc-url "$RPC" "$ME" | sed 's/.\{9\}$//')))
say "Deployer $ME on chain $CHAIN"
echo "   has $(gwei $HAVE), needs about $(gwei $NEEDED)"
if [ "$HAVE" -lt "$NEEDED" ]; then
    echo "   Send it $(gwei $((NEEDED - HAVE))) more test ETH and start again. Nothing has been sent." >&2
    exit 1
fi

say "1. Chainlink VRF subscription"
if [ -z "${VRF_SUB_ID:-}" ]; then
    VRF_SUB_ID=$(send $COORDINATOR "createSubscription()" | jq -r '.logs[0].topics[1]' | xargs cast to-dec)
    echo "   opened $VRF_SUB_ID"
    send $COORDINATOR "fundSubscriptionWithNative(uint256)" "$VRF_SUB_ID" --value "${HOLD}gwei" >/dev/null
    echo "   put in $(gwei $HOLD). Anyone can add more, and only its owner can take it out."
fi
export VRF_SUB_ID

say "2. The contracts"
script script/Deploy.s.sol --broadcast --slow "${SIGNER[@]}"
echo "   written to $FILE"

say "3. Consumers of the subscription"
for NAME in vaultRandomness randomness gamesRandomness ticketRaffleRandomness lotteryRandomness; do
    ADAPTER=$(jq -r ".$NAME" "$FILE")
    [ "$ADAPTER" = 0x0000000000000000000000000000000000000000 ] && continue
    send $COORDINATOR "addConsumer(uint256,address)" "$VRF_SUB_ID" "$ADAPTER" >/dev/null
    echo "   $NAME $ADAPTER"
done

say "4. A test collection"
script script/SeedTestnet.s.sol --broadcast --slow "${SIGNER[@]}"
grep "Test collection\|Its pledge" "$LOG/out" | sort -u

say "5. The check"
script script/CheckDeployment.s.sol
sed -n '/== Logs ==/,$p' "$LOG/out" | sed '1d;/^$/d;s/^/ /'
if grep -q "NO DRAW YET" "$LOG/out"; then echo "no draws yet" >&2; exit 1; fi

SPENT=$((HAVE - $(cast balance --rpc-url "$RPC" "$ME" | sed 's/.\{9\}$//')))
DONE=1
if [ "$REHEARSE" ]; then
    say "The rehearsal went through and spent $(gwei $SPENT). Nothing left this computer."
else
    say "Done, for $(gwei $SPENT). Commit $FILE, then run \`npm run sync\` in app/."
fi
