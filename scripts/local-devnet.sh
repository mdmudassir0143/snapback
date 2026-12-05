#!/usr/bin/env bash
# Local three-chain devnet for Snapback: no faucets, no keys, runs the whole loop on your machine.
#
#   anvil :18545  chain id 5318007  "Lasna"            (MockSystem etched at 0x8888…8888)
#   anvil :18546  chain id 84532    "Base Sepolia"
#   anvil :18547  chain id 1301     "Unichain Sepolia"
#
# Then deploys everything (NETWORK=local ./scripts/deploy-testnet.sh) and runs the Reactive emulator in the
# foreground (harness/src/emulator.ts), which plays the Reactive Network's part: it feeds subscribed origin/destination
# logs and cron ticks to SnapbackReactive.react() and delivers the callbacks it requests through a stand-in proxy.
#
# Latencies measured here say nothing about the real network; they exist to exercise the harness and web app.
# Ctrl-C stops everything.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

LOG_DIR="$ROOT/.devnet"
mkdir -p "$LOG_DIR"
PIDS=()
cleanup() { for p in "${PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT INT TERM

start() { # start <port> <chain-id> <block-time>
  if cast chain-id --rpc-url "http://127.0.0.1:$1" >/dev/null 2>&1; then
    echo "port $1 is already serving a chain; stop it first"; exit 1
  fi
  anvil --port "$1" --chain-id "$2" --block-time "$3" --silent >"$LOG_DIR/anvil-$1.log" 2>&1 &
  PIDS+=($!)
}

echo "== starting chains"
start 18545 5318007 1
start 18546 84532 2
start 18547 1301 1
for port in 18545 18546 18547; do
  for _ in $(seq 1 50); do cast chain-id --rpc-url "http://127.0.0.1:$port" >/dev/null 2>&1 && break; sleep 0.1; done
done

echo "== building contracts"
(cd contracts && forge build >/dev/null)

echo "== etching MockSystem at the Reactive system address"
CODE=$(jq -r '.deployedBytecode.object' contracts/out/MockSystem.sol/MockSystem.json)
cast rpc --rpc-url http://127.0.0.1:18545 anvil_setCode 0x8888888888888888888888888888888888888888 "$CODE" >/dev/null

rm -f deployments/local.json
NETWORK=local ./scripts/deploy-testnet.sh

echo
echo "== Reactive emulator (Ctrl-C to stop the devnet)"
cd harness
[ -d node_modules ] || pnpm install --silent
SNAPBACK_NETWORK=local pnpm exec tsx src/emulator.ts
