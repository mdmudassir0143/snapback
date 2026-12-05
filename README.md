# Snapback

Reactive Network settlement oracle for the [Open Intents Framework](https://github.com/openintentsframework/oif-contracts):
cross-chain intent solvers are repaid seconds after they fill, instead of ~16 minutes to 2 hours.

Full design: [`docs/SPEC.md`](docs/SPEC.md).

## How it works

![Snapback architecture: the settlement path across the origin chain, Reactive Lasna and the destination chain](docs/architecture.svg)

*Blue: the settlement path, numbered in order. A FAST attestation (5) lands seconds after the fill (3), so the
solver can finalise (6) almost immediately. Dashed: Reactive mirrors each solver's bond from the vault, approves
withdrawals only while the remaining bond covers outstanding exposure, and refunds expired orders nobody filled.
Every order is symmetric: either testnet can be the origin.*

1. A user opens an OIF order on the origin chain with `inputOracle = SnapbackOracle` and `output.oracle = SnapbackReactive`.
2. A solver fills it on the destination chain through OIF's `OutputSettlerSimple`, which emits `OutputFilled`.
3. `SnapbackReactive` on Reactive Lasna receives the log, recomputes OIF's fill-description hash, and requests a callback.
4. `SnapbackOracle.attest()` lands on the origin chain; `InputSettlerEscrow.finalise()` now passes and the solver is paid.

**Tiers.** Reactive joins the origin `Open` event with the destination fill to know the payout at risk. If the solver's
free bond in `SolverBondVault` covers it, the attestation is sent immediately (**FAST**) and that amount is locked as
exposure until the destination's safety window passes. Otherwise it is queued and sent after the window (**SAFE**).
Bond withdrawals lower credit at request time and are approved by callback only once remaining bond covers exposure.
Cron10 drives the queues and is subscribed only while there is queued work; `poke()` is a permissionless fallback.

**Auto-refunds.** Expired orders that were never filled are refunded to the user by callback (Cron100, time-bucketed).
Filled-but-unfinalised orders are never auto-refunded, so the automation can't take a payout from a solver that delivered.

| Contract | Chain | Role |
|---|---|---|
| `SnapbackReactive` | Lasna | subscribes to `OutputFilled`, validates, requests attestation callbacks |
| `SnapbackOracle` | each origin | OIF `IInputOracle` (via `BaseInputOracle`) + Reactive `AbstractCallback`; attest / refund / approveWithdraw callbacks |
| `SolverBondVault` | each origin | solver bonds, two-step withdrawals, guardian slashing (v1) |
| `InputSettlerEscrow`, `OutputSettlerSimple` | each chain | unmodified OIF (canonical on Base Sepolia) |

## Trust model

Snapback is fast because it trusts something. This is what it trusts and what happens when that trust fails.

**What you trust**

1. **Reactive Network reports logs and callbacks correctly.** Its validators, the Reactive signer and the callback
   proxies are trusted to deliver every `OutputFilled` as it happened and to relay only callbacks that
   `SnapbackReactive` really requested. This is the same kind of trust as Relay's oracle signers or Polymer's attestors.
   It is not a light-client proof. On the origin chain, `SnapbackOracle` accepts a callback only from the chain's
   Reactive callback proxy *and* only when the proxy says it came from our `SnapbackReactive` (checks S1, S2).
2. **Destination fills are not reorged away after a FAST attestation.** Reactive reacts to a log as soon as it sees it,
   before the destination L2's batch reaches L1. If a fill disappeared after its order was attested, the solver would be
   paid for nothing. Three things bound this: a FAST attestation is only issued while the solver's free bond covers the
   whole payout; that amount stays locked for the destination's safety window; and anything larger waits out the
   window as SAFE. The testnet window is 120 s; on mainnet it would be set per chain to at least the batch-posting
   time.
3. **The guardian slashes honestly (v1).** If a bonded solver's fill is reorged out, a guardian key slashes the bond to
   make the user whole. Slashing is permissioned in v1; a proof-based dispute (a storage proof that the fill record is
   empty after the window) is on the roadmap.
4. **The owner of `SnapbackReactive` configures it honestly.** The owner registers origins, output settlers, risk
   weights and safety windows. A malicious owner could register a fake settler and get fills attested that never
   happened. A production deployment would put this behind a timelock or freeze it; on the testnets it is a single key.

**What you don't trust**

- **Solvers.** A solver is paid only against an attested fill that matches the order exactly: chain, settler, token,
  amount, recipient and fill time all feed the hash OIF checks. FAST credit is limited to its own bond. Anyone can
  post a fill under any order id, so Reactive only lets a fill advance an order when its output is exactly one the
  order asked for: a cheap bogus fill can't block the real solver's attestation.
- **The off-chain tools.** The harness, web app, solver bot and emulator only read chains or send ordinary transactions; none of
  them holds funds or can attest.
- **Us.** No Snapback contract can move escrowed funds. `InputSettlerEscrow` is unmodified OIF: it pays the solver on
  a valid proof, or refunds the user after expiry.

**When something stops**

If Reactive stalls or the oracle runs out of ETH for callbacks, attestations stop arriving. Users lose nothing, since
OIF's permissionless `refund()` still works after expiry. A solver that already filled waits until attestations
resume, and auto-refunds never touch a filled order. Removing that dependency is planned as an `AnyOfOracle`
(Snapback or Polymer) in P4.

The full threat analysis and the eleven invariants the tests check are in [SPEC §9](docs/SPEC.md#9-security-model-and-threat-analysis).

## Layout

```
contracts/   Foundry project (src/origin, src/reactive, test/)
harness/     loop driver, latency report, local Reactive emulator, reference solver (TypeScript, viem)
web/         site + wallet app (Next.js, wagmi)
scripts/     deploy-testnet.sh, verify-testnet.sh, local-devnet.sh, demo.sh
deployments/ recorded addresses per network
reports/     generated latency tables
docs/        SPEC.md
```

## Run the tests

```bash
cd contracts && forge test -vv      # 54 tests, incl. fuzz and front-running cases
```

## Run on testnets

Needs one **testnet-only** wallet with Base Sepolia ETH, Unichain Sepolia ETH, and Lasna lREACT
(send Sepolia ETH to the faucet `0x2afaFD298b23b62760711756088F75B7409f5967` on Base Sepolia: 1 ETH → 100 lREACT, max 5 ETH per tx).

```bash
cp .env.example .env              # set PRIVATE_KEY
./scripts/deploy-testnet.sh       # deploys + wires both routes, writes deployments/testnet.json
cd harness && pnpm install
pnpm loop                         # Base Sepolia → Unichain Sepolia
pnpm loop -- --dir uni-base       # reverse direction
pnpm loop -- --runs 20            # latency sample
pnpm loop -- --amount 5000        # exceeds the 1,000 tUSD bond → SAFE tier
pnpm refund                       # unfilled order with a 90 s expiry → auto-refunded
pnpm scenario withdraw            # bond withdrawal: request → Reactive approval callback → withdraw
pnpm scenario foreign-oracle      # a fill naming another oracle is ignored, never attested
```

Together these cover the six integration scenarios in SPEC §11: FAST each way, SAFE, auto-refund, withdrawal approval
and the ignored foreign fill.

`deploy-testnet.sh` finishes by verifying every contract it deployed on Sourcify, the verifier Reactive's docs give
for Lasna, which also covers Base Sepolia and Unichain Sepolia; no key is needed. With `ETHERSCAN_API_KEY` set in
`.env`, the Base Sepolia and Unichain Sepolia contracts are also submitted to Basescan and Uniscan. Re-run with
`./scripts/verify-testnet.sh` (idempotent). The canonical OIF settlers on Base Sepolia are already verified.

Each run prints explorer links for open → fill → react → attest → finalise and saves timings to `harness/runs/testnet/`.

### Latency table

```bash
pnpm loop -- --runs 50 --safe-every 10                  # Base → Unichain, 45 FAST + 5 SAFE
pnpm loop -- --dir uni-base --runs 50 --safe-every 10   # Unichain → Base
pnpm report                                             # → reports/latency-testnet.{md,json,csv}
```

The report gives median, p95 and max for each leg (user wait, Reactive observing, delivery, the full loop, and capital
turnaround), per direction and tier. It sets the median beside the published mainnet medians and works out a capital-reuse
figure.

## Run it locally (no faucets)

```bash
make demo     # devnet + all six scenarios + latency report + solver bot + web app, one command (~6 min)
```

`scripts/local-devnet.sh` starts three anvil chains with the real chain IDs (ports 18545–18547), deploys everything
and runs a **Reactive emulator**. The emulator feeds subscribed logs and cron ticks to `SnapbackReactive.react()` and
delivers the callbacks it requests, as the Reactive Network would. The contracts are the same ones deployed to the
testnets. Only the network around them is simulated, so local timings check the plumbing, not Reactive.

```bash
./scripts/local-devnet.sh                          # terminal 1: chains + deploy + emulator
cd harness
SNAPBACK_NETWORK=local pnpm loop -- --runs 5 --safe-every 5
SNAPBACK_NETWORK=local pnpm refund                 # unfilled order, refunded ~2 min after expiry
SNAPBACK_NETWORK=local pnpm report
```

## Web app

```bash
cd web && pnpm install && pnpm dev                 # http://localhost:5174  (?net=local or ?net=testnet)
cd harness && SNAPBACK_NETWORK=local pnpm solver   # reference solver that fills visitor orders
```

- **Landing page:** the live repayment ruler next to deBridge, Mayan and Across medians; a scroll-linked walk through
  the six hops with live per-leg medians; the Fast/Safe rule as a slider; the trust model; live orders; verified
  contract addresses.
- **App (`/app`):**
  - **Send:** mint test tUSD, approve and open an order, then follow it live until the solver is paid, with
    explorer links. On smart wallets with batched calls (EIP-5792), approve and open is one confirmation.
  - **Solve:** fill open orders yourself and claim payment; deposit a bond, request a withdrawal, and collect it once
    Reactive approves.
  - **Activity:** every order, chain status, and the callback funds.
- **Wallets:** browser wallets (EIP-6963), Base Account (smart wallet), Safe (open the app from Safe{Wallet}),
  WalletConnect when `NEXT_PUBLIC_WC_PROJECT_ID` is set. The local devnet uses a built-in dev wallet instead, because its
  chains reuse the real testnet chain IDs on localhost.
- **Hosting:** `pnpm build` produces a static site in `web/out/`. Every read goes from the browser to public RPCs
  (override them with `NEXT_PUBLIC_*_RPC`).

The solver bot fills every Snapback order it sees. To fill one by hand on the devnet, pause it with
`touch .devnet/solver.paused` (that's how `make demo` starts it) and remove the file to resume.

