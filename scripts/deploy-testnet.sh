#!/usr/bin/env bash
# Deploys everything to BNB Smart Chain testnet, verifies the sources on Sourcify, and writes
# contracts/deployments/97.json and the ABI files.
#   scripts/deploy-testnet.sh            deploy, then verify
#   scripts/deploy-testnet.sh verify     verify the deployment in contracts/deployments/97.json again
#
# The deployer's key is read from KEEPER_KEY_FILE (default ~/.veiled-markets-bnb/keeper.key). It is handed to forge in
# its environment, never on a command line, and never printed.
#   ADMIN, GUARDIAN         the governor's two roles (default: the deployer, which is what a testnet gets)
#   COURT_DISPUTE_WINDOW    seconds a court count can be disputed (default 86400)
#   RPC_URL                 your own endpoint (default: a public one)
set -euo pipefail
cd "$(dirname "$0")/../contracts"
RPC=${RPC_URL:-https://data-seed-prebsc-1-s1.bnbchain.org:8545}
KEY_FILE=${KEEPER_KEY_FILE:-$HOME/.veiled-markets-bnb/keeper.key}
OUT=deployments/97.json

[ "$(cast chain-id --rpc-url "$RPC")" = 97 ] || { echo "$RPC is not BNB Smart Chain testnet (chain 97)" >&2; exit 1; }

if [ "${1:-}" != verify ]; then
  [ -r "$KEY_FILE" ] || { echo "no deployer key at $KEY_FILE" >&2; exit 1; }
  key=$(tr -d '[:space:]' < "$KEY_FILE")
  case $key in 0x*) ;; *) key=0x$key ;; esac
  # The base fee here is 0, and forge would then guess a tip of 1 wei, below what the nodes accept: use the node's price.
  price=$(cast gas-price --rpc-url "$RPC")
  # --slow: one transaction at a time, each confirmed before the next, so a public endpoint cannot reorder them.
  DEPLOYER_KEY=$key forge script script/Deploy.s.sol --rpc-url "$RPC" --broadcast --slow \
    --with-gas-price "$price" --priority-gas-price "$price"
  unset key
  node ../scripts/gen-abi.mjs
fi

[ -r "$OUT" ] || { echo "no deployment at contracts/$OUT" >&2; exit 1; }
address() { node -e "console.log(JSON.parse(require('fs').readFileSync('$OUT', 'utf8'))['$1'])"; }

# Sourcify needs no account. foundry.toml sets bytecode_hash = "none", so what is matched is the code that runs.
failed=0
verify() {
  echo "verifying $2 at $(address "$1")"
  forge verify-contract --chain 97 --rpc-url "$RPC" --verifier sourcify --watch "$(address "$1")" "$2" || failed=1
}
verify markets src/VeiledMarkets.sol:VeiledMarkets
verify chainlinkResolver src/resolvers/ChainlinkResolver.sol:ChainlinkResolver
verify court src/resolvers/SealedCourt.sol:SealedCourt
verify lens src/VeiledLens.sol:VeiledLens
verify pots src/EvidencePots.sol:EvidencePots
verify governor src/VeiledGovernor.sol:VeiledGovernor
[ $failed = 0 ] || { echo "some sources were not verified; run: scripts/deploy-testnet.sh verify" >&2; exit 1; }
echo "deployed and verified:"; cat "$OUT"
