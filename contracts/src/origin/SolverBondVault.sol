// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IERC20 } from "openzeppelin/token/ERC20/IERC20.sol";
import { SafeERC20 } from "openzeppelin/token/ERC20/utils/SafeERC20.sol";

/// @title SolverBondVault
/// @notice Holds solver bonds on an origin chain. Bonds cap how much a solver can be paid before its fill on the
/// destination chain is past the safety window ("fast tier"). SnapbackReactive mirrors this vault through events.
/// @dev Withdrawals are two-step: the request immediately removes the amount from the solver's credit (Reactive sees
/// `BondState`), and the payout is released only after SnapbackReactive approves it via a callback once the solver's
/// outstanding fast-tier exposure fits in what remains. Slashing is guardian-gated in v1 (docs/SPEC.md §9, T3).
contract SolverBondVault {
    using SafeERC20 for IERC20;

    error NotOracle();
    error NotGuardian();
    error NotDeployer();
    error OracleAlreadySet();
    error ZeroAmount();
    error InsufficientFreeBond(uint256 requested, uint256 free);
    error NotRequester();
    error NotApproved();
    error AlreadyWithdrawn();

    /// @notice Absolute bond state for a solver. `seq` increases on every change so mirrors can drop stale updates.
    event BondState(bytes32 indexed solver, uint256 bond, uint256 pendingWithdraw, uint64 seq);
    event WithdrawRequested(bytes32 indexed solver, uint64 indexed requestId, uint256 amount);
    event WithdrawApproved(bytes32 indexed solver, uint64 indexed requestId);
    event Withdrawn(bytes32 indexed solver, uint64 indexed requestId, uint256 amount);
    event Slashed(bytes32 indexed solver, uint256 amount, address to, bytes32 evidence);
    event OracleSet(address oracle);

    struct Withdrawal {
        address solver;
        uint256 amount;
        bool approved;
        bool done;
    }

    IERC20 public immutable BOND_TOKEN;
    address public immutable GUARDIAN;
    address public immutable DEPLOYER;

    /// @notice SnapbackOracle on this chain, the only caller allowed to approve withdrawals.
    address public oracle;

    mapping(address => uint256) public bondOf;
    mapping(address => uint256) public pendingWithdrawOf;
    mapping(address => uint64) public seqOf;
    mapping(uint64 => Withdrawal) public withdrawals;
    uint64 public nextRequestId = 1;

    constructor(IERC20 bondToken_, address guardian_) {
        BOND_TOKEN = bondToken_;
        GUARDIAN = guardian_;
        DEPLOYER = msg.sender;
    }

    /// @notice One-time wiring (the oracle is deployed after the vault).
    function setOracle(address oracle_) external {
        if (msg.sender != DEPLOYER) revert NotDeployer();
        if (oracle != address(0)) revert OracleAlreadySet();
        oracle = oracle_;
        emit OracleSet(oracle_);
    }

    // ------------------------------------------------------------------ solver actions

    function deposit(uint256 amount_) external {
        if (amount_ == 0) revert ZeroAmount();
        BOND_TOKEN.safeTransferFrom(msg.sender, address(this), amount_);
        bondOf[msg.sender] += amount_;
        _emitState(msg.sender);
    }

    function requestWithdraw(uint256 amount_) external returns (uint64 requestId) {
        if (amount_ == 0) revert ZeroAmount();
        uint256 free = bondOf[msg.sender] - pendingWithdrawOf[msg.sender];
        if (amount_ > free) revert InsufficientFreeBond(amount_, free);

        pendingWithdrawOf[msg.sender] += amount_;
        requestId = nextRequestId++;
        withdrawals[requestId] = Withdrawal({ solver: msg.sender, amount: amount_, approved: false, done: false });

        _emitState(msg.sender);
        emit WithdrawRequested(_id(msg.sender), requestId, amount_);
    }

    function withdraw(uint64 requestId_) external {
        Withdrawal storage w = withdrawals[requestId_];
        if (w.solver != msg.sender) revert NotRequester();
        if (!w.approved) revert NotApproved();
        if (w.done) revert AlreadyWithdrawn();
        w.done = true;

        // A slash may have reduced the bond below the requested amount since the request.
        uint256 amount = w.amount <= bondOf[msg.sender] ? w.amount : bondOf[msg.sender];
        bondOf[msg.sender] -= amount;
        pendingWithdrawOf[msg.sender] -= w.amount <= pendingWithdrawOf[msg.sender] ? w.amount : pendingWithdrawOf[msg.sender];

        BOND_TOKEN.safeTransfer(msg.sender, amount);
        _emitState(msg.sender);
        emit Withdrawn(_id(msg.sender), requestId_, amount);
    }

    // ------------------------------------------------------------------ privileged

    /// @notice Called by SnapbackOracle when SnapbackReactive approves a withdrawal.
    function approveWithdraw(address solver_, uint64 requestId_) external {
        if (msg.sender != oracle) revert NotOracle();
        Withdrawal storage w = withdrawals[requestId_];
        if (w.solver != solver_ || w.done) return; // stale/duplicate approval: no-op, never revert a paid callback
        w.approved = true;
        emit WithdrawApproved(_id(solver_), requestId_);
    }

    /// @notice v1 slashing: guardian compensates a user harmed by a fast-tier attestation of a reorged fill.
    function slash(address solver_, uint256 amount_, address to_, bytes32 evidence_) external {
        if (msg.sender != GUARDIAN) revert NotGuardian();
        uint256 bond = bondOf[solver_];
        uint256 amount = amount_ <= bond ? amount_ : bond;
        bondOf[solver_] = bond - amount;
        if (pendingWithdrawOf[solver_] > bondOf[solver_]) pendingWithdrawOf[solver_] = bondOf[solver_];
        BOND_TOKEN.safeTransfer(to_, amount);
        _emitState(solver_);
        emit Slashed(_id(solver_), amount, to_, evidence_);
    }

    // ------------------------------------------------------------------ internals

    function _emitState(address solver_) internal {
        uint64 seq = ++seqOf[solver_];
        emit BondState(_id(solver_), bondOf[solver_], pendingWithdrawOf[solver_], seq);
    }

    function _id(address a) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }
}
