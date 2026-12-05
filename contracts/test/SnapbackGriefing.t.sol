// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Vm } from "forge-std/Test.sol";

import { InputSettlerBase } from "oif/input/InputSettlerBase.sol";
import { MandateOutput } from "oif/input/types/MandateOutputType.sol";
import { StandardOrder } from "oif/input/types/StandardOrderType.sol";

import { SnapbackOracle } from "../src/origin/SnapbackOracle.sol";
import { SnapbackReactive } from "../src/reactive/SnapbackReactive.sol";
import { SnapbackTestBase } from "./utils/SnapbackTestBase.sol";

/// @notice Front-running with bogus fills. OutputSettlerSimple accepts any output under any order id, so a fill that
/// does not match the order must not advance it, or a 1-wei fill could make Reactive drop the real one as a duplicate.
contract SnapbackGriefingTest is SnapbackTestBase {
    bytes32 internal sid;

    function setUp() public override {
        super.setUp();
        sid = _id(solver);
    }

    /// @dev Feeds a synthetic OutputFilled log from the registered output settler.
    function _feedFill(bytes32 orderId, bytes32 solverId, uint32 ts, MandateOutput memory out) internal {
        Vm.Log[] memory ls = new Vm.Log[](1);
        bytes32[] memory topics = new bytes32[](2);
        topics[0] = bytes32(reactive.OUTPUT_FILLED_TOPIC0());
        topics[1] = orderId;
        ls[0].topics = topics;
        ls[0].data = abi.encode(solverId, ts, out, out.amount);
        ls[0].emitter = address(outputSettler);
        _feed(ls);
    }
    function _status(bytes32 orderId) internal view returns (SnapbackReactive.OrderStatus st) {
        (, st,,,) = reactive.orders(orderId);
    }

    /// @dev Fills `out` under `orderId` as `solverId` (the solver account pays) and returns the logs unfed.
    function _fillOutputNoFeed(bytes32 orderId, MandateOutput memory out, uint32 fillDeadline, bytes32 solverId)
        internal
        returns (Vm.Log[] memory)
    {
        vm.recordLogs();
        vm.prank(solver);
        outputSettler.fill(orderId, out, fillDeadline, abi.encode(solverId));
        return vm.getRecordedLogs();
    }

    function _fillOutput(bytes32 orderId, MandateOutput memory out, uint32 fillDeadline, bytes32 solverId) internal {
        _feed(_fillOutputNoFeed(orderId, out, fillDeadline, solverId));
    }

    /// @dev Deep copy: memory struct assignment aliases, and the bogus output must not change the order's own.
    function _copy(MandateOutput memory x) internal pure returns (MandateOutput memory) {
        return abi.decode(abi.encode(x), (MandateOutput));
    }

    function test_bogusFill_ignored_realFillStillFast() public {
        _bond(1_000e6);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);

        MandateOutput memory bogus = _copy(o.outputs[0]);
        bogus.amount = 1;
        bytes32 attacker = _id(makeAddr("attacker"));

        Vm.Log[] memory logs = _fillOutputNoFeed(orderId, bogus, o.fillDeadline, attacker);
        vm.expectEmit(true, true, false, true, address(reactive));
        emit SnapbackReactive.FillIgnored(orderId, block.chainid, SnapbackReactive.IgnoreReason.WrongOutput);
        _feed(logs);

        assertEq(_callbackCount(), 0, "bogus fill must not be attested");
        assertEq(uint8(_status(orderId)), uint8(SnapbackReactive.OrderStatus.Open), "bogus fill advanced the order");
        assertEq(reactive.exposure(block.chainid, attacker), 0);

        // The real fill is attested FAST and the solver is paid.
        uint32 ts = _fill(orderId, o);
        assertEq(_callbackCount(), 1);
        assertEq(_tier(0), reactive.TIER_FAST());
        _deliverAll();
        uint256 before = tokenIn.balanceOf(solver);
        _finalise(o, _solve(ts, _id(solver)));
        assertEq(tokenIn.balanceOf(solver) - before, 100e6);
    }

    function test_bogusFill_doesNotBlockAutoRefund() public {
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        MandateOutput memory bogus = _copy(o.outputs[0]);
        bogus.recipient = _id(makeAddr("attacker"));
        _fillOutput(orderId, bogus, o.fillDeadline, _id(makeAddr("attacker")));

        uint256 before = tokenIn.balanceOf(user);
        vm.warp(uint256(o.expires) + reactive.refundGrace() + 61);
        vm.roll(block.number + 100);
        _refundTick();
        assertEq(_callbackCount(), 1);
        assertEq(_selector(0), SnapbackOracle.refund.selector, "order should still be refundable");
        _deliverAll();
        assertEq(tokenIn.balanceOf(user) - before, 100e6);
    }

    function test_sameOutputTwice_secondIsDuplicate() public {
        _bond(1_000e6);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        _fill(orderId, o);
        assertEq(_callbackCount(), 1);

        // A second fill of the same output by another solver (OIF records it under a different solver/timestamp
        // only if it re-emits; force the log through the reactive contract directly to test the guard).
        vm.warp(block.timestamp + 1);
        MandateOutput memory same = o.outputs[0];
        vm.expectEmit(true, true, false, true, address(reactive));
        emit SnapbackReactive.FillIgnored(orderId, block.chainid, SnapbackReactive.IgnoreReason.Duplicate);
        _feedFill(orderId, _id(makeAddr("other")), uint32(block.timestamp), same);
        assertEq(_callbackCount(), 1);
    }

    function test_multiOutput_bogusIgnored_realOutputsAttested() public {
        MandateOutput[] memory outs = new MandateOutput[](2);
        outs[0] = _output(_snapId(), 50e6);
        outs[1] = _output(_snapId(), 49e6);
        StandardOrder memory o = _order(100e6, outs);
        bytes32 orderId = _open(o);

        MandateOutput memory bogus = _copy(outs[0]);
        bogus.amount = 1;
        _fillOutput(orderId, bogus, o.fillDeadline, _id(makeAddr("attacker")));

        uint32 t0 = _fill(orderId, o, 0, sid);
        vm.warp(block.timestamp + 1);
        uint32 t1 = _fill(orderId, o, 1, sid);
        (uint256 safe,,) = reactive.queueSizes();
        assertEq(safe, 2, "only the two real outputs are queued");

        _warpTick(reactive.safetyWindow(block.chainid) + 5);
        assertEq(_callbackCount(), 2);
        _deliverAll();
        InputSettlerBase.SolveParams[] memory sp = new InputSettlerBase.SolveParams[](2);
        sp[0] = InputSettlerBase.SolveParams({ timestamp: t0, solver: sid });
        sp[1] = InputSettlerBase.SolveParams({ timestamp: t1, solver: sid });
        uint256 before = tokenIn.balanceOf(solver);
        _finalise(o, sp);
        assertEq(tokenIn.balanceOf(solver) - before, 100e6);
    }
}
