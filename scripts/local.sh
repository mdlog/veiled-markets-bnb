#!/usr/bin/env bash
# Prepares a local chain for end-to-end work: the cleartext FHEVM stack, the contracts, the mock tokens and feeds.
#   anvil --chain-id 31337 --prune-history   (in another terminal; without the flag it writes gigabytes of old states)
#   scripts/local.sh                  (wipes the node's state, then installs everything)
# Then: (cd keeper && npm run e2e)  or  (cd keeper && npm start) + (cd app && npm run dev)
set -euo pipefail
cd "$(dirname "$0")/../contracts"
RPC=${ANVIL_RPC_URL:-http://127.0.0.1:8545}
# Anvil's first well-known account: holds nothing of value, works only on a local node.
KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
# Foundry's cheatcode address. The cleartext stack calls it for randomness and gas metering; inside `forge test` the
# VM answers, on a plain node nothing does. This stub answers every call with keccak(gas, prevrandao, block number).
VM=0x7109709ECfa91a80626fF3989D68f67F5b1DD12D
STUB=0x5a5f52446020524360405260605f205f5260205ff3

[ "$(cast chain-id --rpc-url "$RPC")" = 31337 ] || { echo "no local node (chain 31337) at $RPC" >&2; exit 1; }
# Deploying needs every transaction mined at once; the every-second mode is switched on again at the end.
cast rpc evm_setAutomine true --rpc-url "$RPC" >/dev/null
cast rpc anvil_reset --rpc-url "$RPC" >/dev/null
# Decrypt permits are dated with the wall clock and the local KMS contract refuses one dated after the latest block.
# So: a block every second, and a chain clock 30 seconds ahead (a reset also keeps the offset of earlier runs).
cast rpc evm_setTime "$(($(date +%s) + 30))" --rpc-url "$RPC" >/dev/null
cast rpc evm_mine --rpc-url "$RPC" >/dev/null
LOCAL_STACK=1 ANVIL_RPC_URL=$RPC forge test --match-path test/local/LocalStack.t.sol >/dev/null
cast rpc anvil_setCode $VM $STUB --rpc-url "$RPC" >/dev/null
forge script script/Deploy.s.sol --rpc-url "$RPC" --private-key $KEY --broadcast >/dev/null
node ../scripts/gen-abi.mjs >/dev/null
cast rpc evm_setIntervalMining 1 --rpc-url "$RPC" >/dev/null
echo "local chain ready:"; cat deployments/31337.json
