#!/usr/bin/env bash
# One command, whole system, no faucets: local devnet + all six integration scenarios + latency report + solver bot +
# web app.
#
#   make demo            (or ./scripts/demo.sh)
#
# Uses the local devnet (three anvils + Reactive emulator), so timings exercise the plumbing, not Reactive itself.
# Leaves the devnet, solver bot and web app running until Ctrl-C.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
mkdir -p .devnet
LOG="$ROOT/.devnet/devnet.log"

PIDS=()
cleanup() { for p in "${PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT INT TERM

step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }

step "devnet: three chains, deploy, Reactive emulator (log: .devnet/devnet.log)"
./scripts/local-devnet.sh >"$LOG" 2>&1 &
PIDS+=($!)
for _ in $(seq 1 300); do
  grep -q "emulating Reactive" "$LOG" && break
  kill -0 "${PIDS[0]}" 2>/dev/null || { tail -20 "$LOG"; exit 1; }
  sleep 1
done
grep -q "emulating Reactive" "$LOG" || { echo "devnet did not come up"; tail -20 "$LOG"; exit 1; }
echo "up"

cd harness
[ -d node_modules ] || pnpm install --silent
export SNAPBACK_NETWORK=local
rm -rf runs/local

step "4. auto-refund: unfilled order, expires in 90 s (runs in the background)"
pnpm -s refund >"$ROOT/.devnet/refund.log" 2>&1 &
REFUND=$!
# The refund script opens its order as the user on Base; wait until that is done before other Base user traffic.
for _ in $(seq 1 60); do grep -q "open " "$ROOT/.devnet/refund.log" && break; sleep 1; done
cat "$ROOT/.devnet/refund.log"

step "1+3. Base → Unichain: 4 FAST orders and 1 SAFE (above the solver bond; waits the 120 s window)"
pnpm -s loop -- --runs 5 --safe-every 5

step "2. Unichain → Base: 5 FAST orders"
pnpm -s loop -- --dir uni-base --runs 5

step "5. bond withdrawal: request → Reactive approval callback → withdraw"
pnpm -s scenario withdraw

step "6. fill naming another oracle is ignored"
pnpm -s scenario foreign-oracle

step "4. auto-refund result"
wait "$REFUND"
cat "$ROOT/.devnet/refund.log"

step "latency report (reports/latency-local.md)"
pnpm -s report | sed -n '/^## /,$p'

step "solver bot: fills every new order (log: .devnet/solver.log)"
SOLVER_PAUSE_FILE="$ROOT/.devnet/solver.paused" pnpm -s solver >"$ROOT/.devnet/solver.log" 2>&1 &
PIDS+=($!)

step "web app: http://localhost:5174/app/?net=local   (Ctrl-C stops everything)"
cd "$ROOT/web"
[ -d node_modules ] || pnpm install --silent
pnpm -s dev &
PIDS+=($!)
wait "${PIDS[0]}"
