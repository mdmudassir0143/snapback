<div align="center">

<img src="docs/media/logo.svg" width="64" height="64" alt="Snapback logo">

# Snapback

**Cross-chain intents, settled in seconds.**

A [Reactive Network](https://reactive.network) settlement oracle for the [Open Intents Framework](https://github.com/openintentsframework/oif-contracts).<br>
Solvers are repaid seconds after they fill, not 16 minutes to 2 hours later.

[![Foundry tests](https://img.shields.io/badge/forge%20test-54%20passing-3fb984?style=flat-square&logo=ethereum&logoColor=white)](contracts/test)
[![Reactive Lasna](https://img.shields.io/badge/Reactive-Lasna-1f2937?style=flat-square)](https://dev.reactive.network)
[![OIF](https://img.shields.io/badge/Open%20Intents-Framework-1f2937?style=flat-square)](https://github.com/openintentsframework/oif-contracts)
[![Chains](https://img.shields.io/badge/chains-Base%20Sepolia%20%C2%B7%20Unichain%20Sepolia-1f2937?style=flat-square)](#run-on-the-testnets)
[![Buildathon](https://img.shields.io/badge/Reactive%20Omni%20Buildathon-Every%20Second%20Counts-3fb984?style=flat-square)](https://dorahacks.io)

[**Demo video**](#demo) &nbsp;·&nbsp; [How it works](#how-it-works) &nbsp;·&nbsp; [Trust model](#trust-model) &nbsp;·&nbsp; [Run it](#quick-start) &nbsp;·&nbsp; [Spec](docs/SPEC.md)

<br>

<img src="docs/media/hero.png" alt="Snapback landing page: the latest settlement replayed step by step, from order opened to solver paid" width="100%">

</div>

## Demo

<p align="center">
  <a href="https://cdn.jsdelivr.net/gh/mdmudassir0143/snapback@87cb19d/docs/demo/snapback-demo.mp4">
    <img src="docs/media/hero.png" alt="Play the Snapback demo video" width="80%">
  </a>
  <br>
  <a href="https://cdn.jsdelivr.net/gh/mdmudassir0143/snapback@87cb19d/docs/demo/snapback-demo.mp4"><b>▶ Watch the demo (3 min 41 s)</b></a>
</p>

It walks through the site, then sends a real order in the app and follows it until the solver is paid. Narration uses
[Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M), an open-source (Apache-2.0) voice. The video file is also in
the repo at [`docs/demo/snapback-demo.mp4`](docs/demo/snapback-demo.mp4).

> The demo was recorded on the local three-chain devnet (`make demo`), with Reactive Network emulated. The same contracts
> and scripts deploy to Base Sepolia, Unichain Sepolia and Reactive Lasna.

## Why

An intent solver delivers the user's funds on the destination chain **with its own money**, then waits for the origin
chain to accept proof of that fill before the escrow repays it. Until then the capital is spent and not yet back.

| Settlement | Fill → solver repaid | Source |
|---|---|---|
| **Snapback, fast** | **~3 s** | local devnet, emulated Reactive ([report](#latency)) |
| Snapback, safe | ~2 min (the safety window) | local devnet, emulated Reactive |
| deBridge | ~16 min | mainnet median |
| Mayan | ~21 min | mainnet median |
| Across | ~2 h | mainnet median |

Repaid in seconds, the same dollar of solver capital fills again and again instead of sitting idle.

## How it works

<p align="center">
  <img src="docs/architecture.svg" alt="Snapback architecture: the settlement path across the origin chain, Reactive Lasna and the destination chain" width="100%">
</p>

*Blue: the settlement path, numbered in order. A FAST attestation (5) lands seconds after the fill (3), so the solver
can finalise (6) almost immediately. Dashed: Reactive mirrors each solver's bond from the vault, approves withdrawals
only while the remaining bond covers outstanding exposure, and refunds expired orders nobody filled. Every order is
symmetric: either chain can be the origin.*

1. **Open.** A user opens an OIF order on the origin chain with `inputOracle = SnapbackOracle` and
   `output.oracle = SnapbackReactive`. Their tokens go into the unmodified OIF escrow.
2. **Fill.** A solver fills it on the destination chain through OIF's `OutputSettlerSimple`, which emits `OutputFilled`.
3. **React.** `SnapbackReactive` on Reactive Lasna receives the log, checks that the fill matches an output the order
   really asked for, recomputes OIF's fill-description hash and requests a callback.
4. **Attest & pay.** `SnapbackOracle.attest()` lands on the origin chain. `InputSettlerEscrow.finalise()` now passes and
   the solver is paid.

<table>
<tr>
<td width="50%" valign="top">

**⚡ Fast or safe**

Reactive joins the origin `Open` with the destination fill, so it knows the payout at risk. If the solver's *free*
bond in `SolverBondVault` covers it, the attestation goes out at once (**FAST**), and that amount stays locked until
the destination's safety window passes. Anything bigger is queued and attested after the window (**SAFE**).

</td>
<td width="50%" valign="top">

**↩ Auto-refunds and withdrawals**

Expired orders nobody filled are refunded to the user by callback (Cron100, time-bucketed). Filled-but-unfinalised
orders are never auto-refunded. Bond withdrawals lower credit at request time and are approved by callback only while
the remaining bond covers exposure.

</td>
</tr>
</table>

| Contract | Chain | Role |
|---|---|---|
| [`SnapbackReactive`](contracts/src/reactive/SnapbackReactive.sol) | Reactive Lasna | subscribes to `Open`, `OutputFilled` and bond events; picks the tier; requests attest, refund and withdrawal callbacks |
| [`SnapbackOracle`](contracts/src/origin/SnapbackOracle.sol) | each origin | OIF `IInputOracle` + Reactive `AbstractCallback`: accepts callbacks only from the proxy, only from our reactive contract |
| [`SolverBondVault`](contracts/src/origin/SolverBondVault.sol) | each origin | solver bonds, two-step withdrawals, guardian slashing (v1) |
| `InputSettlerEscrow`, `OutputSettlerSimple` | each chain | unmodified OIF (canonical deployments on Base Sepolia) |

## Quick start

Everything runs locally with no faucets: three anvil chains with the real chain IDs, plus an emulator that feeds logs
and cron ticks to `SnapbackReactive.react()` and delivers its callbacks, as Reactive Network would.

```bash
git clone --recursive https://github.com/mdmudassir0143/snapback.git && cd snapback
make test     # 54 Foundry tests, incl. fuzzing and front-running cases
make demo     # devnet + all six scenarios + latency report + solver bot + web app (~6 min)
```

Then open **http://localhost:5174** and pick **Dev wallet**.

<details>
<summary><b>Requirements and all make targets</b></summary>

Needs [Foundry](https://book.getfoundry.sh), Node 20+, [pnpm](https://pnpm.io) and `jq`.

| Target | What it does |
|---|---|
| `make test` | `forge test` |
| `make demo` | devnet, scenarios, report, solver bot and web app in one go |
| `make devnet` | chains + deploy + Reactive emulator only |
| `make solver` | the reference solver bot |
| `make deploy` / `make verify` | testnet deploy, then Sourcify (and Etherscan) verification |
| `make report` | latency report from saved runs |
| `make web` | the web app's dev server |

</details>

## The app

| | |
|---|---|
| **Send** | Mint test tUSD, approve and open an order, then follow it live until the solver is paid, with explorer links for every hop. On smart wallets with EIP-5792 batching, approve and open is one confirmation. |
| **Solve** | Fill open orders yourself and claim payment. Deposit a bond, request a withdrawal and collect it once Reactive approves. |
| **Activity** | Every order on both chains, its tier and per-leg timings, plus the oracle's callback balance. |
| **Wallets** | Browser wallets (EIP-6963), Base Account, Safe, WalletConnect (with `NEXT_PUBLIC_WC_PROJECT_ID`), and a dev wallet on the local devnet. |

`cd web && pnpm build` produces a static site in `web/out/`. Every read goes from the browser straight to public RPCs.
The solver bot fills every Snapback order it sees; pause it with `touch .devnet/solver.paused` to fill one by hand.

## Trust model

Snapback is fast because it trusts something. This is what, and what happens when that trust fails.

<table>
<tr><th width="50%">You trust</th><th width="50%">You don't trust</th></tr>
<tr>
<td valign="top">

- **Reactive Network reports honestly.** Its validators and callback proxies deliver every `OutputFilled` as it
  happened and relay only callbacks our contract requested. The oracle accepts a callback only from the chain's
  proxy *and* only when it came from our `SnapbackReactive`. Same kind of trust as other oracle networks; not a
  light-client proof.
- **Fast fills aren't reorged away.** Reactive acts before the destination L2 is final. A FAST attestation is capped by
  the solver's free bond, which stays locked for the safety window (120 s on testnet); anything larger waits as SAFE.
- **The guardian slashes honestly (v1).** If a bonded fill disappears, a guardian slashes the bond to make the user
  whole. Proof-based disputes are on the roadmap.
- **The owner configures honestly.** The owner registers origins, settlers, risk weights and windows. Production would
  put this behind a timelock or freeze it.

</td>
<td valign="top">

- **Solvers.** Paid only against a fill that matches the order exactly: chain, settler, token, amount, recipient and
  fill time all feed the hash OIF checks. FAST credit is limited to their own bond, and a cheap bogus fill under a
  real order id can't block the real solver.
- **The off-chain tools.** The web app, solver bot, harness and emulator only read chains or send ordinary
  transactions. None holds funds or can attest.
- **Us.** No Snapback contract can move escrowed funds. The OIF escrow pays the solver on a valid proof, or refunds
  the user after expiry.

</td>
</tr>
</table>

**If Reactive stalls** or the oracle runs out of callback ETH, attestations stop. Users lose nothing: OIF's
permissionless `refund()` still works after expiry, and auto-refunds never touch a filled order. A solver that already
filled waits until attestations resume. The full threat analysis and the invariants the tests check are in
[SPEC §9](docs/SPEC.md#9-security-model-and-threat-analysis).

## Run on the testnets

Needs one **testnet-only** wallet with Base Sepolia ETH, Unichain Sepolia ETH and Lasna lREACT. For lREACT, send
Base Sepolia ETH to Reactive's faucet contract `0x2afaFD298b23b62760711756088F75B7409f5967` (1 ETH → 100 lREACT, max 5
ETH per transaction).

```bash
cp .env.example .env              # set PRIVATE_KEY
./scripts/deploy-testnet.sh       # deploys + wires both routes, verifies on Sourcify, writes deployments/testnet.json
cd harness && pnpm install
pnpm loop                         # Base Sepolia → Unichain Sepolia, FAST
pnpm loop -- --dir uni-base       # reverse direction
pnpm loop -- --amount 5000        # exceeds the 1,000 tUSD bond → SAFE
pnpm refund                       # unfilled order with a 90 s expiry → auto-refunded
pnpm scenario withdraw            # bond withdrawal: request → Reactive approval → withdraw
pnpm scenario foreign-oracle      # a fill naming another oracle is ignored
```

These cover the six integration scenarios in SPEC §11. Each run prints explorer links for open → fill → react →
attest → finalise. With `ETHERSCAN_API_KEY` set, contracts are also verified on Basescan and Uniscan
(`./scripts/verify-testnet.sh` is idempotent).

### Latency

```bash
pnpm loop -- --runs 50 --safe-every 10                  # Base → Unichain, 45 FAST + 5 SAFE
pnpm loop -- --dir uni-base --runs 50 --safe-every 10   # Unichain → Base
pnpm report                                             # → reports/latency-<network>.{md,json,csv}
```

The report gives median, p95 and max for each leg (user wait, Reactive observing, delivery, the full loop and capital
turnaround), per direction and tier, beside the published mainnet medians.

## Repository

```
contracts/   Foundry project: src/origin, src/reactive, test/ (54 tests)
harness/     latency loop, report, reference solver, Reactive emulator (TypeScript, viem)
web/         site + wallet app (Next.js, wagmi, Tailwind)
scripts/     deploy-testnet.sh, verify-testnet.sh, local-devnet.sh, demo.sh
docs/        SPEC.md, architecture diagram, demo narration
deployments/ recorded addresses per network
reports/     generated latency tables
```

<div align="center">
<br>
<sub>Built for the Reactive Omni Buildathon · <b>Every Second Counts</b> track</sub>
</div>
