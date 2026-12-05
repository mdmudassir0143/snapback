// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { Vm } from "forge-std/Test.sol";

import { InputSettlerBase } from "oif/input/InputSettlerBase.sol";
import { InputSettlerEscrow } from "oif/input/escrow/InputSettlerEscrow.sol";
import { MandateOutput } from "oif/input/types/MandateOutputType.sol";
import { StandardOrder } from "oif/input/types/StandardOrderType.sol";
import { BaseInputOracle } from "oif/oracles/BaseInputOracle.sol";
import { OutputSettlerBase } from "oif/output/OutputSettlerBase.sol";

import { SnapbackOracle } from "../src/origin/SnapbackOracle.sol";
import { SolverBondVault } from "../src/origin/SolverBondVault.sol";
import { SnapbackReactive } from "../src/reactive/SnapbackReactive.sol";
import { MockSystem } from "./mocks/MockSystem.sol";
import { SnapbackTestBase } from "./utils/SnapbackTestBase.sol";

/// @notice OIF compatibility, subscriptions and authentication (SPEC §9: S1–S5).
contract SnapbackCoreTest is SnapbackTestBase {
    // ------------------------------------------------------------------ topics & subscriptions

    function test_topicsMatchSourceEvents() public view {
        assertEq(reactive.OUTPUT_FILLED_TOPIC0(), uint256(OutputSettlerBase.OutputFilled.selector));
        assertEq(reactive.OPEN_TOPIC0(), uint256(InputSettlerEscrow.Open.selector));
        assertEq(reactive.FINALISED_TOPIC0(), uint256(InputSettlerBase.Finalised.selector));
        assertEq(reactive.REFUNDED_TOPIC0(), uint256(InputSettlerEscrow.Refunded.selector));
        assertEq(reactive.BOND_STATE_TOPIC0(), uint256(SolverBondVault.BondState.selector));
        assertEq(reactive.WITHDRAW_REQUESTED_TOPIC0(), uint256(SolverBondVault.WithdrawRequested.selector));
    }

    function test_setupSubscriptions() public view {
        // 5 origin topics (escrow ×3, vault ×2) + 1 output settler; no crons while there is no work.
        assertEq(sys.subCount(), 6);
        assertFalse(reactive.cronActive());
        assertFalse(reactive.refundCronActive());
        MockSystem.Sub memory s = sys.sub(5);
        assertEq(s.contract_, address(outputSettler));
        assertEq(s.topic0, reactive.OUTPUT_FILLED_TOPIC0());
    }

    function test_removeOriginUnsubscribes() public {
        reactive.removeOutputSettler(block.chainid, address(outputSettler));
        reactive.removeOrigin(block.chainid);
        for (uint256 i; i < sys.subCount(); ++i) {
            assertFalse(sys.sub(i).active);
        }
    }

    // ------------------------------------------------------------------ end-to-end

    /// @notice open → Open tracked → fill → FAST attest → finalise pays the solver → Finalised closes the order.
    function test_fullLoop_fast_solverPaid() public {
        _bond(1_000e6);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);

        (, SnapbackReactive.OrderStatus st,,, uint128 notional) = reactive.orders(orderId);
        assertEq(uint8(st), uint8(SnapbackReactive.OrderStatus.Open));
        assertEq(notional, 100e6);

        uint32 ts = _fill(orderId, o);

        // Before delivery, finalise fails.
        vm.prank(solver);
        vm.expectRevert(BaseInputOracle.NotProven.selector);
        escrow.finalise(o, _solve(ts, _id(solver)), _id(solver), "");

        assertEq(_callbackCount(), 1);
        assertEq(_tier(0), reactive.TIER_FAST());
        assertEq(sys.callback(0).recipient, address(oracle));
        _deliverAll();

        uint256 before = tokenIn.balanceOf(solver);
        _finalise(o, _solve(ts, _id(solver)));
        assertEq(tokenIn.balanceOf(solver) - before, 100e6, "solver not repaid");
        assertEq(tokenOut.balanceOf(user), o.outputs[0].amount, "user not filled");

        (, st,,,) = reactive.orders(orderId);
        assertEq(uint8(st), uint8(SnapbackReactive.OrderStatus.Closed));
    }

    function test_wrongSolveParamsNotProven() public {
        _bond(1_000e6);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        uint32 ts = _fill(orderId, o);
        _deliverAll();

        vm.prank(solver);
        vm.expectRevert(BaseInputOracle.NotProven.selector);
        escrow.finalise(o, _solve(ts + 1, _id(solver)), _id(solver), "");
    }

    // ------------------------------------------------------------------ fill validation (S3, S4)

    function test_foreignOracleIgnored() public {
        _bond(1_000e6);
        MandateOutput[] memory outs = new MandateOutput[](1);
        outs[0] = _output(_id(makeAddr("polymer")), 99e6);
        StandardOrder memory o = _order(100e6, outs);
        bytes32 orderId = _open(o);

        Vm.Log[] memory logs = _fillNoFeed(orderId, o);
        vm.expectEmit(true, true, false, true, address(reactive));
        emit SnapbackReactive.FillIgnored(orderId, block.chainid, SnapbackReactive.IgnoreReason.ForeignOracle);
        _feed(logs);
        assertEq(_callbackCount(), 0);
    }

    function test_unknownSettlerIgnored() public {
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        vm.recordLogs();
        vm.prank(solver);
        outputSettler.fill(orderId, o.outputs[0], o.fillDeadline, abi.encode(_id(solver)));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(outputSettler)) continue;
            IReactive.LogRecord memory r = _rec(logs[i], i);
            r.contractAddress = makeAddr("rogueSettler");
            vm.prank(SYSTEM);
            reactive.react(r);
        }
        assertEq(_callbackCount(), 0);
    }

    function test_mismatchedChainIgnored() public {
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        reactive.setOutputSettler(999, address(outputSettler), block.chainid);
        vm.recordLogs();
        vm.prank(solver);
        outputSettler.fill(orderId, o.outputs[0], o.fillDeadline, abi.encode(_id(solver)));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(outputSettler)) continue;
            IReactive.LogRecord memory r = _rec(logs[i], i);
            r.chainId = 999; // same log claimed from another chain
            vm.prank(SYSTEM);
            reactive.react(r);
        }
        assertEq(_callbackCount(), 0);
    }

    function test_openFromOtherOracleNotTracked() public {
        StandardOrder memory o = _simpleOrder(100e6);
        o.inputOracle = makeAddr("someOtherOracle");
        bytes32 orderId = _open(o);
        (, SnapbackReactive.OrderStatus st,,,) = reactive.orders(orderId);
        assertEq(uint8(st), uint8(SnapbackReactive.OrderStatus.None));
    }

    // ------------------------------------------------------------------ authentication (S1, S2)

    function test_react_onlySystem() public {
        IReactive.LogRecord memory r;
        vm.expectRevert(abi.encodeWithSignature("NotAuthorized(address,address)", address(this), SYSTEM));
        reactive.react(r);
    }

    function test_attest_rejectsNonProxy() public {
        bytes32 id = _snapId();
        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSignature("NotAuthorized(address,address)", stranger, proxy));
        oracle.attest(address(reactive), 1, id, bytes32(0), bytes32(0), bytes32(0), 1);
    }

    function test_attest_rejectsWrongSender() public {
        bytes32 id = _snapId();
        address other = makeAddr("otherReactive");
        vm.prank(proxy);
        vm.expectRevert(abi.encodeWithSignature("CallbackNotAuthorized(address,address)", other, address(reactive)));
        oracle.attest(other, 1, id, bytes32(0), bytes32(0), bytes32(0), 1);
    }

    function test_attest_rejectsWrongOracleId() public {
        bytes32 id = _snapId();
        vm.prank(proxy);
        vm.expectRevert(abi.encodeWithSelector(SnapbackOracle.UnknownRemoteOracle.selector, bytes32(uint256(1)), id));
        oracle.attest(address(reactive), 1, bytes32(uint256(1)), bytes32(0), bytes32(0), bytes32(0), 1);
    }

    function test_approveWithdraw_rejectsNonProxy() public {
        vm.expectRevert(abi.encodeWithSignature("NotAuthorized(address,address)", address(this), proxy));
        oracle.approveWithdraw(address(reactive), _id(solver), 1);
    }

    function test_vault_approveOnlyOracle() public {
        vm.expectRevert(SolverBondVault.NotOracle.selector);
        vault.approveWithdraw(solver, 1);
    }

    function test_onlyOwnerConfig() public {
        vm.startPrank(user);
        vm.expectRevert(SnapbackReactive.NotOwner.selector);
        reactive.setOutputSettler(1, address(1), block.chainid);
        vm.expectRevert(SnapbackReactive.NotOwner.selector);
        reactive.setRiskWeight(1, address(1), 1);
        vm.expectRevert(SnapbackReactive.NotOwner.selector);
        reactive.registerOrigin(2, address(1), address(1), address(1));
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ gas

    function test_callbackGasFits() public {
        _bond(1_000e6);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        _fill(orderId, o);
        uint256 g = gasleft();
        (bool ok,) = _deliver(0);
        uint256 used = g - gasleft();
        assertTrue(ok);
        emit log_named_uint("attest callback gas", used);
        assertLt(used, reactive.attestGasLimit());
    }
}
