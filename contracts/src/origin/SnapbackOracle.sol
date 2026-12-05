// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { StandardOrder } from "oif/input/types/StandardOrderType.sol";
import { BaseInputOracle } from "oif/oracles/BaseInputOracle.sol";

import { SolverBondVault } from "./SolverBondVault.sol";

/// @dev `refund` is part of InputSettlerEscrow but not of OIF's IInputSettlerEscrow interface.
interface IEscrowRefund {
    function refund(StandardOrder calldata order) external;
}

/// @title SnapbackOracle
/// @notice OIF input oracle whose attestations are pushed by a Reactive Network contract via callbacks.
/// @dev Deployed on every origin chain. `InputSettlerEscrow.finalise()` reads it through `efficientRequireProven`,
/// keyed by (output.chainId, output.oracle, output.settler, fillDescriptionHash). Orders opt in by setting
/// `order.inputOracle = this` and `output.oracle = SNAPBACK_ID`.
contract SnapbackOracle is BaseInputOracle, AbstractCallback {
    /// @notice The attestation names an oracle identifier this contract does not serve.
    error UnknownRemoteOracle(bytes32 got, bytes32 expected);

    /// @notice Emitted alongside OIF's `OutputProven`, with the order id so off-chain tooling can join legs.
    event SnapAttested(
        bytes32 indexed orderId, uint256 indexed remoteChainId, bytes32 application, bytes32 dataHash, uint8 tier
    );

    /// @notice Identifier that orders put in `MandateOutput.oracle`: the Reactive contract's address as bytes32.
    bytes32 public immutable SNAPBACK_ID;

    /// @notice Solver bond vault on this chain.
    SolverBondVault public immutable VAULT;

    /// @notice OIF InputSettlerEscrow on this chain (the only escrow auto-refunds are sent to).
    address public immutable ESCROW;

    event AutoRefunded(bytes32 indexed orderId);
    event AutoRefundFailed(bytes32 indexed orderId, bytes reason);

    /// @param callbackProxy_ Reactive callback proxy on this chain.
    /// @param reactive_ The SnapbackReactive contract on Reactive Network (the only authorised callback sender).
    /// @param vault_ SolverBondVault on this chain (its `setOracle` must then be pointed at this contract).
    /// @param escrow_ OIF InputSettlerEscrow on this chain.
    constructor(IPayable callbackProxy_, address reactive_, SolverBondVault vault_, address escrow_)
        payable
        AbstractCallback(callbackProxy_, reactive_)
    {
        SNAPBACK_ID = bytes32(uint256(uint160(reactive_)));
        VAULT = vault_;
        ESCROW = escrow_;
    }

    /// @notice Callback: record that an output was filled on `remoteChainId_`.
    /// @param rvm_ Overwritten by the callback proxy with the requesting reactive contract's address.
    /// @param remoteChainId_ Output (destination) chain id.
    /// @param remoteOracle_ Must equal `SNAPBACK_ID`.
    /// @param application_ Output settler identifier on the destination chain.
    /// @param dataHash_ keccak256 of OIF's FillDescription encoding.
    /// @param orderId_ OIF order id, for indexing only.
    /// @param tier_ 1 = fast (bond-backed), 2 = safe (after safety window).
    function attest(
        address rvm_,
        uint256 remoteChainId_,
        bytes32 remoteOracle_,
        bytes32 application_,
        bytes32 dataHash_,
        bytes32 orderId_,
        uint8 tier_
    ) external onlyServiceProvider onlyCallbackSender(rvm_) {
        if (remoteOracle_ != SNAPBACK_ID) revert UnknownRemoteOracle(remoteOracle_, SNAPBACK_ID);

        _attestations[remoteChainId_][remoteOracle_][application_][dataHash_] = true;

        emit OutputProven(remoteChainId_, remoteOracle_, application_, dataHash_);
        emit SnapAttested(orderId_, remoteChainId_, application_, dataHash_, tier_);
    }

    /// @notice Callback: release a solver's pending bond withdrawal once its fast-tier exposure has matured.
    function approveWithdraw(address rvm_, bytes32 solver_, uint64 requestId_)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm_)
    {
        VAULT.approveWithdraw(address(uint160(uint256(solver_))), requestId_);
    }

    /// @notice Callback: refund an expired order that was never filled. OIF's `refund` is permissionless after
    /// expiry and always pays `order.user`. Failures (already refunded/finalised, clock skew) are reported, not
    /// reverted, because a reverting callback is still billed.
    function refund(address rvm_, bytes32 orderId_, StandardOrder calldata order_)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm_)
    {
        try IEscrowRefund(ESCROW).refund(order_) {
            emit AutoRefunded(orderId_);
        } catch (bytes memory reason) {
            emit AutoRefundFailed(orderId_, reason);
        }
    }

    /// @notice Settle any outstanding callback debt from this contract's balance (anyone may trigger).
    function coverDebt() external {
        _coverDebt();
    }
}
