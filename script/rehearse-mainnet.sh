#!/usr/bin/env bash
# A dress rehearsal of the launch, on a copy of Ethereum mainnet that lives on this computer. Nothing is sent
# to the real network and no key is needed: the copy comes with test accounts that have test money.
#
#   MAINNET_RPC_URL=<url> script/rehearse-mainnet.sh
#
# It does what a real launch does, with the real Safe, Chainlink, WETH and Morpho contracts:
#   1. creates a multisig (a Safe, two signatures out of three) that will own the protocol
#   2. creates and funds a Chainlink VRF subscription
#   3. deploys the core behind a two-day timelock, with script/Deploy.s.sol
#   4. shows that a deployer who left a permission behind, or who hands over a file that hides something, is
#      found out before anyone accepts
#   5. has the multisig sign the two steps that script/AcceptOwnership.s.sol prepares, two days apart
#   6. checks the result with script/CheckDeployment.s.sol, which every launch has to do before money goes in
#   7. opens a real collection's bid as its owner and sells a token into it after the climb
#
# Needs foundry and jq.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${MAINNET_RPC_URL:?set MAINNET_RPC_URL to an Ethereum mainnet endpoint}"
PORT=${PORT:-8546}
RPC=http://127.0.0.1:$PORT
FILE=deployments/1.json
if [ -e "$FILE" ]; then
    echo "$FILE exists: a real deployment is recorded there, and this would overwrite it." >&2
    exit 1
fi

# anvil's own published test accounts; they hold nothing anywhere else
DEPLOYER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
DEPLOYER_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
SIGNER_A=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
SIGNER_B=0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC
SIGNER_C=0x90F79bf6EB2c4f870365E785982E1f101E93b906

SAFE_FACTORY=0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67 # Safe 1.4.1, the same on every network
SAFE_SINGLETON=0x41675C099F32341bf84BFc5382aF534df5C7461a
SAFE_HANDLER=0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99
COORDINATOR=0xD7f86b4b8Cae7D942340FF628F82735b7a20893a
ZERO=0x0000000000000000000000000000000000000000

LOG=$(mktemp -d)
export FOUNDRY_BROADCAST="$LOG/broadcast" # so that nobody takes this record for a real deployment's
anvil --fork-url "$MAINNET_RPC_URL" --chain-id 1 --port "$PORT" --silent &
ANVIL=$!
cleanup() {
    kill "$ANVIL" 2>/dev/null || true
    rm -f "$FILE" deployments/safe/1-ownership-schedule.json deployments/safe/1-ownership-execute.json
    rmdir deployments/safe 2>/dev/null || true
}
trap cleanup EXIT
for _ in $(seq 60); do cast block-number --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 1; done

say() { printf '\n%s\n' "$*"; }
call() { cast call --rpc-url "$RPC" "$@"; }
# Cast calls a transaction sent even when it failed on the chain, so look at the receipt. The margin is for
# deposits: one that is mined a second after its gas was estimated can cost a little more.
sent() {
    local receipt
    receipt=$(cast send --rpc-url "$RPC" --gas-estimate-multiplier 150 --json "$@") || { echo "not sent: $*" >&2; exit 1; }
    [ "$(jq -r .status <<<"$receipt")" = 0x1 ] || { echo "failed on the chain: $* $receipt" >&2; exit 1; }
}
send() { sent --private-key "$DEPLOYER_KEY" "$@"; }
# a transaction from any account of the copied chain
as() {
    local from=$1; shift
    cast rpc --rpc-url "$RPC" anvil_impersonateAccount "$from" >/dev/null
    cast rpc --rpc-url "$RPC" anvil_setBalance "$from" 0x8ac7230489e80000 >/dev/null
    sent --unlocked --from "$from" "$@"
    cast rpc --rpc-url "$RPC" anvil_stopImpersonatingAccount "$from" >/dev/null
}
wait_days() { cast rpc --rpc-url "$RPC" evm_increaseTime $(($1 * 86400)) >/dev/null; cast rpc --rpc-url "$RPC" evm_mine >/dev/null; }
lower() { tr '[:upper:]' '[:lower:]'; }

say "1. A multisig: two signatures out of three"
SETUP=$(cast calldata "setup(address[],uint256,address,bytes,address,address,uint256,address)" \
    "[$SIGNER_A,$SIGNER_B,$SIGNER_C]" 2 $ZERO 0x $SAFE_HANDLER $ZERO 0 $ZERO)
SAFE=$(call $SAFE_FACTORY "createProxyWithNonce(address,bytes,uint256)(address)" $SAFE_SINGLETON "$SETUP" 1)
send $SAFE_FACTORY "createProxyWithNonce(address,bytes,uint256)" $SAFE_SINGLETON "$SETUP" 1
echo "   Safe $SAFE, version $(call "$SAFE" "VERSION()(string)"), threshold $(call "$SAFE" "getThreshold()(uint256)")"

# What the signers do in the Safe app: two of them approve the transaction in the file, anyone sends it.
safe_exec() {
    local to data hash
    [ "$(jq '.transactions | length' "$1")" = 1 ] || { echo "expected one transaction in $1" >&2; exit 1; }
    to=$(jq -r '.transactions[0].to' "$1"); data=$(jq -r '.transactions[0].data' "$1")
    hash=$(call "$SAFE" "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)" \
        "$to" 0 "$data" 0 0 0 0 $ZERO $ZERO "$(call "$SAFE" 'nonce()(uint256)')")
    local signatures=0x signer
    for signer in $(printf '%s\n' $SIGNER_A $SIGNER_B | lower | sort); do
        as "$signer" "$SAFE" "approveHash(bytes32)" "$hash"
        signatures+=$(printf '%064s' "${signer#0x}" | tr ' ' 0)$(printf '%064d' 0)01
    done
    send "$SAFE" "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)" \
        "$to" 0 "$data" 0 0 0 0 $ZERO $ZERO "$signatures"
}

say "2. A Chainlink VRF subscription, paid in ETH"
SUB=$(call --from $DEPLOYER $COORDINATOR "createSubscription()(uint256)" | awk '{print $1}')
send $COORDINATOR "createSubscription()"
# the number depends on the block it is created in, so read it from the event
SUB=$(cast logs --rpc-url "$RPC" --from-block latest --address $COORDINATOR --json \
    "SubscriptionCreated(uint256 indexed subId, address owner)" | jq -r '.[0].topics[1]' | xargs cast to-dec)
send $COORDINATOR "fundSubscriptionWithNative(uint256)" "$SUB" --value 0.1ether # too little, see step 6
echo "   subscription $SUB"

say "3. The core, behind a two-day timelock"
export OWNER=$SAFE TIMELOCK_DELAY=172800 VRF_SUB_ID=$SUB VAULT_RAFFLE=${VAULT_RAFFLE:-never}
export VRF_KEY_HASH=0x8077df514608a09f83e4e8d300645594e5d7234665448ba83f51a50f842bd3d9
script() { forge script "$@" --rpc-url "$RPC" >"$LOG/out" 2>&1 || { [ "${MAY_FAIL:-}" ] && return 1; cat "$LOG/out" >&2; exit 1; }; }
before=$(cast balance --rpc-url "$RPC" $DEPLOYER)
if PROFILE=full MAY_FAIL=1 script script/Deploy.s.sol; then echo "the full profile was not refused" >&2; exit 1; fi
if TIMELOCK_DELAY=0 MAY_FAIL=1 script script/Deploy.s.sol; then echo "a missing timelock was not refused" >&2; exit 1; fi
if OWNER=$DEPLOYER MAY_FAIL=1 script script/Deploy.s.sol; then echo "a plain key as owner was not refused" >&2; exit 1; fi
if VAULT_RAFFLE= MAY_FAIL=1 script script/Deploy.s.sol; then echo "an open question about the raffle was not refused" >&2; exit 1; fi
if VRF_KEY_HASH=${VRF_KEY_HASH%?}8 MAY_FAIL=1 script script/Deploy.s.sol; then echo "a mistyped key hash was not refused" >&2; exit 1; fi
echo "   refused: the full profile, no timelock, a single key as owner, no decision about the raffle, a mistyped key hash"
script script/Deploy.s.sol --broadcast --private-key $DEPLOYER_KEY --slow
RUN="$FOUNDRY_BROADCAST/Deploy.s.sol/1/run-latest.json"
gas=$(jq '[.receipts[].gasUsed | ltrimstr("0x")] | map(explode | map(if . > 96 then . - 87 else . - 48 end) | reduce .[] as $d (0; . * 16 + $d)) | add' "$RUN")
echo "   $(jq '.transactions | length' "$RUN") transactions, $gas gas"
at() { jq -r ".$1" "$FILE"; }
ENGINE=$(at buybackEngine) TREASURY=$(at treasury) VAULT=$(at vault) TIMELOCK=$(at timelock) DRAW=$(at vaultRandomness)
echo "   engine $ENGINE, treasury $TREASURY, vault $VAULT, timelock $TIMELOCK"

say "4. A deployer who leaves a permission behind or hides something is found out"
snapshot=$(cast rpc --rpc-url "$RPC" evm_snapshot | tr -d '"')
send "$ENGINE" "appointSteward(address,address)" 0x5Af0D9827E0c53E4799BB226655A1de152A425a5 $DEPLOYER
if STEP=schedule MAY_FAIL=1 script script/AcceptOwnership.s.sol; then echo "it was not noticed" >&2; exit 1; fi
grep "Unexpected" "$LOG/out"
cast rpc --rpc-url "$RPC" evm_revert "$snapshot" >/dev/null
cp "$FILE" "$LOG/file"
jq '.deployBlock += 5' "$LOG/file" >"$FILE" # so that the first events would not be read
if STEP=schedule MAY_FAIL=1 script script/AcceptOwnership.s.sol; then echo "a wrong block was not noticed" >&2; exit 1; fi
grep -o "timelock: not built for this owner alone" "$LOG/out" | head -1 | sed 's/^/  A later block in the file: /'
cp "$LOG/file" "$FILE"

say "5. The multisig accepts: it signs once to announce it, and once two days later"
STEP=schedule script script/AcceptOwnership.s.sol
safe_exec deployments/safe/1-ownership-schedule.json
STEP=execute script script/AcceptOwnership.s.sol
if (safe_exec deployments/safe/1-ownership-execute.json) 2>/dev/null; then echo "the timelock did not wait" >&2; exit 1; fi
echo "   too early: refused"
wait_days 2
safe_exec deployments/safe/1-ownership-execute.json
[ "$(call "$ENGINE" "owner()(address)" | lower)" = "$(echo "$TIMELOCK" | lower)" ]
echo "   accepted; every contract belongs to the timelock"

say "6. Anyone can check it"
script script/CheckDeployment.s.sol
sed -n '/== Logs ==/,$p' "$LOG/out" | sed '1d;/^$/d;s/^/ /'
# the two steps that are easy to forget
grep -q "NO DRAW YET: its owner still has to add the consumer" "$LOG/out"
grep -q "NO DRAW YET: Chainlink answers only while it holds that much" "$LOG/out"
send $COORDINATOR "addConsumer(uint256,address)" "$SUB" "$DRAW"
send $COORDINATOR "fundSubscriptionWithNative(uint256)" "$SUB" --value 0.15ether
script script/CheckDeployment.s.sol
if grep -q "NO DRAW YET\|NOT READY FOR MONEY" "$LOG/out"; then echo "still something missing" >&2; exit 1; fi
echo "   The consumer is added and the subscription holds enough: a second check finds nothing left to do."

say "7. A real collection: Milady"
NFT=0x5Af0D9827E0c53E4799BB226655A1de152A425a5
send "$VAULT" "requestUnlockRound()"
echo "   Chainlink accepted the first daily draw"
TEAM=$(call "$ENGINE" "collectionOwner(address)(address)" $NFT)
as "$TEAM" "$ENGINE" "configureBid(address,uint128,uint128,uint16,uint16,bool)" $NFT 1ether 2ether 1000 1500 true
send "$TREASURY" "deposit(address)" $NFT --value 5ether
echo "   its owner opened the bid: $(call "$ENGINE" "currentBid(address)(uint256)" $NFT) wei"
wait_days 3
echo "   three days later:        $(call "$ENGINE" "currentBid(address)(uint256)" $NFT) wei"
for ID in $(seq 1 200); do
    HOLDER=$(call $NFT "ownerOf(uint256)(address)" "$ID" 2>/dev/null) || continue
    [ "$(cast code --rpc-url "$RPC" "$HOLDER")" = 0x ] && break
done
as "$HOLDER" $NFT "safeTransferFrom(address,address,uint256,bytes)" "$HOLDER" "$ENGINE" "$ID" "$(cast abi-encode 'f(uint256)' 0)"
[ "$(call $NFT "ownerOf(uint256)(address)" "$ID" | lower)" = "$(echo "$VAULT" | lower)" ]
echo "   Milady #$ID was sold into it with one transaction and is locked in the vault"
script script/CheckDeployment.s.sol
if grep -q "NO DRAW YET\|NOT READY FOR MONEY" "$LOG/out"; then echo "the check found something" >&2; exit 1; fi
[ "$(grep -c "besides the deployment: 0\|or by the deployer: 0\|by the owner since: 0" "$LOG/out")" = 3 ]
echo "   All of that is daily business: the check still finds nothing the deployer or the owner did"

say "The rehearsal went through. Nothing left this computer."
