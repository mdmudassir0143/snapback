// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { AbstractReactive } from "@reactive/src/base/AbstractReactive.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";

import { MandateOutput } from "oif/input/types/MandateOutputType.sol";
import { StandardOrder } from "oif/input/types/StandardOrderType.sol";
import { MandateOutputEncodingLib } from "oif/libs/MandateOutputEncodingLib.sol";

import { SnapbackOracle } from "../origin/SnapbackOracle.sol";

/// @title SnapbackReactive
/// @notice Reactive Network settlement brain for OIF intents (docs/SPEC.md §7.3).
///  - Tracks orders from origin `Open` events (payout at risk, eligibility).
///  - Mirrors solver bonds from origin `SolverBondVault` events.
///  - On destination `OutputFilled`: attests immediately (FAST) if the solver's free bond covers the payout,
///    otherwise queues the attestation until the destination chain's safety window has passed (SAFE).
///  - Cron10 drives three FIFO queues: SAFE releases, exposure maturity, bond-withdrawal approvals.
///  - Cron100 drives auto-refunds of expired orders that were never filled (time-bucketed, each order touched once).
///    Each cron subscription only exists while it has work.
contract SnapbackReactive is AbstractReactive {
    // ================================================================== errors

    error NotOwner();
    error ZeroAddress();
    error AlreadyRegistered();
    error NotRegistered();
    error InvalidWeight();

    // ================================================================== types

    enum IgnoreReason {
        None,
        UnknownRoute, // emitter is not a registered output settler on that chain
        Mismatch, // output.chainId / output.settler disagree with where the log came from
        ForeignOracle, // output.oracle is not Snapback
        Duplicate, // single-output order already settling
        Closed, // order already finalised or refunded
        WrongOutput, // output differs from every output the order asked for (e.g. a front-running bogus fill)
        Unmatched // fill for an order whose Open was still unseen (or lacked this output) when its window ended
    }

    enum QueueReason {
        None,
        InsufficientBond, // solver's free bond does not cover the payout
        NotFastEligible, // multi-output order or an input token without a risk weight
        UnknownOrder // the origin Open was not seen (or not ours); settle via the route's default origin
    }

    enum OrderStatus {
        None,
        Open,
        Settling,
        Closed
    }

    struct Origin {
        address escrow;
        address oracle;
        address vault;
        bool active;
    }

    struct Settler {
        uint64 defaultOrigin;
        bool active;
    }

    struct Order {
        uint64 originChainId;
        OrderStatus status;
        bool fastEligible;
        uint32 expires;
        uint128 notional; // payout at risk, in bond-token units after risk weights
    }

    struct BondMirror {
        uint128 bond;
        uint128 pending;
        uint64 seq;
    }

    struct SafeItem {
        bytes32 orderId;
        uint256 remoteChainId;
        bytes32 application;
        bytes32 dataHash;
        bytes32 solver;
        uint64 originChainId;
        uint64 releaseAt;
        uint32 fillTimestamp;
        /// @dev Set when the order's Open had not been seen at fill time; re-checked at release.
        bool unknownOrder;
        bytes32 outputHash;
    }

    struct MatureItem {
        bytes32 solver;
        uint64 originChainId;
        uint64 matureAt;
        uint128 notional;
    }

    struct WithdrawItem {
        bytes32 solver;
        uint64 originChainId;
        uint64 requestId;
    }

    // ================================================================== events

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event OriginRegistered(uint256 indexed chainId, address escrow, address oracle, address vault);
    event OriginRemoved(uint256 indexed chainId);
    event OutputSettlerSet(uint256 indexed destChainId, address indexed settler, uint256 defaultOrigin);
    event OutputSettlerRemoved(uint256 indexed destChainId, address indexed settler);
    event SafetyWindowSet(uint256 indexed destChainId, uint64 seconds_);
    event RiskWeightSet(uint256 indexed originChainId, address indexed token, uint256 bps);
    event ParamsSet(uint64 attestGas, uint64 approveGas, uint256 maxPerTick);

    event OrderTracked(bytes32 indexed orderId, uint256 indexed originChainId, uint256 notional, bool fastEligible);
    event OrderClosed(bytes32 indexed orderId, bool refunded);
    event FillIgnored(bytes32 indexed orderId, uint256 indexed destChainId, IgnoreReason reason);

    /// @notice An attestation callback was requested (FAST at fill time, SAFE when released from the queue).
    event AttestationRequested(
        bytes32 indexed orderId,
        uint256 indexed originChainId,
        uint256 indexed destChainId,
        bytes32 solver,
        uint32 fillTimestamp,
        bytes32 dataHash,
        uint8 tier
    );

    /// @notice A fill was recognised but its attestation waits for the safety window.
    event AttestationQueued(
        bytes32 indexed orderId,
        uint256 indexed originChainId,
        uint256 indexed destChainId,
        bytes32 solver,
        uint32 fillTimestamp,
        uint64 releaseAt,
        QueueReason reason
    );

    event BondMirrored(uint256 indexed originChainId, bytes32 indexed solver, uint256 bond, uint256 pending, uint64 seq);
    event ExposureChanged(uint256 indexed originChainId, bytes32 indexed solver, uint256 exposure);
    event WithdrawQueued(uint256 indexed originChainId, bytes32 indexed solver, uint64 indexed requestId);
    event WithdrawApprovalRequested(uint256 indexed originChainId, bytes32 indexed solver, uint64 indexed requestId);
    event CronSubscription(bool active);
    event RefundCronSubscription(bool active);
    event RefundParamsSet(bool enabled, uint64 grace, uint64 gasLimit);
    event RefundScheduled(bytes32 indexed orderId, uint64 refundAt);
    event RefundRequested(bytes32 indexed orderId, uint256 indexed originChainId);
    event RefundSkipped(bytes32 indexed orderId, OrderStatus status);

    // ================================================================== constants

    /// @notice OIF OutputSettlerBase.OutputFilled
    uint256 public constant OUTPUT_FILLED_TOPIC0 = uint256(
        keccak256(
            "OutputFilled(bytes32,bytes32,uint32,(bytes32,bytes32,uint256,bytes32,uint256,bytes32,bytes,bytes),uint256)"
        )
    );
    /// @notice OIF InputSettlerEscrow.Open
    uint256 public constant OPEN_TOPIC0 = uint256(
        keccak256(
            "Open(bytes32,(address,uint256,uint256,uint32,uint32,address,uint256[2][],(bytes32,bytes32,uint256,bytes32,uint256,bytes32,bytes,bytes)[]))"
        )
    );
    /// @notice OIF InputSettlerBase.Finalised
    uint256 public constant FINALISED_TOPIC0 = uint256(keccak256("Finalised(bytes32,bytes32,bytes32)"));
    /// @notice OIF InputSettlerEscrow.Refunded
    uint256 public constant REFUNDED_TOPIC0 = uint256(keccak256("Refunded(bytes32)"));
    /// @notice SolverBondVault.BondState
    uint256 public constant BOND_STATE_TOPIC0 = uint256(keccak256("BondState(bytes32,uint256,uint256,uint64)"));
    /// @notice SolverBondVault.WithdrawRequested
    uint256 public constant WITHDRAW_REQUESTED_TOPIC0 = uint256(keccak256("WithdrawRequested(bytes32,uint64,uint256)"));

    /// @notice Legacy system contract that emits protocol cron events on Reactive Network.
    address public constant LEGACY_SYSTEM = 0x0000000000000000000000000000000000fffFfF;
    /// @notice Cron10: every 10 blocks (~10 s).
    uint256 public constant CRON10_TOPIC0 = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    /// @notice Cron100: every 100 blocks (~2 min).
    uint256 public constant CRON100_TOPIC0 = 0xb49937fb8970e19fd46d48f7e3fb00d659deac0347f79cd7cb542f0fc1503c70;
    /// @notice Refund time-bucket width. Only fully elapsed buckets are processed, so every item in them is due.
    uint64 public constant REFUND_BUCKET = 60;
    /// @notice Max empty buckets skipped per refund tick (bounds gas after long idle periods).
    uint256 public constant MAX_BUCKET_SCAN = 64;

    uint8 public constant TIER_FAST = 1;
    uint8 public constant TIER_SAFE = 2;
    uint256 public constant BPS = 10_000;
    uint64 public constant DEFAULT_SAFETY_WINDOW = 120;

    // ================================================================== storage

    address public owner;

    /// @notice Identifier orders must use in `MandateOutput.oracle`.
    bytes32 public immutable SNAPBACK_ID;

    uint64 public attestGasLimit = 300_000;
    uint64 public approveGasLimit = 200_000;
    uint256 public maxPerTick = 16;
    bool public cronActive;

    bool public autoRefund = true;
    uint64 public refundGrace = 30; // seconds after `expires`, absorbs origin/Reactive clock skew
    uint64 public refundGasLimit = 500_000;
    bool public refundCronActive;

    mapping(uint256 chainId => Origin) public origins;
    mapping(uint256 destChainId => mapping(address settler => Settler)) public settlers;
    mapping(uint256 destChainId => uint64) public safetyWindowOf;
    mapping(uint256 originChainId => mapping(address token => uint256 bps)) public riskWeightBps;

    mapping(bytes32 orderId => Order) public orders;
    mapping(uint256 originChainId => mapping(bytes32 solver => BondMirror)) public bonds;
    mapping(uint256 originChainId => mapping(bytes32 solver => uint256)) public exposure;

    mapping(uint256 => SafeItem) internal _safeQ;
    uint256 public safeHead;
    uint256 public safeTail;
    mapping(uint256 => MatureItem) internal _matureQ;
    uint256 public matureHead;
    uint256 public matureTail;
    mapping(uint256 => WithdrawItem) internal _wdQ;
    uint256 public wdHead;
    uint256 public wdTail;

    /// @dev abi.encode(StandardOrder) as emitted in `Open`, kept until the order closes (needed for refund calldata).
    mapping(bytes32 orderId => bytes) internal _orderData;
    /// @dev keccak256(abi.encode(output)) of each Snapback output an order expects: 1 = expected, 2 = already filled.
    /// Without it, anyone could fill a cheap bogus output under a real order id first and make Reactive drop the
    /// real fill as a duplicate (OutputSettlerSimple accepts any output for any order id).
    mapping(bytes32 orderId => mapping(bytes32 outputHash => uint8)) internal _outputState;
    /// @dev SAFE-queue index + 1 of the first fill seen before its order's Open, so the Open can upgrade it to FAST.
    mapping(bytes32 orderId => uint256) internal _heldFill;
    mapping(uint64 bucket => bytes32[]) internal _refundBuckets;
    uint64 public refundBucketCursor;
    uint256 public refundIndexCursor;
    uint256 public pendingRefunds;

    // ================================================================== setup / admin

    constructor() payable {
        owner = msg.sender;
        SNAPBACK_ID = bytes32(uint256(uint160(address(this))));
        emit OwnershipTransferred(address(0), msg.sender);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function transferOwnership(address newOwner_) external onlyOwner {
        if (newOwner_ == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner_);
        owner = newOwner_;
    }

    /// @notice Register an origin chain: its OIF escrow, SnapbackOracle and SolverBondVault. Subscribes to the
    /// escrow's Open/Finalised/Refunded and the vault's BondState/WithdrawRequested events.
    function registerOrigin(uint256 chainId_, address escrow_, address oracle_, address vault_) external onlyOwner {
        if (escrow_ == address(0) || oracle_ == address(0) || vault_ == address(0)) revert ZeroAddress();
        if (origins[chainId_].active) revert AlreadyRegistered();
        origins[chainId_] = Origin({ escrow: escrow_, oracle: oracle_, vault: vault_, active: true });
        _setOriginSubscriptions(chainId_, escrow_, vault_, true);
        emit OriginRegistered(chainId_, escrow_, oracle_, vault_);
    }

    function removeOrigin(uint256 chainId_) external onlyOwner {
        Origin memory o = origins[chainId_];
        if (!o.active) revert NotRegistered();
        delete origins[chainId_];
        _setOriginSubscriptions(chainId_, o.escrow, o.vault, false);
        emit OriginRemoved(chainId_);
    }

    /// @notice Register a destination output settler. `defaultOrigin_` is only the provisional origin reported in
    /// `AttestationQueued` for a fill whose `Open` has not been seen yet; at release the order's real origin is used,
    /// and the fill is dropped if its `Open` never arrived.
    function setOutputSettler(uint256 destChainId_, address settler_, uint256 defaultOrigin_) external onlyOwner {
        if (settler_ == address(0)) revert ZeroAddress();
        if (!origins[defaultOrigin_].active) revert NotRegistered();
        Settler storage s = settlers[destChainId_][settler_];
        bool wasActive = s.active;
        s.defaultOrigin = uint64(defaultOrigin_);
        s.active = true;
        if (!wasActive) _sub(destChainId_, settler_, OUTPUT_FILLED_TOPIC0, true);
        emit OutputSettlerSet(destChainId_, settler_, defaultOrigin_);
    }

    function removeOutputSettler(uint256 destChainId_, address settler_) external onlyOwner {
        if (!settlers[destChainId_][settler_].active) revert NotRegistered();
        delete settlers[destChainId_][settler_];
        _sub(destChainId_, settler_, OUTPUT_FILLED_TOPIC0, false);
        emit OutputSettlerRemoved(destChainId_, settler_);
    }

    /// @notice Seconds after a destination fill before it is treated as final (L2 batch reaching L1).
    function setSafetyWindow(uint256 destChainId_, uint64 seconds_) external onlyOwner {
        safetyWindowOf[destChainId_] = seconds_;
        emit SafetyWindowSet(destChainId_, seconds_);
    }

    /// @notice Weight applied to an input token when computing payout at risk; 0 disables the fast tier for it.
    function setRiskWeight(uint256 originChainId_, address token_, uint256 bps_) external onlyOwner {
        if (bps_ > 100 * BPS) revert InvalidWeight();
        riskWeightBps[originChainId_][token_] = bps_;
        emit RiskWeightSet(originChainId_, token_, bps_);
    }

    function setParams(uint64 attestGas_, uint64 approveGas_, uint256 maxPerTick_) external onlyOwner {
        attestGasLimit = attestGas_;
        approveGasLimit = approveGas_;
        maxPerTick = maxPerTick_;
        emit ParamsSet(attestGas_, approveGas_, maxPerTick_);
    }

    function setRefundParams(bool enabled_, uint64 grace_, uint64 gasLimit_) external onlyOwner {
        autoRefund = enabled_;
        refundGrace = grace_;
        refundGasLimit = gasLimit_;
        emit RefundParamsSet(enabled_, grace_, gasLimit_);
    }

    function coverDebt() external {
        _coverDebt();
    }

    function withdraw(address payable to_, uint256 amount_) external onlyOwner {
        _pay(to_, amount_);
    }

    /// @notice Permissionless fallback for the cron: processes whatever is due. Safe to call by anyone since it only
    /// acts on items whose time has come.
    function poke() external {
        _onTick();
        _onRefundTick();
        _syncCron();
    }

    // ================================================================== views

    function safetyWindow(uint256 destChainId_) public view returns (uint64) {
        uint64 w = safetyWindowOf[destChainId_];
        return w == 0 ? DEFAULT_SAFETY_WINDOW : w;
    }

    /// @notice Bond a solver can still back fast attestations with on `originChainId_`.
    function availableCredit(uint256 originChainId_, bytes32 solver_) public view returns (uint256) {
        BondMirror memory b = bonds[originChainId_][solver_];
        uint256 credit = b.bond > b.pending ? uint256(b.bond - b.pending) : 0;
        uint256 exp = exposure[originChainId_][solver_];
        return credit > exp ? credit - exp : 0;
    }

    function safeItem(uint256 i_) external view returns (SafeItem memory) {
        return _safeQ[i_];
    }

    function queueSizes() external view returns (uint256 safe, uint256 maturing, uint256 withdrawals) {
        return (safeTail - safeHead, matureTail - matureHead, wdTail - wdHead);
    }

    function hasOrderData(bytes32 orderId_) external view returns (bool) {
        return _orderData[orderId_].length != 0;
    }

    // ================================================================== reactive entry point

    /// @notice Entry point for subscribed logs; only the Reactive system contract may call it.
    function react(LogRecord calldata log_) external onlySystem {
        uint256 t = log_.topic0;
        if (t == OUTPUT_FILLED_TOPIC0) {
            _onOutputFilled(log_);
        } else if (t == OPEN_TOPIC0) {
            _onOpen(log_);
        } else if (t == FINALISED_TOPIC0 || t == REFUNDED_TOPIC0) {
            _onClosed(log_);
        } else if (t == BOND_STATE_TOPIC0) {
            _onBondState(log_);
        } else if (t == WITHDRAW_REQUESTED_TOPIC0) {
            _onWithdrawRequested(log_);
        } else if (t == CRON10_TOPIC0) {
            if (log_.contractAddress == LEGACY_SYSTEM && log_.chainId == block.chainid) _onTick();
        } else if (t == CRON100_TOPIC0) {
            if (log_.contractAddress == LEGACY_SYSTEM && log_.chainId == block.chainid) _onRefundTick();
        }
        // Unknown topics fall through silently: reverting would still be billed.
        _syncCron();
    }

    // ================================================================== origin events

    function _onOpen(LogRecord calldata log_) internal {
        Origin memory o = origins[log_.chainId];
        if (!o.active || log_.contractAddress != o.escrow) return;

        StandardOrder memory order = abi.decode(log_.data, (StandardOrder));
        if (order.inputOracle != o.oracle) return; // not settled by Snapback

        bytes32 orderId = bytes32(log_.topic1);
        if (orders[orderId].status != OrderStatus.None) return;

        (uint256 notional, bool eligible) = _notional(log_.chainId, order);
        for (uint256 i; i < order.outputs.length; ++i) {
            if (order.outputs[i].oracle == SNAPBACK_ID) _outputState[orderId][keccak256(abi.encode(order.outputs[i]))] = 1;
        }
        orders[orderId] = Order({
            originChainId: uint64(log_.chainId),
            status: OrderStatus.Open,
            fastEligible: eligible,
            expires: order.expires,
            notional: uint128(notional)
        });
        emit OrderTracked(orderId, log_.chainId, notional, eligible);

        // A fast solver's fill can reach Reactive before the Open (different chains). Upgrade it now if possible.
        uint256 held = _heldFill[orderId];
        if (held != 0) {
            delete _heldFill[orderId];
            SafeItem storage it = _safeQ[held - 1];
            if (it.orderId == orderId && it.unknownOrder && _outputState[orderId][it.outputHash] == 1 && eligible) {
                Fill memory f = Fill({
                    orderId: orderId,
                    destChainId: it.remoteChainId,
                    application: it.application,
                    dataHash: it.dataHash,
                    solver: it.solver,
                    fillTimestamp: it.fillTimestamp
                });
                if (_tryFast(f, uint64(log_.chainId), uint128(notional))) {
                    _outputState[orderId][it.outputHash] = 2; // the queued copy is skipped at release
                    orders[orderId].status = OrderStatus.Settling;
                }
            }
        }

        if (autoRefund) {
            _orderData[orderId] = log_.data;
            _scheduleRefund(orderId, uint64(order.expires) + refundGrace);
        }
    }

    function _onClosed(LogRecord calldata log_) internal {
        Origin memory o = origins[log_.chainId];
        if (!o.active || log_.contractAddress != o.escrow) return;
        bytes32 orderId = bytes32(log_.topic1);
        Order storage ord = orders[orderId];
        if (ord.status == OrderStatus.None || ord.status == OrderStatus.Closed) return;
        ord.status = OrderStatus.Closed;
        delete _orderData[orderId]; // its refund bucket entry is skipped lazily
        emit OrderClosed(orderId, log_.topic0 == REFUNDED_TOPIC0);
    }

    function _onBondState(LogRecord calldata log_) internal {
        Origin memory o = origins[log_.chainId];
        if (!o.active || log_.contractAddress != o.vault) return;
        bytes32 solver = bytes32(log_.topic1);
        (uint256 bond, uint256 pending, uint64 seq) = abi.decode(log_.data, (uint256, uint256, uint64));

        BondMirror storage m = bonds[log_.chainId][solver];
        if (seq <= m.seq) return; // stale or replayed
        m.bond = uint128(bond);
        m.pending = uint128(pending);
        m.seq = seq;
        emit BondMirrored(log_.chainId, solver, bond, pending, seq);
    }

    function _onWithdrawRequested(LogRecord calldata log_) internal {
        Origin memory o = origins[log_.chainId];
        if (!o.active || log_.contractAddress != o.vault) return;
        bytes32 solver = bytes32(log_.topic1);
        uint64 requestId = uint64(log_.topic2);
        _wdQ[wdTail++] = WithdrawItem({ solver: solver, originChainId: uint64(log_.chainId), requestId: requestId });
        emit WithdrawQueued(log_.chainId, solver, requestId);
    }

    // ================================================================== destination events

    function _onOutputFilled(LogRecord calldata log_) internal {
        bytes32 orderId = bytes32(log_.topic1);

        Settler memory s = settlers[log_.chainId][log_.contractAddress];
        if (!s.active) return _ignore(orderId, log_.chainId, IgnoreReason.UnknownRoute);

        (bytes32 solver, uint32 fillTimestamp, MandateOutput memory output,) =
            abi.decode(log_.data, (bytes32, uint32, MandateOutput, uint256));

        if (output.chainId != log_.chainId || output.settler != _id(log_.contractAddress)) {
            return _ignore(orderId, log_.chainId, IgnoreReason.Mismatch);
        }
        if (output.oracle != SNAPBACK_ID) return _ignore(orderId, log_.chainId, IgnoreReason.ForeignOracle);

        // Exactly what InputSettlerBase._proofPayloadHash computes on the origin chain.
        bytes32 dataHash =
            keccak256(MandateOutputEncodingLib.encodeFillDescriptionMemory(solver, orderId, fillTimestamp, output));

        Fill memory f = Fill({
            orderId: orderId,
            destChainId: log_.chainId,
            application: output.settler,
            dataHash: dataHash,
            solver: solver,
            fillTimestamp: fillTimestamp
        });

        Order storage ord = orders[orderId];
        OrderStatus status = ord.status;

        bytes32 outHash = keccak256(abi.encode(output));
        // Open not seen yet (logs from different chains can arrive in either order): hold the fill for the safety
        // window and attest it only if the order turns up with this output. Fills matching no order cost no callback.
        if (status == OrderStatus.None) return _queueSafe(f, s.defaultOrigin, QueueReason.UnknownOrder, outHash);
        if (status == OrderStatus.Closed) return _ignore(orderId, log_.chainId, IgnoreReason.Closed);

        // Only a fill of exactly an output the order asked for can advance it, and each output counts once.
        mapping(bytes32 => uint8) storage outs = _outputState[orderId];
        uint8 st = outs[outHash];
        if (st == 0) return _ignore(orderId, log_.chainId, IgnoreReason.WrongOutput);
        if (st == 2) return _ignore(orderId, log_.chainId, IgnoreReason.Duplicate);
        outs[outHash] = 2;

        // Further outputs of a multi-output order are attested separately, always SAFE.
        if (status == OrderStatus.Settling) return _queueSafe(f, ord.originChainId, QueueReason.NotFastEligible);

        // status == Open
        ord.status = OrderStatus.Settling;
        uint64 origin = ord.originChainId;
        if (!ord.fastEligible) return _queueSafe(f, origin, QueueReason.NotFastEligible);

        if (!_tryFast(f, origin, ord.notional)) _queueSafe(f, origin, QueueReason.InsufficientBond);
    }

    /// @dev FAST if the solver's free bond covers `notional_`: lock it as exposure until the fill is past the
    /// destination's safety window, and attest now. Returns false (doing nothing) otherwise.
    function _tryFast(Fill memory f_, uint64 origin_, uint128 notional_) internal returns (bool) {
        // The bond is keyed by the canonical (lower 160 bits) address, as OIF pays `solver.fromIdentifier()`.
        bytes32 solverKey = _canon(f_.solver);
        if (availableCredit(origin_, solverKey) < notional_) return false;
        uint256 newExposure = exposure[origin_][solverKey] + notional_;
        exposure[origin_][solverKey] = newExposure;
        _matureQ[matureTail++] = MatureItem({
            solver: solverKey,
            originChainId: origin_,
            matureAt: uint64(block.timestamp) + safetyWindow(f_.destChainId),
            notional: notional_
        });
        emit ExposureChanged(origin_, solverKey, newExposure);
        _requestAttestation(f_, origin_, TIER_FAST);
        return true;
    }

    struct Fill {
        bytes32 orderId;
        uint256 destChainId;
        bytes32 application;
        bytes32 dataHash;
        bytes32 solver;
        uint32 fillTimestamp;
    }

    // ================================================================== cron

    function _onTick() internal {
        uint256 budget = maxPerTick;
        uint64 nowTs = uint64(block.timestamp);

        // 1. SAFE releases (FIFO; per-chain windows are constant so release times are near-monotonic).
        while (safeHead < safeTail && budget > 0) {
            SafeItem memory it = _safeQ[safeHead];
            if (it.releaseAt > nowTs) break;
            delete _safeQ[safeHead];
            ++safeHead;
            --budget;
            if (it.unknownOrder) {
                delete _heldFill[it.orderId];
                Order storage ord = orders[it.orderId];
                mapping(bytes32 => uint8) storage outs = _outputState[it.orderId];
                uint8 st = outs[it.outputHash];
                if (ord.status != OrderStatus.Open && ord.status != OrderStatus.Settling || st != 1) {
                    // st == 2: already attested (upgraded to FAST when the Open arrived, or filled again since).
                    _ignore(it.orderId, it.remoteChainId, st == 2 ? IgnoreReason.Duplicate : IgnoreReason.Unmatched);
                    continue;
                }
                outs[it.outputHash] = 2;
                ord.status = OrderStatus.Settling;
                it.originChainId = ord.originChainId;
            }
            _requestAttestation(
                Fill({
                    orderId: it.orderId,
                    destChainId: it.remoteChainId,
                    application: it.application,
                    dataHash: it.dataHash,
                    solver: it.solver,
                    fillTimestamp: it.fillTimestamp
                }),
                it.originChainId,
                TIER_SAFE
            );
        }

        // 2. Exposure maturity.
        while (matureHead < matureTail && budget > 0) {
            MatureItem memory m = _matureQ[matureHead];
            if (m.matureAt > nowTs) break;
            delete _matureQ[matureHead];
            ++matureHead;
            --budget;
            uint256 e = exposure[m.originChainId][m.solver];
            e = e > m.notional ? e - m.notional : 0;
            exposure[m.originChainId][m.solver] = e;
            emit ExposureChanged(m.originChainId, m.solver, e);
        }

        // 3. Withdrawal approvals: approve when remaining (non-pending) bond covers outstanding exposure; otherwise
        // rotate to the back so one blocked solver never stalls the others.
        uint256 n = wdTail - wdHead;
        if (n > budget) n = budget;
        for (uint256 i; i < n; ++i) {
            WithdrawItem memory w = _wdQ[wdHead];
            delete _wdQ[wdHead];
            ++wdHead;
            BondMirror memory b = bonds[w.originChainId][w.solver];
            uint256 credit = b.bond > b.pending ? uint256(b.bond - b.pending) : 0;
            if (exposure[w.originChainId][w.solver] <= credit) {
                _requestApproveWithdraw(w);
            } else {
                _wdQ[wdTail++] = w;
            }
        }
    }

    /// @notice Refunds expired orders that Reactive never saw filled. Filled-but-unfinalised orders are left to
    /// OIF semantics: Snapback's automation never takes a payout from a solver that delivered.
    function _onRefundTick() internal {
        uint256 budget = maxPerTick;
        uint64 nowBucket = uint64(block.timestamp) / REFUND_BUCKET;
        uint256 scanned;

        // Only buckets strictly before the current one: every item in them has refundAt < now.
        while (pendingRefunds > 0 && refundBucketCursor < nowBucket && budget > 0 && scanned < MAX_BUCKET_SCAN) {
            bytes32[] storage bucket = _refundBuckets[refundBucketCursor];
            if (refundIndexCursor >= bucket.length) {
                delete _refundBuckets[refundBucketCursor];
                ++refundBucketCursor;
                refundIndexCursor = 0;
                ++scanned;
                continue;
            }
            bytes32 orderId = bucket[refundIndexCursor++];
            --pendingRefunds;
            --budget;

            Order storage ord = orders[orderId];
            if (ord.status != OrderStatus.Open) {
                delete _orderData[orderId];
                emit RefundSkipped(orderId, ord.status);
                continue;
            }
            ord.status = OrderStatus.Closed; // one attempt; the escrow's Refunded event confirms
            _requestRefund(orderId, ord.originChainId);
        }
    }

    function _scheduleRefund(bytes32 orderId_, uint64 refundAt_) internal {
        uint64 b = refundAt_ / REFUND_BUCKET;
        if (pendingRefunds == 0) {
            // Nothing pending: jump the cursor forward instead of scanning idle buckets later.
            uint64 nowBucket = uint64(block.timestamp) / REFUND_BUCKET;
            if (refundBucketCursor < nowBucket) {
                delete _refundBuckets[refundBucketCursor];
                refundBucketCursor = nowBucket;
                refundIndexCursor = 0;
            }
        }
        if (b < refundBucketCursor) b = refundBucketCursor;
        _refundBuckets[b].push(orderId_);
        ++pendingRefunds;
        emit RefundScheduled(orderId_, refundAt_);
    }

    function _requestRefund(bytes32 orderId_, uint64 originChainId_) internal {
        address oracle = origins[originChainId_].oracle;
        bytes memory data = _orderData[orderId_];
        delete _orderData[orderId_];
        if (oracle == address(0) || data.length == 0) return;
        StandardOrder memory order = abi.decode(data, (StandardOrder));
        _callback(
            originChainId_,
            oracle,
            refundGasLimit,
            abi.encodeCall(SnapbackOracle.refund, (address(0), orderId_, order))
        );
        emit RefundRequested(orderId_, originChainId_);
    }

    function _syncCron() internal {
        bool need = safeHead < safeTail || matureHead < matureTail || wdHead < wdTail;
        if (need != cronActive) {
            cronActive = need;
            _sub(block.chainid, LEGACY_SYSTEM, CRON10_TOPIC0, need);
            emit CronSubscription(need);
        }
        bool needRefunds = pendingRefunds > 0;
        if (needRefunds != refundCronActive) {
            refundCronActive = needRefunds;
            _sub(block.chainid, LEGACY_SYSTEM, CRON100_TOPIC0, needRefunds);
            emit RefundCronSubscription(needRefunds);
        }
    }

    // ================================================================== internals

    function _queueSafe(Fill memory f_, uint64 originChainId_, QueueReason reason_) internal {
        _queueSafe(f_, originChainId_, reason_, bytes32(0));
    }

    /// @param outputHash_ Non-zero only for fills of orders not seen yet (re-checked at release).
    function _queueSafe(Fill memory f_, uint64 originChainId_, QueueReason reason_, bytes32 outputHash_) internal {
        uint64 releaseAt = uint64(block.timestamp) + safetyWindow(f_.destChainId);
        _safeQ[safeTail++] = SafeItem({
            orderId: f_.orderId,
            remoteChainId: f_.destChainId,
            application: f_.application,
            dataHash: f_.dataHash,
            solver: f_.solver,
            originChainId: originChainId_,
            releaseAt: releaseAt,
            fillTimestamp: f_.fillTimestamp,
            unknownOrder: outputHash_ != bytes32(0),
            outputHash: outputHash_
        });
        if (outputHash_ != bytes32(0) && _heldFill[f_.orderId] == 0) _heldFill[f_.orderId] = safeTail; // index + 1
        emit AttestationQueued(
            f_.orderId, originChainId_, f_.destChainId, f_.solver, f_.fillTimestamp, releaseAt, reason_
        );
    }

    function _requestAttestation(Fill memory f_, uint64 originChainId_, uint8 tier_) internal {
        address oracle = origins[originChainId_].oracle;
        if (oracle == address(0)) return; // origin removed since the fill was queued
        _callback(
            originChainId_,
            oracle,
            attestGasLimit,
            abi.encodeCall(
                SnapbackOracle.attest,
                (address(0), f_.destChainId, SNAPBACK_ID, f_.application, f_.dataHash, f_.orderId, tier_)
            )
        );
        emit AttestationRequested(
            f_.orderId, originChainId_, f_.destChainId, f_.solver, f_.fillTimestamp, f_.dataHash, tier_
        );
    }

    function _requestApproveWithdraw(WithdrawItem memory w_) internal {
        address oracle = origins[w_.originChainId].oracle;
        if (oracle == address(0)) return;
        _callback(
            w_.originChainId,
            oracle,
            approveGasLimit,
            abi.encodeCall(SnapbackOracle.approveWithdraw, (address(0), w_.solver, w_.requestId))
        );
        emit WithdrawApprovalRequested(w_.originChainId, w_.solver, w_.requestId);
    }

    /// @dev The first payload argument is reserved: the network overwrites it with this contract's address.
    function _callback(uint256 chainId_, address recipient_, uint64 gasLimit_, bytes memory payload_) internal {
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: chainId_, recipient: recipient_, gasLimit: gasLimit_, payload: payload_
            })
        );
    }

    function _notional(uint256 originChainId_, StandardOrder memory order_)
        internal
        view
        returns (uint256 notional, bool eligible)
    {
        eligible = order_.outputs.length == 1;
        uint256 n = order_.inputs.length;
        for (uint256 i; i < n; ++i) {
            uint256 w = riskWeightBps[originChainId_][address(uint160(order_.inputs[i][0]))];
            if (w == 0) eligible = false;
            notional += order_.inputs[i][1] * w / BPS;
        }
        if (notional > type(uint128).max) {
            notional = type(uint128).max;
            eligible = false;
        }
    }

    function _setOriginSubscriptions(uint256 chainId_, address escrow_, address vault_, bool on_) internal {
        _sub(chainId_, escrow_, OPEN_TOPIC0, on_);
        _sub(chainId_, escrow_, FINALISED_TOPIC0, on_);
        _sub(chainId_, escrow_, REFUNDED_TOPIC0, on_);
        _sub(chainId_, vault_, BOND_STATE_TOPIC0, on_);
        _sub(chainId_, vault_, WITHDRAW_REQUESTED_TOPIC0, on_);
    }

    function _sub(uint256 chainId_, address contract_, uint256 topic0_, bool on_) internal {
        if (on_) {
            SYSTEM.subscribe(chainId_, contract_, topic0_, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        } else {
            SYSTEM.unsubscribe(chainId_, contract_, topic0_, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
    }

    function _ignore(bytes32 orderId_, uint256 destChainId_, IgnoreReason reason_) internal {
        emit FillIgnored(orderId_, destChainId_, reason_);
    }

    function _id(address a_) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(a_)));
    }

    function _canon(bytes32 x_) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(uint256(x_))));
    }
}
