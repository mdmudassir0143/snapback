// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Vm } from "forge-std/Test.sol";

import { StandardOrder } from "oif/input/types/StandardOrderType.sol";

import { SnapbackOracle } from "../src/origin/SnapbackOracle.sol";
import { SnapbackReactive } from "../src/reactive/SnapbackReactive.sol";
import { SnapbackTestBase } from "./utils/SnapbackTestBase.sol";

/// @notice P2: auto-refunds of expired orders that were never filled (SPEC §8.3, S9, S10).
contract SnapbackRefundsTest is SnapbackTestBase {
    uint256 internal constant ONE_BUCKET = 60;

    /// @dev Advances past the order's refund time plus one full bucket, then fires the refund cron.
    function _expireAndTick(StandardOrder memory o) internal {
        vm.warp(uint256(o.expires) + reactive.refundGrace() + ONE_BUCKET + 1);
        vm.roll(block.number + 100);
        _refundTick();
    }

    function _status(bytes32 orderId) internal view returns (SnapbackReactive.OrderStatus st) {
        (, st,,,) = reactive.orders(orderId);
    }

    // ------------------------------------------------------------------ happy path

    function test_unfilledOrder_refundedAfterExpiry() public {
        StandardOrder memory o = _simpleOrder(100e6);
        uint256 before = tokenIn.balanceOf(user);
        bytes32 orderId = _open(o);
        assertEq(tokenIn.balanceOf(user), before - 100e6);
        assertTrue(reactive.refundCronActive(), "refund cron should run while a refund is pending");
        assertTrue(reactive.hasOrderData(orderId));

        _expireAndTick(o);
        assertEq(_callbackCount(), 1);
        assertEq(_selector(0), SnapbackOracle.refund.selector);

        vm.recordLogs();
        _deliverAll();
        _feed(vm.getRecordedLogs()); // escrow's Refunded reaches Reactive

        assertEq(tokenIn.balanceOf(user), before, "user not refunded");
        assertEq(uint8(_status(orderId)), uint8(SnapbackReactive.OrderStatus.Closed));
        assertFalse(reactive.hasOrderData(orderId), "order data not freed");
        assertEq(reactive.pendingRefunds(), 0);
        assertFalse(reactive.refundCronActive(), "refund cron should stop when nothing is pending");
    }

    function test_notRefundedBeforeExpiry() public {
        StandardOrder memory o = _simpleOrder(100e6);
        _open(o);
        vm.warp(uint256(o.expires) - 10);
        vm.roll(block.number + 100);
        _refundTick();
        assertEq(_callbackCount(), 0);
        assertEq(reactive.pendingRefunds(), 1);
    }

    // ------------------------------------------------------------------ never take from a solver that delivered

    function test_filledButUnfinalised_notAutoRefunded_solverCanStillFinalise() public {
        _bond(1_000e6);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        uint32 ts = _fill(orderId, o); // FAST attestation requested (callback 0)
        _deliverAll();

        vm.expectEmit(true, false, false, true, address(reactive));
        emit SnapbackReactive.RefundSkipped(orderId, SnapbackReactive.OrderStatus.Settling);
        _expireAndTick(o);
        assertEq(_callbackCount(), 1, "no refund callback for a filled order");

        // OIF does not block finalise after expiry; the solver is still paid.
        uint256 before = tokenIn.balanceOf(solver);
        _finalise(o, _solve(ts, _id(solver)));
        assertEq(tokenIn.balanceOf(solver) - before, 100e6);
    }

    function test_finalisedOrder_skippedAndFreed() public {
        _bond(1_000e6);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        uint32 ts = _fill(orderId, o);
        _deliverAll();
        _finalise(o, _solve(ts, _id(solver)));
        assertFalse(reactive.hasOrderData(orderId), "data freed on Finalised");

        _expireAndTick(o);
        assertEq(_callbackCount(), 1);
        assertEq(reactive.pendingRefunds(), 0);
    }

    // ------------------------------------------------------------------ robustness

    /// @notice If the user refunded manually first, the callback reports failure instead of reverting (S9).
    function test_alreadyRefunded_callbackDoesNotRevert() public {
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        vm.warp(uint256(o.expires) + 1);
        escrow.refund(o); // manual refund, not fed to Reactive

        _expireAndTick(o);
        assertEq(_callbackCount(), 1);
        vm.expectEmit(true, false, false, false, address(oracle));
        emit SnapbackOracle.AutoRefundFailed(orderId, "");
        (bool ok,) = _deliver(0);
        assertTrue(ok, "refund callback must not revert");
    }

    function test_refund_rejectsNonProxy() public {
        StandardOrder memory o = _simpleOrder(100e6);
        vm.expectRevert(abi.encodeWithSignature("NotAuthorized(address,address)", address(this), proxy));
        oracle.refund(address(reactive), bytes32(0), o);
    }

    function test_refund_rejectsWrongSender() public {
        StandardOrder memory o = _simpleOrder(100e6);
        address other = makeAddr("otherReactive");
        vm.prank(proxy);
        vm.expectRevert(abi.encodeWithSignature("CallbackNotAuthorized(address,address)", other, address(reactive)));
        oracle.refund(other, bytes32(0), o);
    }

    /// @notice Many expiries are processed across ticks within the per-tick budget (S10).
    function test_refunds_boundedPerTick() public {
        reactive.setParams(300_000, 200_000, 4);
        StandardOrder[] memory os = new StandardOrder[](10);
        for (uint256 i; i < 10; ++i) {
            os[i] = _simpleOrder(10e6);
            _open(os[i]);
        }
        _expireAndTick(os[9]);
        assertEq(_callbackCount(), 4);
        vm.roll(block.number + 100);
        _refundTick();
        assertEq(_callbackCount(), 8);
        vm.roll(block.number + 100);
        _refundTick();
        assertEq(_callbackCount(), 10);
        assertEq(reactive.pendingRefunds(), 0);

        uint256 before = tokenIn.balanceOf(user);
        _deliverAll();
        assertEq(tokenIn.balanceOf(user) - before, 100e6);
    }

    /// @notice Orders with different expiries land in different buckets and refund in their own time.
    function test_refunds_respectEachExpiry() public {
        StandardOrder memory early = _simpleOrder(10e6);
        StandardOrder memory late = _simpleOrder(10e6);
        late.expires = uint32(block.timestamp + 3 hours);
        _open(early);
        _open(late);

        _expireAndTick(early);
        assertEq(_callbackCount(), 1);
        assertEq(reactive.pendingRefunds(), 1);

        // A 2-hour jump with no ticks in between: the cursor skips ≤ MAX_BUCKET_SCAN empty buckets per tick
        // (gas bound), so it catches up at 64 min of buckets per tick — here within 2 ticks.
        _expireAndTick(late);
        uint256 ticks = 1;
        while (_callbackCount() < 2 && ticks < 5) {
            vm.roll(block.number + 100);
            _refundTick();
            ++ticks;
        }
        assertEq(_callbackCount(), 2);
        assertLe(ticks, 2, "catch-up slower than expected");
        assertEq(reactive.pendingRefunds(), 0);
    }

    /// @notice With the cron firing at its normal cadence, the cursor tracks the clock and refunds are prompt.
    function test_refunds_steadyCadenceIsPrompt() public {
        StandardOrder memory o = _simpleOrder(10e6);
        _open(o);
        uint256 due = uint256(o.expires) + reactive.refundGrace();
        // Tick every ~2 minutes from now until the refund appears.
        while (_callbackCount() == 0) {
            vm.warp(block.timestamp + 120);
            vm.roll(block.number + 100);
            _refundTick();
            require(block.timestamp < due + 1 hours, "never refunded");
        }
        // Worst case: one bucket (60 s) plus one cron interval (~120 s) after the refund time.
        assertLe(block.timestamp, due + 60 + 120);
    }

    /// @notice After a long idle period the cursor jumps instead of scanning every empty bucket.
    function test_idleGap_cursorJumps() public {
        StandardOrder memory a = _simpleOrder(10e6);
        _open(a);
        _expireAndTick(a);
        assertEq(reactive.pendingRefunds(), 0);

        vm.warp(block.timestamp + 30 days);
        StandardOrder memory b = _simpleOrder(10e6);
        _open(b);
        assertEq(reactive.refundBucketCursor(), uint64(block.timestamp) / reactive.REFUND_BUCKET());
        _expireAndTick(b);
        assertEq(_callbackCount(), 2);
    }

    function test_autoRefundDisabled_noDataStored() public {
        reactive.setRefundParams(false, 30, 500_000);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        assertFalse(reactive.hasOrderData(orderId));
        assertEq(reactive.pendingRefunds(), 0);
        assertFalse(reactive.refundCronActive());
    }

    function test_poke_processesRefunds() public {
        StandardOrder memory o = _simpleOrder(100e6);
        _open(o);
        vm.warp(uint256(o.expires) + reactive.refundGrace() + ONE_BUCKET + 1);
        vm.prank(makeAddr("anyone"));
        reactive.poke();
        assertEq(_callbackCount(), 1);
    }

    function test_refundCallbackGasFits() public {
        StandardOrder memory o = _simpleOrder(100e6);
        _open(o);
        _expireAndTick(o);
        uint256 g = gasleft();
        (bool ok,) = _deliver(0);
        uint256 used = g - gasleft();
        assertTrue(ok);
        emit log_named_uint("refund callback gas", used);
        assertLt(used, reactive.refundGasLimit());
    }
}
