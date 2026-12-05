# Snapback — Technical Specification

> **Working name.** Snapback: solver capital snaps back in seconds.
> **One-liner.** A Reactive Network settlement oracle for the Open Intents Framework (OIF) that repays cross-chain intent solvers in ~seconds instead of ~16 minutes to 2 hours, with a bonded fast tier that makes the finality trade-off explicit, and zero-touch refunds.
> **Track.** Reactive Omni Buildathon — *Every Second Counts* (Lasna + Unichain Sepolia + Base Sepolia).
> **Status.** P0–P2 implemented and unit-tested (54 tests incl. S6 fuzz). Testnet deployment pending funding. Items marked **[VERIFY]** must be confirmed against source/testnet before implementation.

---

## 1. Problem

Intent-based bridges (Across, deBridge DLN, Mayan Swift, UniswapX cross-chain, Relay, LI.FI Intents) work the same way: a user locks funds on the origin chain, a **solver fills the user on the destination chain from its own inventory**, and the solver is **repaid later** once the origin chain learns the fill happened. Speed for the user is solved. Speed for the solver is not:

| Protocol | How origin learns of the fill | Solver repayment wait |
|---|---|---|
| Across | UMA optimistic oracle, batched bundles | ~2 h (theoretical, dispute window) |
| deBridge DLN | deBridge messaging | median **989 s** (measured) |
| Mayan Swift | Wormhole Guardian messages | median **1,281 s** (measured) |
| Polymer (OIF oracle) | m-of-n signed attestation, solver must pull + submit proof | seconds on fast-finality chains |
| Relay | dedicated chain + oracle signers, batched claims | near real-time, trusted signer set |

Measured medians: Augusto et al., *Exploiting Liquidity Exhaustion Attacks in Intent-Based Cross-Chain Bridges* (arXiv 2602.17805), 3.5M intents / $9.24B, Jun–Nov 2025.

Consequences of slow repayment:
1. **Capital cost.** Solvers act as short-term lenders and price the wait into every quote (Paradigm, *Across Prime*; Eco, *Solver Economics*).
2. **Attack surface.** The same paper shows *liquidity exhaustion*: flood solvers with large intents while their capital is locked in the repayment window; 210 historical instances on deBridge, 80.5% profitable. Their proposed mitigations: **accelerated/conditional refunds, liquidity-aware rate limiting, automated rebalancing.**
3. **Unspecified trust.** ERC-7683 deliberately does not standardise settlement. Reactive's own post *Intents, Solvers, and Borrowed Certainty* frames the open question: *whose finality are you trusting?*

## 2. Solution overview

Snapback is a **new OIF oracle backend** whose "messaging layer" is a Reactive contract on Lasna.

```
 ORIGIN (Base Sepolia)                 REACTIVE (Lasna, ~1s, instant finality)          DESTINATION (Unichain Sepolia)
 ┌──────────────────────┐              ┌───────────────────────────────────┐            ┌──────────────────────┐
 │ InputSettlerEscrow   │──Open──────▶│                                   │            │ OutputSettlerSimple  │
 │ (OIF, unmodified)    │──Finalised─▶│      SnapbackReactive             │◀─OutputFilled── (OIF, unmodified)  │
 │                      │──Refunded──▶│  · joins Open ⨝ OutputFilled     │            └──────────────────────┘
 │ SnapbackOracle       │◀─attest()───│  · recomputes OIF payload hash    │                     ▲
 │ (IInputOracle +      │◀─refund()───│  · fast/safe tier risk policy     │                     │ fill()
 │  AbstractCallback)   │◀─approveWd()│  · exposure & bond accounting     │                  Solver
 │ SolverBondVault      │──Bond evts─▶│  · Cron10: queues, maturity, refunds│
 └──────────────────────┘              └───────────────────────────────────┘
          ▲ finalise()  ← solver is paid as soon as attest() lands
```

Everything is symmetric: Unichain Sepolia can equally be the origin and Base Sepolia the destination. Both directions are deployed.

**Why Reactive does real work here (judging: Integration):**
- It is the *only* component that sees both chains: it joins an origin `Open` event with a destination `OutputFilled` event by `orderId` to learn the payout at risk.
- It runs a stateful risk policy (bonds, exposure, maturity windows) driven by events from three sources: origin escrow, origin bond vault, destination settler, plus its own cron.
- It pushes results via callbacks: attestations, automatic refunds, bond-withdrawal approvals. No off-chain relayer, no proof fetching.

## 3. Goals and non-goals

**Goals**
- G1. OIF-compatible: unmodified `InputSettlerEscrow` / `OutputSettlerSimple`; the oracle implements `IInputOracle`, so existing OIF/LI.FI solvers need only whitelist it.
- G2. Fill → attestation on origin in single-digit seconds; measured and published (median, p95) over ≥50 orders per direction.
- G3. Explicit finality policy: instant attestation only within a solver's bond; larger fills wait a configurable safety window.
- G4. Zero-touch refunds for expired, unfilled orders.
- G5. Both directions Base Sepolia ⇄ Unichain Sepolia.

**Non-goals (v1)**
- Trust-minimised (proof-based) settlement. Trust = Reactive validator set + Reactive Signer, stated openly.
- Multi-output orders in the fast tier (they go through the safe tier).
- Mainnet deployment (testnet only; mainnet destination liveness unconfirmed by organizers).
- Permissionless, proof-based slashing (v1 slashing is guardian-gated; see §9).

## 4. Networks and constants

| Item | Value |
|---|---|
| Reactive Lasna chain id | `5318007` |
| Lasna RPC | `https://lasna-rpc.rnk.dev/` |
| Reactive system contract | `0x8888888888888888888888888888888888888888` |
| Legacy system (cron source) | `0x0000000000000000000000000000000000fffFfF` |
| Cron10 topic0 (~10 s) | `0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687` |
| Cron100 topic0 (~2 min) | `0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70` |
| Base Sepolia chain id / callback proxy | `84532` / `0x476F44b11F5C942c58f4c8E3d0300E5710743585` |
| Unichain Sepolia chain id / callback proxy | `1301` / `0x775c9B990ADe401060B78D0e98684eEf8d2466C1` |
| Solidity | `0.8.29` for all contracts (OIF requires `^0.8.26`) |

Event topic0 values are computed in code from canonical signatures (§6.4), never hard-coded by hand.

## 5. Repository layout

```
reactive/
├── docs/SPEC.md                    ← this file
├── contracts/                      ← Foundry project
│   ├── foundry.toml                (solc 0.8.29, via_ir as needed)
│   ├── lib/
│   │   ├── oif-contracts/          (git submodule, pinned commit)
│   │   ├── reactive-lib-omni/      (git submodule)
│   │   └── openzeppelin-contracts/
│   ├── src/
│   │   ├── origin/
│   │   │   ├── SnapbackOracle.sol      (IInputOracle + AbstractCallback, per origin chain)
│   │   │   └── SolverBondVault.sol     (bonds, two-step withdraw)
│   │   ├── reactive/
│   │   │   ├── SnapbackReactive.sol    (the Lasna brain)
│   │   │   └── lib/ExposureLib.sol, QueueLib.sol
│   │   ├── shared/Types.sol, Events.sol
│   │   └── mocks/TestUSDC.sol
│   ├── test/                       (unit + fork tests, §11)
│   └── script/                     (Deploy*.s.sol, Configure*.s.sol)
├── solver/                         ← reference solver bot (TypeScript, viem)
├── harness/                        ← latency measurement + load generator (TypeScript)
└── web/                            ← site + wallet app (Next.js, wagmi); see docs/superpowers/specs/2026-12-02-web-app-design.md
```

Remappings: `@reactive/=lib/reactive-lib-omni/`, `oif/=lib/oif-contracts/src/`, `@openzeppelin/=lib/openzeppelin-contracts/`.

## 6. OIF integration details (verified against `openintentsframework/oif-contracts@main`)

### 6.1 Types
```solidity
struct MandateOutput {
    bytes32 oracle;      // identifier of the oracle on the output chain  → we set = SNAPBACK_ID
    bytes32 settler;     // output settler address (bytes32)
    uint256 chainId;     // output chain id
    bytes32 token;
    uint256 amount;
    bytes32 recipient;
    bytes   callbackData;
    bytes   context;     // order type: limit / dutch / exclusive...
}

struct StandardOrder {
    address user;
    uint256 nonce;
    uint256 originChainId;
    uint32  expires;
    uint32  fillDeadline;
    address inputOracle;        // → SnapbackOracle on the origin chain
    uint256[2][] inputs;        // [tokenId, amount]; tokenId = uint256(uint160(token)) for ERC20 [VERIFY]
    MandateOutput[] outputs;
}
```

### 6.2 What `finalise()` checks
`InputSettlerBase._validateFills` builds a proof series and calls
`IInputOracle(order.inputOracle).efficientRequireProven(proofSeries)`, one 128-byte chunk per output:

| chunk field | value used |
|---|---|
| `remoteChainId` | `output.chainId` |
| `remoteOracle` | `output.oracle` |
| `application` | `output.settler` |
| `dataHash` | `_proofPayloadHash(orderId, solver, timestamp, output)` |

`_proofPayloadHash` = `keccak256(MandateOutputEncodingLib.encodeFillDescription(solver, orderId, timestamp, output))` **[VERIFY exact body in InputSettlerBase]**, i.e. the same hash `OutputSettlerBase` computes on fill:

```
FillDescription = abi.encodePacked(
  solver (32) ‖ orderId (32) ‖ timestamp (uint32, 4) ‖
  token (32) ‖ amount (32) ‖ recipient (32) ‖
  uint16(callbackData.length) ‖ callbackData ‖ uint16(context.length) ‖ context)
```
Note: `amount` is `output.amount` (the mandate), **not** `finalAmount`.

### 6.3 The destination event we consume
```solidity
event OutputFilled(bytes32 indexed orderId, bytes32 solver, uint32 timestamp, MandateOutput output, uint256 finalAmount);
// log.topic1 = orderId; log.data = abi.encode(solver, timestamp, output, finalAmount)
```

### 6.4 Origin events we consume
```solidity
event Open(bytes32 indexed orderId, StandardOrder order);                 // InputSettlerEscrow
event Finalised(bytes32 indexed orderId, bytes32 solver, bytes32 destination);
event Refunded(bytes32 indexed orderId);
```
Canonical signatures (topic0 = keccak256 of these):
```
OutputFilled(bytes32,bytes32,uint32,(bytes32,bytes32,uint256,bytes32,uint256,bytes32,bytes,bytes),uint256)
Open(bytes32,(address,uint256,uint256,uint32,uint32,address,uint256[2][],(bytes32,bytes32,uint256,bytes32,uint256,bytes32,bytes,bytes)[]))
Finalised(bytes32,bytes32,bytes32)
Refunded(bytes32)
```

### 6.5 Order conventions for Snapback orders
- `order.inputOracle = SnapbackOracle` on the origin chain.
- `output.oracle = SNAPBACK_ID = bytes32(uint256(uint160(address(SnapbackReactive))))`.
- `output.settler = OutputSettlerSimple` on the destination chain.
- Fast tier requires `outputs.length == 1` and the input token registered with a risk weight.

## 7. Contracts

### 7.1 `SnapbackOracle` (origin chains: Base Sepolia and Unichain Sepolia)

Inherits OIF `BaseInputOracle` (gives `isProven`, `efficientRequireProven`, the `_attestations` mapping, `OutputProven` event) and Reactive `AbstractCallback`.

```solidity
contract SnapbackOracle is BaseInputOracle, AbstractCallback {
    bytes32 public immutable SNAPBACK_ID;          // = reactive contract id
    address public immutable ESCROW;               // OIF InputSettlerEscrow on this chain
    address public immutable BOND_VAULT;

    constructor(IPayable proxy, address reactive, address escrow, address vault)
        payable AbstractCallback(proxy, reactive) { ... }

    /// Callback: mark one output fill as proven.
    function attest(address rvm, uint256 remoteChainId, bytes32 remoteOracle,
                    bytes32 application, bytes32 dataHash, bytes32 orderId, uint8 tier)
        external onlyServiceProvider onlyCallbackSender(rvm)
    {
        require(remoteOracle == SNAPBACK_ID);
        _attestations[remoteChainId][remoteOracle][application][dataHash] = true;   // idempotent
        emit OutputProven(remoteChainId, remoteOracle, application, dataHash);
        emit SnapAttested(orderId, dataHash, tier, block.timestamp);             // for the harness
    }

    /// Callback: refund an expired, unfinalised order (escrow.refund is permissionless after expiry).
    function refund(address rvm, StandardOrder calldata order)
        external onlyServiceProvider onlyCallbackSender(rvm)
    {
        try IInputSettlerEscrow(ESCROW).refund(order) { emit AutoRefunded(...); }
        catch { emit AutoRefundSkipped(...); }   // already finalised/refunded: don't burn the callback
    }

    /// Callback: allow a solver's pending bond withdrawal once its exposure has matured.
    function approveWithdraw(address rvm, bytes32 solver, uint64 requestId)
        external onlyServiceProvider onlyCallbackSender(rvm)
    { ISolverBondVault(BOND_VAULT).approveWithdraw(solver, requestId); }

    function coverDebt() external { _coverDebt(); }
}
```
Funding: holds native ETH to pay callback fees (billed by the proxy to the recipient). A contract in debt receives no callbacks, so the web app's Activity tab shows its balance.

### 7.2 `SolverBondVault` (origin chains)

Bonds are held on the chain where the user is paid out, because that is where a wrongly attested fill costs someone money.

```solidity
event BondChanged(bytes32 indexed solver, uint256 newBond);                       // topic1 = solver
event WithdrawRequested(bytes32 indexed solver, uint64 indexed requestId, uint256 amount);
event WithdrawApproved(bytes32 indexed solver, uint64 indexed requestId);
event Slashed(bytes32 indexed solver, uint256 amount, address to, bytes32 evidence);

function deposit(uint256 amount) external;                       // bond token = TestUSDC in v1
function requestWithdraw(uint256 amount) external returns (uint64 id);
function approveWithdraw(bytes32 solver, uint64 id) external;    // only SnapbackOracle
function withdraw(uint64 id) external;                           // after approval
function slash(bytes32 solver, uint256 amount, address to, bytes32 evidence) external; // only GUARDIAN (v1)
```
Requesting a withdrawal immediately lowers the solver's credit on Reactive (the event arrives within ~1 loop), so no new fast attestations are issued against capital that is leaving.

### 7.3 `SnapbackReactive` (Lasna)

**Configuration (owner-only, set after deployment):**
```solidity
struct Origin { address escrow; address oracle; address vault; uint64 cbGas; }
mapping(uint256 chainId => Origin) origins;                  // Base Sepolia, Unichain Sepolia
mapping(uint256 chainId => mapping(address => bool)) isOutputSettler;
mapping(uint256 chainId => uint32) safetyWindow;             // per destination chain, default 120 s [tune]
mapping(uint256 originChainId => mapping(uint256 tokenId => uint256)) riskWeightBps; // 0 = not fast-eligible
```

**State:**
```solidity
enum OStatus { None, Open, Attested, Closed }
struct OrderInfo {
    uint256 originChainId; uint32 expires; OStatus status;
    uint256 notional;            // Σ inputs × riskWeight, in bond-token units
    bytes   encoded;             // abi.encode(StandardOrder) — needed for auto-refund callbacks
}
mapping(bytes32 orderId => OrderInfo) orders;

mapping(uint256 origin => mapping(bytes32 solver => uint256)) bond;       // mirror of vault
mapping(uint256 origin => mapping(bytes32 solver => uint256)) exposure;   // fast-attested, not yet matured
// queues (bounded, swap-and-pop):
PendingSafe[]   safeQueue;     // {orderId, originChainId, remoteChainId, application, dataHash, releaseAt}
Maturity[]      maturities;    // {origin, solver, notional, matureAt}
RefundCheck[]   refundQueue;   // {orderId, expires}
PendingWd[]     withdrawQueue; // {origin, solver, requestId, amount}
```

**Subscriptions (constructor + `configure()`):**

| chain | contract | topic0 | purpose |
|---|---|---|---|
| each origin | InputSettlerEscrow | `Open` | record order, notional, expiry |
| each origin | InputSettlerEscrow | `Finalised`, `Refunded` | close order, stop refund timer |
| each origin | SolverBondVault | `BondChanged`, `WithdrawRequested` | credit accounting |
| each destination | OutputSettlerSimple | `OutputFilled` | trigger attestation |
| Lasna | legacy system `0x…fffFfF` | `Cron10` | **subscribed only while any queue is non-empty** (sub/unsub from inside `react()` to avoid paying for idle ticks) |

**`react()` dispatch:**
```solidity
function react(LogRecord memory log_) external onlySystem {
    bytes32 t = bytes32(log_.topic0);
    if      (t == OUTPUT_FILLED) _onFilled(log_);
    else if (t == OPEN)          _onOpen(log_);
    else if (t == FINALISED || t == REFUNDED) _onClosed(log_);
    else if (t == BOND_CHANGED)  _onBond(log_);
    else if (t == WD_REQUESTED)  _onWithdrawRequested(log_);
    else if (t == CRON10)        _onTick();
    // unknown → fall through silently (reverting still bills gas)
    _syncCronSubscription();
}
```

**`_onFilled` (core path):**
```
1. require isOutputSettler[log.chainId][log.contractAddress]         else return
2. orderId = log.topic1
   (solver, ts, out, ) = abi.decode(log.data, (bytes32, uint32, MandateOutput, uint256))
3. require out.chainId == log.chainId
           && out.settler == bytes32(log.contractAddress)
           && out.oracle  == SNAPBACK_ID                                 else return
4. dataHash = keccak256(encodeFillDescriptionMemory(solver, orderId, ts, out))
5. o = orders[orderId]
   if o.status != Open                → SAFE  (unknown/multi-output/already handled)
   if riskWeight == 0 || multi-output → SAFE
   avail = bond[o.origin][solver] - exposure[o.origin][solver]
   if o.notional <= avail             → FAST
   else                               → SAFE
6. FAST: exposure += notional; maturities.push(matureAt = now + safetyWindow[out.chainId]);
         _attest(o.origin, out.chainId, out.settler, dataHash, orderId, TIER_FAST)
   SAFE: safeQueue.push(releaseAt = now + safetyWindow[out.chainId])
7. o.status = Attested (FAST) / stays Open until released (SAFE)
```

**`_onTick` (Cron10, bounded work per tick, e.g. ≤ 8 items per queue):**
- release due `safeQueue` items → `_attest(..., TIER_SAFE)`;
- mature due `maturities` → `exposure -= notional`;
- due `refundQueue` items (`now > expires`, status still Open/Attested-but-unfinalised) → `refund` callback with `o.encoded`;
- `withdrawQueue`: if `exposure[origin][solver] <= bond - amount` → `approveWithdraw` callback.

**`_attest` → callback:**
```solidity
SYSTEM.requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0({
    chainId:   originChainId,
    recipient: origins[originChainId].oracle,
    gasLimit:  origins[originChainId].cbGas,                 // start 300_000, tune from receipts
    payload:   abi.encodeWithSelector(SnapbackOracle.attest.selector,
                 address(0),                                  // reserved: overwritten with this contract
                 remoteChainId, SNAPBACK_ID, application, dataHash, orderId, tier)
}));
```

**`_onOpen`:** decode `StandardOrder` from `log.data`; ignore unless `order.inputOracle == origins[log.chainId].oracle` (only our orders); compute `notional = Σ amount_i × riskWeightBps_i / 10_000`; store `encoded`; push `refundQueue{expires}`.

**Ordering edge case:** an `OutputFilled` can, in theory, be processed before its `Open`. It then takes the SAFE path, which never needs the origin data, so correctness holds; only the fast-tier speed is lost.

## 8. End-to-end flows

**8.1 Happy path (fast tier), Base → Unichain**
1. User `open()`s on Base escrow (TestUSDC in, oracle = SnapbackOracle@Base, output on Unichain with `oracle = SNAPBACK_ID`). → `Open`
2. Reactive `_onOpen` records the order (Lasna tx #1).
3. Solver bot sees `Open`, calls `OutputSettlerSimple.fill()` on Unichain. → `OutputFilled`
4. Reactive `_onFilled` → FAST → requests callback (Lasna tx #2).
5. Proxy delivers `SnapbackOracle.attest()` on Base. → `OutputProven`, `SnapAttested`
6. Solver bot sees `SnapAttested`, calls `escrow.finalise()` → paid. → `Finalised`
7. Reactive `_onClosed`; after the safety window, exposure matures via Cron10.

**8.2 Safe tier:** same, but step 4 enqueues; a Cron10 tick after `safetyWindow` sends the attestation.

**8.3 Auto-refund:** no fill by `expires` → Cron100 → `refund` callback → escrow returns funds to `order.user`. The user does nothing.
- *Policy:* only orders Reactive never saw filled are auto-refunded. A filled-but-unfinalised order keeps plain OIF semantics (`finalise` still works after expiry), so the automation never takes a payout from a solver that delivered.
- *Scheduling:* each order is pushed once into a 60 s bucket keyed by `expires + refundGrace` (30 s, absorbs clock skew). A Cron100 subscription (only while refunds are pending) processes buckets that have fully elapsed, so every item is due; ≤ `MAX_BUCKET_SCAN` empty buckets are skipped per tick, and the cursor jumps when nothing is pending. Worst-case delay at normal cadence: grace + 60 s + one Cron100 interval.
- *Cost:* the encoded order is stored from `Open` until close/refund (needed for refund calldata), which makes `react(Open)` ≈ 0.86 M gas in tests. `setRefundParams(false, …)` disables it.
- *Size:* `optimizer_runs = 200` keeps `SnapbackReactive` at 19.0 KB (limit 24 KB).

**8.4 Bond withdrawal:** `requestWithdraw` → Reactive lowers credit at once → when exposure allows, `approveWithdraw` callback → solver `withdraw()`.

**8.5 Reverse direction:** identical with chains swapped (separate SnapbackOracle and vault on Unichain).

## 9. Security model and threat analysis

**Trust assumptions (stated in README and demo):**
- T1. Reactive Network (validator set + Reactive Signer + callback proxies) correctly delivers logs and callbacks. Same category as Relay's oracle signers or Polymer's m-of-n attestors; **not trustless**.
- T2. **Origin finality.** Reactive treats an observed log as canonical even if its chain later reorgs. If a destination fill is reorged away after a FAST attestation, the user's input was paid out for nothing. Mitigations: FAST is capped by the solver's bond; exposure stays locked for `safetyWindow` (≥ the time for the L2 batch to reach L1, tuned per chain); the v1 guardian can slash the bond to make the user whole.
- T3. v1 slashing is guardian-gated (multisig) on off-chain evidence. Roadmap: proof-based disputes (storage proof that `fillRecord[orderId]` is unset after the window).

**Checks that must hold (each has a unit test):**
| # | Invariant / check |
|---|---|
| S1 | `react()` only from `SYSTEM` (`onlySystem`) |
| S2 | Callbacks accepted only from the proxy **and** with injected sender == SnapbackReactive |
| S3 | `OutputFilled` accepted only from registered settlers; `out.chainId == log.chainId`; `out.settler == log.contractAddress` |
| S4 | Only `out.oracle == SNAPBACK_ID` outputs are attested (others belong to other oracles) |
| S5 | Recomputed `dataHash` equals OIF's `_proofPayloadHash` for the same inputs (differential test vs OIF lib) |
| S6 | `Σ exposure[origin][solver] ≤ bond[origin][solver]` at all times for FAST |
| S7 | Withdrawal reduces credit before approval; never approved while it would break S6 |
| S8 | Attestation is idempotent; duplicate events cause no double exposure (`orders.status` guard) |
| S9 | Refund callback cannot revert the oracle (try/catch); never refunds a finalised order (escrow enforces too) |
| S10 | Queue processing is bounded per tick (no gas-limit DoS) |
| S11 | A fill advances a known order only if its output hashes to one the order's `Open` listed; each output counts once. Blocks front-running a real order id with a cheap bogus output, which would otherwise mark the order settling and get the real fill dropped as a duplicate (found in the P3 review; `SnapbackGriefing.t.sol`) |
| S12 | A fill for an order whose `Open` is not yet seen is held for the safety window and attested only if the `Open` has arrived by then with that output; otherwise it is dropped (`Unmatched`). Fills under made-up order ids therefore cost no origin callback. When the `Open` arrives while such a fill is held, it is upgraded to FAST immediately if the solver's bond covers it (fast solvers can fill within a second of `Open`, and Reactive may see the destination log first). Replaces the earlier "attest SAFE to a default origin" rule |

**Liveness:** if Reactive or the oracle's ETH balance stalls, orders can still `refund()` after expiry through OIF's permissionless path. Stretch: `AnyOfOracle` (Snapback OR Polymer) so settlement never depends on one network.

**Economics:** Reactive gas for each event and tick is paid in lREACT by SnapbackReactive. Callback gas is paid in ETH by SnapbackOracle. v1 is protocol-funded; v2 adds a flat per-attestation fee deducted from the solver's payout via a fee recipient on finalise.

## 10. Latency measurement (the track's core requirement)

**Legs (all wall-clock ms from WebSocket observation, cross-checked with block timestamps):**

| Leg | From → To |
|---|---|
| L0 user wait | `Open` included (origin) → `OutputFilled` included (dest) |
| **L1 observe** | `OutputFilled` included → Lasna `react()` tx included |
| **L2 deliver** | Lasna tx included → `SnapAttested` included (origin) |
| **FULL loop** | `OutputFilled` → `SnapAttested`  ← headline number |
| Capital turnaround | `OutputFilled` → `Finalised` (solver has its funds back) |

**Method:** `harness/` polls all three chains every 200 ms (public RPCs offer no reliable WS), records first-seen time for each log keyed by `orderId`, and fetches block timestamps for each tx. It runs N ≥ 50 orders per direction (mixed FAST/SAFE), exports CSV/JSON, and reports median / p95 / max. Base Sepolia has 200 ms blocks, so all timers in contracts use `block.timestamp`, never block counts (organizer rule). Block timestamp granularity on Base Sepolia is **[VERIFY]**, which is why wall-clock observation is the primary source.

**Report format:** a table next to the published medians (989 s deBridge, 1,281 s Mayan, ~7,200 s Across), plus a capital-reuse figure: fills per hour one dollar of solver inventory can support = 3600 / turnaround.

## 11. Testing

**Unit (Foundry):**
- Mock `SYSTEM` at `0x8888…8888` via `vm.etch` (records `subscribe` and `requestCallbackV_1_0` calls); call `react()` with `vm.prank(SYSTEM)` and synthetic `LogRecord`s.
- Mock callback proxy: `vm.prank(proxy)` with the first arg = reactive address; negative tests for S2.
- Differential test S5: build orders with OIF types, fill via real `OutputSettlerSimple` in a local test, capture the `OutputFilled` log, feed it to `SnapbackReactive`, then assert the attested key makes the real `InputSettlerEscrow.finalise()` succeed.
- Fuzz: random bond, exposure, notional sequences hold S6 and S7.
- Queue bounds: 500 queued items processed over many ticks without exceeding per-tick limits.

**Integration (testnets):** scripted scenarios, each producing tx hashes for the submission:
1. FAST Base→Unichain; 2. FAST Unichain→Base; 3. SAFE (notional > bond); 4. auto-refund; 5. bond withdraw request → approval; 6. foreign-oracle fill ignored (S4).

Use Reactive MCP (`https://mcp.rnk.dev/mcp`) to diagnose missed reactions.

## 12. Off-chain components

**`solver/` (reference solver, TypeScript + viem):** watches `Open` on both origins; checks profitability (static spread); calls `fill()` on the destination; waits for `SnapAttested` and calls `finalise()`; logs P&L and capital turnaround. Swappable for the OIF reference solver as a stretch.

**`harness/`:** load generator (opens orders at a configurable rate and size mix) plus the latency recorder (§10).

**`web/`** (superseded the read-only `dashboard/`; design in `docs/superpowers/specs/2026-12-02-web-app-design.md`): live order list with a per-leg timeline bar, FAST/SAFE badge, solver bond vs exposure gauges, oracle ETH and reactive lREACT balances, and a comparison chart against deBridge, Mayan and Across medians. Read-only; reads chain logs directly.

## 13. Deployment sequence

Callback recipients store the reactive address immutably, so the reactive contract is deployed first.

1. Deploy `TestUSDC` on Base Sepolia and Unichain Sepolia; mint to the user and solver wallets.
2. Deploy OIF `InputSettlerEscrow` and `OutputSettlerSimple` on both chains (from the pinned submodule).
3. Deploy `SnapbackReactive` on Lasna (funded with lREACT).
4. On each origin, deploy `SolverBondVault`, then `SnapbackOracle(proxy, reactive, escrow, vault)` funded with ETH; set the vault's oracle.
5. `SnapbackReactive.configure()`: register origins, settlers, safety windows and risk weights, which also performs the subscriptions.
6. Solver deposits a bond on each origin; confirm `BondChanged` was mirrored on Lasna.
7. Verify all contracts (Sourcify for Lasna, explorers for Base and Unichain); record addresses in `deployments/testnet.json`.

## 14. Build phases

| Phase | Scope | Exit criterion |
|---|---|---|
| P0 Spike ✅ code | Minimal reactive contract: `OutputFilled` → `attest` callback, single direction, no tiers | One real loop on testnets; `finalise()` succeeds using the Snapback attestation |
| P1 Core ✅ code | Order join (`Open`), FAST/SAFE tiers, bonds and exposure, Cron10 sync, both directions | Unit tests S1–S10 pass; integration scenarios 1–3 and 6 produce tx hashes |
| P2 Lifecycle ✅ code | Auto-refunds, withdrawal approvals | Scenarios 4–5 pass |
| P3 Evidence ✅ tooling | Harness (`--safe-every` mixed tiers), `pnpm report`, web app + reference solver, README trust model, local devnet + Reactive emulator. **Remaining:** the ≥50-order testnet runs | Latency table published |
| P4 Stretch | `AnyOfOracle` (Snapback ‖ Polymer); liquidity-aware route guard; Mayan-style 3 s solver auction hosted on Lasna; ERC-7683 resolver reporting `estimatedDelaySeconds` | — |

## 15. Submission checklist (maps to judging)

- **Execution:** tx hashes for each scenario (origin `Open` → dest `OutputFilled` → Lasna `react` → origin `SnapAttested` → `Finalised`); deployed addresses.
- **Integration:** README section "What Reactive does here" (§2 bullets) and the event/callback table.
- **Usefulness:** the problem data (§1), a capital-reuse figure, and the liquidity-exhaustion mitigation story.
- **Craft:** tests and coverage, architecture diagram, trust model (§9), a reproducible `make demo`, demo video under 3 minutes.

## 16. Open questions

1. ~~Confirm `_proofPayloadHash` body and the ERC-20 `tokenId` encoding~~ **Resolved:** `_proofPayloadHash = keccak256(encodeFillDescription(solver, orderId, timestamp, output))`; inputs use `uint256(uint160(token))`. Proven end-to-end by `test_fullLoop_solverPaid`. Lasna accepts Cancun opcodes (MCOPY/TSTORE probe), so `evm_version = cancun` stays. Canonical OIF settlers exist on Base Sepolia (`0x1CC9…d0a8` escrow, `0x5260…2e10` output settler) but not on Unichain Sepolia, where we deploy from the pinned submodule. Note `_fill` requires `output.oracle` to be a clean 20-byte address, which `SNAPBACK_ID` satisfies.
2. Safety-window defaults per chain: measure the time from an L2 tx to its batch landing on Sepolia L1 for both chains.
3. Exact callback gas for `attest`, `refund` and `approveWithdraw`; tune from receipts.
4. Organizer Q&A is unanswered on multi-track entries and mainnet destinations; neither is needed for v1.

## 17. References

- arXiv 2602.17805 — Liquidity Exhaustion Attacks in Intent-Based Cross-Chain Bridges
- Paradigm — Across Prime (escrowed vs bonded models)
- ERC-7683 (resolver-centric redesign) — eips.ethereum.org/EIPS/eip-7683
- OIF contracts — github.com/openintentsframework/oif-contracts (IInputOracle, BaseInputOracle, InputSettlerBase, OutputSettlerBase, MandateOutputEncodingLib)
- LI.FI Intents oracle systems — docs.li.fi/lifi-intents/architecture/oracle-systems
- Relay protocol — docs.relay.link/references/protocol/overview
- Wormhole Settlement / Mayan Swift architecture — wormhole.com/docs/products/settlement
- Polymer Prove API — docs.polymerlabs.org
- Reactive docs — dev.reactive.network (reactive-contracts, callback-contracts, origins-and-destinations)
- Reactive blog — Intents, Solvers, and Borrowed Certainty; Reactive Circuit; Omni Buildathon announcement
