#!/usr/bin/env bash
# Deploys Snapback (P1) to Lasna + Base Sepolia + Unichain Sepolia and wires both directions.
# Idempotent: addresses are recorded in deployments/testnet.json and reused on re-run.
#
#   cp .env.example .env   # fill PRIVATE_KEY (funded on all three chains)
#   ./scripts/deploy-testnet.sh
#
#   NETWORK=local ./scripts/deploy-testnet.sh   # against scripts/local-devnet.sh (three anvils), see README
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
NETWORK=${NETWORK:-testnet}
ANVIL_MNEMONIC="test test test test test test test test test test test junk"
if [ "$NETWORK" = "local" ]; then
  # Three anvil chains that reuse the real chain ids; anvil's public dev mnemonic (account 0) deploys.
  PRIVATE_KEY=$(cast wallet private-key --mnemonic "$ANVIL_MNEMONIC" --mnemonic-index 0)
  LASNA_RPC=http://127.0.0.1:18545
  BASE_SEPOLIA_RPC=http://127.0.0.1:18546
  UNICHAIN_SEPOLIA_RPC=http://127.0.0.1:18547
  REACTIVE_FUNDING=${REACTIVE_FUNDING:-2ether}
  ORACLE_FUNDING=${ORACLE_FUNDING:-0.01ether}
else
  [ -f .env ] || { echo "missing .env (see .env.example)"; exit 1; }
  set -a; source .env; set +a
fi
: "${PRIVATE_KEY:?PRIVATE_KEY not set}"
: "${REACTIVE_FUNDING:=2ether}"
: "${ORACLE_FUNDING:=0.01ether}"
: "${LASNA_RPC:=https://lasna-rpc.rnk.dev/}"
: "${BASE_SEPOLIA_RPC:=https://sepolia.base.org}"
: "${UNICHAIN_SEPOLIA_RPC:=https://sepolia.unichain.org}"
: "${SAFETY_WINDOW_SECONDS:=120}"
DEPLOYER=$(cast wallet address --private-key "$PRIVATE_KEY")
GUARDIAN=${GUARDIAN:-$DEPLOYER}

# ---- network constants (docs/SPEC.md §4)
LASNA_ID=5318007
BASE_ID=84532
UNI_ID=1301
BASE_PROXY=0x476F44b11F5C942c58f4c8E3d0300E5710743585
UNI_PROXY=0x775c9B990ADe401060B78D0e98684eEf8d2466C1
# Canonical OIF deployments on Base Sepolia (lib/oif-contracts/DEPLOYMENTS.md)
BASE_ESCROW=0x1CC9260E285C2C8AC8D2E7102F3978056Ec1d0a8
BASE_OUTPUT_SETTLER=0x52602D7cc3D833F5d28ee6D01C7F82C9b2322e10

if [ "$NETWORK" = "local" ]; then
  # The local Reactive emulator (harness/src/emulator.ts) delivers callbacks from this address (anvil account 9).
  BASE_PROXY=0xa0Ee7A142d267C1f36714E4a8F75612F20a79720
  UNI_PROXY=$BASE_PROXY
fi

OUT="$ROOT/deployments/$NETWORK.json"
mkdir -p "$(dirname "$OUT")"
[ -f "$OUT" ] || echo '{}' > "$OUT"

get() { jq -r --arg k "$1" '.[$k] // empty' "$OUT"; }
put() { local t; t=$(mktemp); jq --arg k "$1" --arg v "$2" '.[$k]=$v' "$OUT" > "$t" && mv "$t" "$OUT"; }

# deploy <key> <rpc> <contract-path:Name> [--value X] [--constructor-args ...]
deploy() {
  local key=$1 rpc=$2 target=$3; shift 3
  local existing; existing=$(get "$key")
  if [ -n "$existing" ]; then echo "• $key already at $existing"; return; fi
  echo "→ deploying $key ($target)"
  local res addr tx
  res=$(cd contracts && forge create "$target" --rpc-url "$rpc" --private-key "$PRIVATE_KEY" --broadcast --json "$@")
  addr=$(echo "$res" | jq -r '.deployedTo')
  tx=$(echo "$res" | jq -r '.transactionHash')
  [ "$addr" != "null" ] && [ -n "$addr" ] || { echo "$res"; exit 1; }
  put "$key" "$addr"; put "${key}_tx" "$tx"
  echo "  $key = $addr"
}

send() { # send <rpc> <to> <sig> [args...]
  local rpc=$1; shift
  cast send --rpc-url "$rpc" --private-key "$PRIVATE_KEY" "$@" --json | jq -r '.transactionHash'
}

echo "== checking chain ids"
[ "$(cast chain-id --rpc-url "$LASNA_RPC")" = "$LASNA_ID" ]
[ "$(cast chain-id --rpc-url "$BASE_SEPOLIA_RPC")" = "$BASE_ID" ]
[ "$(cast chain-id --rpc-url "$UNICHAIN_SEPOLIA_RPC")" = "$UNI_ID" ]

(cd contracts && forge build >/dev/null)

echo "== 1. Lasna: SnapbackReactive"
deploy reactive "$LASNA_RPC" src/reactive/SnapbackReactive.sol:SnapbackReactive --value "$REACTIVE_FUNDING"
REACTIVE=$(get reactive)

echo "== 2. Unichain Sepolia: OIF settlers, token, bond vault, oracle"
deploy uni_output_settler "$UNICHAIN_SEPOLIA_RPC" lib/oif-contracts/src/output/simple/OutputSettlerSimple.sol:OutputSettlerSimple
deploy uni_escrow "$UNICHAIN_SEPOLIA_RPC" lib/oif-contracts/src/input/escrow/InputSettlerEscrow.sol:InputSettlerEscrow
deploy uni_token "$UNICHAIN_SEPOLIA_RPC" src/mocks/TestUSD.sol:TestUSD
deploy uni_vault "$UNICHAIN_SEPOLIA_RPC" src/origin/SolverBondVault.sol:SolverBondVault \
  --constructor-args "$(get uni_token)" "$GUARDIAN"
deploy uni_oracle "$UNICHAIN_SEPOLIA_RPC" src/origin/SnapbackOracle.sol:SnapbackOracle \
  --value "$ORACLE_FUNDING" --constructor-args "$UNI_PROXY" "$REACTIVE" "$(get uni_vault)" "$(get uni_escrow)"

echo "== 3. Base Sepolia: token, bond vault, oracle (OIF settlers are canonical on the testnet)"
if [ "$NETWORK" = "local" ]; then
  deploy base_output_settler "$BASE_SEPOLIA_RPC" lib/oif-contracts/src/output/simple/OutputSettlerSimple.sol:OutputSettlerSimple
  deploy base_escrow "$BASE_SEPOLIA_RPC" lib/oif-contracts/src/input/escrow/InputSettlerEscrow.sol:InputSettlerEscrow
  BASE_ESCROW=$(get base_escrow)
  BASE_OUTPUT_SETTLER=$(get base_output_settler)
else
  put base_escrow "$BASE_ESCROW"
  put base_output_settler "$BASE_OUTPUT_SETTLER"
fi
deploy base_token "$BASE_SEPOLIA_RPC" src/mocks/TestUSD.sol:TestUSD
deploy base_vault "$BASE_SEPOLIA_RPC" src/origin/SolverBondVault.sol:SolverBondVault \
  --constructor-args "$(get base_token)" "$GUARDIAN"
deploy base_oracle "$BASE_SEPOLIA_RPC" src/origin/SnapbackOracle.sol:SnapbackOracle \
  --value "$ORACLE_FUNDING" --constructor-args "$BASE_PROXY" "$REACTIVE" "$(get base_vault)" "$BASE_ESCROW"

echo "== 4. Wire vaults to their oracles"
once() { # once <key> <rpc> <to> <sig> [args...]
  local key=$1; shift
  if [ -z "$(get "$key")" ]; then put "$key" "$(send "$@")"; echo "  $key ✓"; else echo "• $key done"; fi
}
once tx_uni_vault_oracle "$UNICHAIN_SEPOLIA_RPC" "$(get uni_vault)" 'setOracle(address)' "$(get uni_oracle)"
once tx_base_vault_oracle "$BASE_SEPOLIA_RPC" "$(get base_vault)" 'setOracle(address)' "$(get base_oracle)"

echo "== 5. Lasna: register origins, output settlers, risk weights, safety windows"
once tx_origin_base "$LASNA_RPC" "$REACTIVE" 'registerOrigin(uint256,address,address,address)' \
  $BASE_ID "$BASE_ESCROW" "$(get base_oracle)" "$(get base_vault)"
once tx_origin_uni "$LASNA_RPC" "$REACTIVE" 'registerOrigin(uint256,address,address,address)' \
  $UNI_ID "$(get uni_escrow)" "$(get uni_oracle)" "$(get uni_vault)"
# Fills on Unichain settle orders from Base and vice versa; the default origin is used only for unseen orders.
once tx_settler_uni "$LASNA_RPC" "$REACTIVE" 'setOutputSettler(uint256,address,uint256)' \
  $UNI_ID "$(get uni_output_settler)" $BASE_ID
once tx_settler_base "$LASNA_RPC" "$REACTIVE" 'setOutputSettler(uint256,address,uint256)' \
  $BASE_ID "$BASE_OUTPUT_SETTLER" $UNI_ID
once tx_weight_base "$LASNA_RPC" "$REACTIVE" 'setRiskWeight(uint256,address,uint256)' $BASE_ID "$(get base_token)" 10000
once tx_weight_uni "$LASNA_RPC" "$REACTIVE" 'setRiskWeight(uint256,address,uint256)' $UNI_ID "$(get uni_token)" 10000
once tx_window_uni "$LASNA_RPC" "$REACTIVE" 'setSafetyWindow(uint256,uint64)' $UNI_ID "$SAFETY_WINDOW_SECONDS"
once tx_window_base "$LASNA_RPC" "$REACTIVE" 'setSafetyWindow(uint256,uint64)' $BASE_ID "$SAFETY_WINDOW_SECONDS"

if [ "$NETWORK" != "local" ] && [ -z "${SKIP_VERIFY:-}" ]; then
  echo "== 6. Verify sources (Sourcify; plus Basescan/Uniscan if ETHERSCAN_API_KEY is set)"
  "$ROOT/scripts/verify-testnet.sh" || echo "  some verifications failed; re-run ./scripts/verify-testnet.sh later"
fi

echo "== done"
cat "$OUT"
echo
[ "$NETWORK" = "local" ] && { echo "Next: cd harness && SNAPBACK_NETWORK=local pnpm loop"; exit 0; }
echo "Explorers:"
echo "  Lasna:    https://lasna.reactscan.net/address/$REACTIVE"
echo "  Base:     https://sepolia.basescan.org/address/$(get base_oracle)"
echo "  Unichain: https://sepolia.uniscan.xyz/address/$(get uni_oracle)"
echo
echo "Next: cd harness && pnpm loop   (deposits a solver bond on first run)"
