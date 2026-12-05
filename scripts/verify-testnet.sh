#!/usr/bin/env bash
# Verifies every Snapback-deployed contract recorded in deployments/testnet.json.
#
#   ./scripts/verify-testnet.sh            # also run automatically at the end of deploy-testnet.sh
#   DRY_RUN=1 ./scripts/verify-testnet.sh  # print the commands only
#
# Sourcify on all three chains (no API key; it is what Reactive's docs prescribe for Lasna, and it supports
# Base Sepolia 84532 and Unichain Sepolia 1301). With ETHERSCAN_API_KEY set, Base Sepolia and Unichain Sepolia
# contracts are additionally submitted to Basescan / Uniscan through the Etherscan v2 API (best effort).
# Idempotent: successes are recorded in the deployments file as verified_<key> and skipped on re-run.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
[ -f .env ] && { set -a; source .env; set +a; }
OUT="$ROOT/deployments/${NETWORK:-testnet}.json"
[ -f "$OUT" ] || { echo "no $OUT; deploy first"; exit 1; }
[ "${NETWORK:-testnet}" = "local" ] && [ -z "${DRY_RUN:-}" ] && { echo "nothing to verify on the local devnet"; exit 0; }

get() { jq -r --arg k "$1" '.[$k] // empty' "$OUT"; }
put() { local t; t=$(mktemp); jq --arg k "$1" --arg v "$2" '.[$k]=$v' "$OUT" > "$t" && mv "$t" "$OUT"; }

LASNA_ID=5318007
BASE_ID=84532
UNI_ID=1301
FAILED=0

# verify <key> <chain-id> <path:Name>
verify() {
  local key=$1 chain=$2 target=$3
  local addr tx; addr=$(get "$key"); tx=$(get "${key}_tx")
  if [ -z "$addr" ]; then echo "• $key not deployed by us (canonical or missing); skipped"; return; fi

  if [ -n "$(get "verified_${key}")" ]; then
    echo "• $key already verified ($(get "verified_${key}"))"
  else
    local cmd=(forge verify-contract "$addr" "$target" --verifier sourcify --chain "$chain" --watch)
    [ -n "$tx" ] && cmd+=(--creation-transaction-hash "$tx")
    echo "→ $key on $chain via Sourcify"
    if [ -n "${DRY_RUN:-}" ]; then echo "  ${cmd[*]}";
    elif (cd contracts && "${cmd[@]}") >/tmp/snapback-verify.log 2>&1 \
        || grep -qiE "already (verified|partially|fully)|is already" /tmp/snapback-verify.log; then
      put "verified_${key}" "sourcify"; echo "  ✓ https://repo.sourcify.dev/$chain/$addr"
    else
      FAILED=$((FAILED + 1)); echo "  ✗ Sourcify failed:"; tail -5 /tmp/snapback-verify.log | sed 's/^/    /'
    fi
  fi

  if [ -n "${ETHERSCAN_API_KEY:-}" ] && [ "$chain" != "$LASNA_ID" ] && [ -z "$(get "etherscan_${key}")" ]; then
    local rpc; [ "$chain" = "$BASE_ID" ] && rpc=${BASE_SEPOLIA_RPC:-https://sepolia.base.org} || rpc=${UNICHAIN_SEPOLIA_RPC:-https://sepolia.unichain.org}
    local ecmd=(forge verify-contract "$addr" "$target" --verifier etherscan --chain "$chain" --rpc-url "$rpc" --guess-constructor-args --watch)
    echo "→ $key on $chain via Etherscan v2"
    if [ -n "${DRY_RUN:-}" ]; then echo "  ${ecmd[*]}";
    elif (cd contracts && "${ecmd[@]}") >/tmp/snapback-verify.log 2>&1 \
        || grep -qi "already verified" /tmp/snapback-verify.log; then
      put "etherscan_${key}" "verified"; echo "  ✓ explorer source verified"
    else
      echo "  (explorer verification failed; Sourcify result stands)"; tail -3 /tmp/snapback-verify.log | sed 's/^/    /'
    fi
  fi
}

(cd contracts && forge build >/dev/null 2>&1) || { echo "forge build failed"; exit 1; }

echo "== Lasna"
verify reactive $LASNA_ID src/reactive/SnapbackReactive.sol:SnapbackReactive

echo "== Unichain Sepolia"
verify uni_output_settler $UNI_ID lib/oif-contracts/src/output/simple/OutputSettlerSimple.sol:OutputSettlerSimple
verify uni_escrow $UNI_ID lib/oif-contracts/src/input/escrow/InputSettlerEscrow.sol:InputSettlerEscrow
verify uni_token $UNI_ID src/mocks/TestUSD.sol:TestUSD
verify uni_vault $UNI_ID src/origin/SolverBondVault.sol:SolverBondVault
verify uni_oracle $UNI_ID src/origin/SnapbackOracle.sol:SnapbackOracle

echo "== Base Sepolia (OIF escrow and output settler are the canonical, already-verified deployments)"
verify base_token $BASE_ID src/mocks/TestUSD.sol:TestUSD
verify base_vault $BASE_ID src/origin/SolverBondVault.sol:SolverBondVault
verify base_oracle $BASE_ID src/origin/SnapbackOracle.sol:SnapbackOracle

if [ "$FAILED" -gt 0 ]; then echo "$FAILED contract(s) not verified; re-run to retry"; exit 1; fi
echo "all verified"
