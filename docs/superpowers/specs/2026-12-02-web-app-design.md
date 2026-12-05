# Snapback web app and wallet integration: design

Status: draft for approval (2026-12-02)

## Why

Snapback's claim is that a solver is repaid seconds after a fill instead of 16 minutes to 2 hours. Today a judge
can only see that through a terminal harness or a read-only dashboard. The web app lets anyone **do it themselves**:
connect a wallet, open a cross-chain order, and watch a solver fill it and get repaid while they look at the page.
Primary audience: Reactive Omni Buildathon judges (track "Every Second Counts"); secondary: solver operators and
anyone who reaches the submission link. Testnet deployment follows this work.

## Goals

1. A landing page that explains the mechanism visually and proves it with live chain data.
2. A wallet app where a visitor can:
   - mint test tUSD, approve and open an order on either route (Base Sepolia ⇄ Unichain Sepolia);
   - follow that order live through open → fill → Reactive → attest → paid, with per-leg seconds and explorer links;
   - refund their own expired order (fallback; auto-refund normally does it);
   - as a solver: deposit a bond, request a withdrawal, withdraw once Reactive approves;
   - as a solver without the bot: fill an open order on the destination and finalise it on the origin.
3. A reference solver bot that fills visitor orders automatically, so the default experience is one or two
   confirmations, then seconds of waiting.
4. Wallets: browser/injected (MetaMask, Rabby…), Coinbase Smart Wallet (with approve + open batched into one
   confirmation where the wallet supports EIP-5792 `wallet_sendCalls`), WalletConnect (mobile, Safe) when a project
   id is configured.
5. Works on the local devnet today (with a built-in dev wallet) and on the testnets after deployment, from the same
   build.

## Non-goals

- Mainnet, real assets, real prices, fees.
- Hosting/deployment of the site and bot (separate step after the testnet deploy).
- Account abstraction beyond what wallets provide (no paymaster, no own 4337 stack).
- A generic OIF front end: only Snapback routes and tUSD.

## Anti-goals (failure even if it works)

- Looks like a template: centred hero + three feature cards + logo strip, purple gradients, generic blue SaaS.
- Decorative controls that do nothing; fake or hard-coded numbers presented as live.
- Comparisons that overstate: local-devnet timings must stay labelled as emulated, mainnet baselines cited.
- Motion that slows people down (scroll hijacking, long intros).

## Constraints

- Contracts are fixed as built (54 tests); the app uses their ABIs from `contracts/out` and the addresses in
  `deployments/<network>.json`.
- Local devnet chains reuse the real chain ids (84532, 1301, 5318007) on localhost. Adding those to MetaMask would
  clash with the real testnets, so **local mode uses a dev wallet** (anvil accounts, localhost only, never shown on
  testnet). Testnet mode uses real wallets only.
- Public RPCs cap `getLogs` ranges; reading must page (the existing `Scanner` already does).
- Static hosting: no server routes; the app reads chains directly from the browser.

## Approaches considered

- **A. Next.js site + wallet app + solver bot (chosen).** Landing storytelling, `/app` for actions, a bot that fills
  orders so the visitor sees the seconds-level loop. Costs one long-running process.
- **B. Same app, visitor plays the solver.** No bot to host; but four wallet prompts and two chain switches bury the
  "seconds" point. Kept as a secondary path inside A ("fill it yourself").
- **C. Extend the existing Vite dashboard.** Least work, but cannot carry the landing page or the requested stack.

## Design

### Stack (builder's call within these)

Next.js 16 App Router with static export (`output: "export"`), React 19, TypeScript, Tailwind CSS 4, Radix
primitives (dialog, tabs, dropdown, tooltip) styled by hand (shadcn as starting source only, restyled), Motion for
animation, lucide-react icons, sonner toasts, wagmi 3 + viem 2 + TanStack Query. Fonts: Geist (UI and display),
Geist Mono only for hashes and addresses. No GSAP, Lenis or 3D: nothing here needs them.

### Repository changes

- `web/` replaces `dashboard/` (its `Scanner` chain reader and ruler move over; the old folder is deleted).
- `web/scripts/sync.ts` (run on `predev`/`prebuild`) copies ABIs (abi only) and `deployments/*.json` into
  `web/src/generated/`, so the app never drifts from the contracts and Next never imports outside its root.
- `harness/src/solver.ts` (`pnpm solver`): the reference solver, sharing harness config and ABIs.
- `scripts/demo.sh` and `Makefile`: start the solver with the devnet; `make web` runs the site.

### Visual direction

The product is about **waiting versus settled**. The identity is a settlement ledger: precise, quiet, with two
meaningful colours.

| Token | Light | Dark | Use |
|---|---|---|---|
| paper | `#EEF0EB` | `#0F1211` | page (cool, faintly green "ledger" grey; not cream) |
| surface | `#F8F9F6` | `#171B19` | panels |
| ink | `#111513` | `#E9ECE8` | text |
| ink-2 | `#59615C` | `#9AA39D` | secondary text |
| rule | `#D3D8D1` | `#2A302C` | dividers, 1px |
| settled | `#0B6E4F` | `#3FBF8F` | money that has arrived: FAST, paid, primary actions |
| waiting | `#9A6A12` | `#E0A73A` | money that is stuck: SAFE window, locked exposure, pending |
| error | `#B3261E` | `#F2867D` | failures |

Typography: Geist; display set large and tight (−0.03em) only where a number or claim earns it; body 15–16px;
tabular numerals everywhere numbers change. Sentence case, no all-caps eyebrows, no "A · B · C" meta strings.

Signature element: **the repayment ruler** (log scale, 1 s → 3 h) from the dashboard, promoted to the hero. Each
settlement observed live drops onto it as a dot near "2 s"; deBridge, Mayan and Across sit far right. One
orchestrated load moment (the ruler draws, the baselines land, the live dots arrive); otherwise motion only answers
user actions and state changes.

### Landing page (`/`)

1. **Hero.** Claim on the left ("Solvers repaid in seconds, not hours" with the live median), the ruler full width
   below, two actions: "Try it" (→ `/app`) and "Read how it works" (scrolls). Network chip (Local devnet / Testnet).
2. **The path.** The architecture diagram rebuilt as an interactive figure: three chain columns, the six numbered
   steps; stepping through (scroll into view or click) highlights each hop with its live median seconds.
3. **Fast or safe.** A small interactive: order size vs solver bond. Under the bond → FAST (attested now, bond
   locked for the window); over → SAFE (waits the window). Uses the real rule and the deployed window value.
4. **What you trust.** The four trust assumptions and three non-trusts, compact, linking to SPEC §9.
5. **Live.** The latest orders from chain (same feed as the app), each expandable to its transactions.
6. **Footer.** Verified contract addresses per chain, GitHub, spec, latency report.

### App (`/app`)

Header: wallet button (custom menu over wagmi connectors), network chip, tUSD + ETH balances on both chains.

- **Send** (default tab). Route toggle (Base → Unichain / Unichain → Base), amount, expected receive (0.1% spread),
  expiry. Primary button walks the state machine: *Get test tUSD* (mint) → *Approve* → *Open order*; with
  `wallet_sendCalls` support, approve + open is one confirmation. After opening, the order becomes a **live
  tracker**: five steps with timestamps, per-leg seconds, explorer links, FAST/SAFE badge, and a final "solver paid"
  state. Expired + unfilled → "Refund" button (or shows the auto-refund when it lands).
- **Solve.** Bond panel per origin chain: bond, locked, withdrawing, free (from Reactive's mirror); deposit, request
  withdrawal, withdraw (enabled when `WithdrawApproved` is seen). "Open orders" list: fill on destination (switches
  chain), then finalise on origin after attestation.
- **Activity.** The dashboard: all orders, leg timelines, chain/cron status. "My orders" filter when connected.

Every action: disabled with a reason when not possible (wrong chain → "Switch to Unichain Sepolia", no funds →
"Get test tUSD"), pending state with the tx link, success/failure toast, and the UI updates from chain reads, not
optimistic guesses.

### Solver bot (`pnpm solver`)

Polls both escrows for `Open` with `inputOracle` = our oracle and a single output naming Snapback on a registered
settler; skips orders whose output exceeds its inventory or are past `fillDeadline`; fills on the destination;
waits for `SnapAttested`; calls `finalise`. Keeps a bond on both origins topped up. Logs one line per order with
seconds per leg. Network via `SNAPBACK_NETWORK`; key via `SOLVER_PRIVATE_KEY` (testnet) or anvil account 2 (local).
Fill delay configurable (default 0) so FAST vs SAFE and "fill it yourself" can be demoed.

### Testing

- Unit: order-tracker state derivation, amount/notional maths, connector selection (Vitest).
- End to end on the local devnet with the dev wallet, driven headlessly: mint → approve → open → bot fills → tracker
  reaches "paid"; refund path; bond deposit/withdraw path; manual fill path with the bot paused.
- Visual: screenshots at 390 / 768 / 1280 / 1600 px, light and dark; reduced-motion check.

## Calls made while writing this (check these)

- **Gas for visitors.** On testnet the visitor needs a little Base Sepolia and Unichain Sepolia ETH; the app detects
  a zero balance and links official faucets instead of failing on the first transaction.
- **Unknown chains in the wallet.** Switching uses wagmi's `switchChain`, which asks the wallet to add Unichain
  Sepolia if missing.
- **Smart-wallet chain coverage.** Coinbase Smart Wallet may not support Unichain Sepolia. The builder checks this;
  if it doesn't, that wallet is offered only for the Base Sepolia origin route, with a one-line explanation, rather
  than failing mid-flow.
- **Theme.** Follows the system setting, with a manual light/dark toggle in the header.

## Left to the builder

Component breakdown, file layout inside `web/`, exact animation timings, copy wording within the tone above,
polling intervals, how the dev wallet is implemented (wagmi mock connector or a local private-key connector).

## Open questions for the owner

1. WalletConnect needs a free project id from cloud.reown.com. Without it the app ships with injected wallets and
   Coinbase Smart Wallet only. Provide one now, later, or skip?
