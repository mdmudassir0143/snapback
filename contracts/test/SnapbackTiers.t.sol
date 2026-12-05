// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { Vm } from "forge-std/Test.sol";

import { InputSettlerBase } from "oif/input/InputSettlerBase.sol";
import { MandateOutput } from "oif/input/types/MandateOutputType.sol";
import { StandardOrder } from "oif/input/types/StandardOrderType.sol";

import { SnapbackOracle } from "../src/origin/SnapbackOracle.sol";
import { SolverBondVault } from "../src/origin/SolverBondVault.sol";
import { SnapbackReactive } from "../src/reactive/SnapbackReactive.sol";
import { SnapbackTestBase } from "./utils/SnapbackTestBase.sol";

/// @notice Fast/safe tiers, exposure accounting, cron queues and bond withdrawals (SPEC §7.3, §9: S6–S10).
contract SnapbackTiersTest is SnapbackTestBase {
    bytes32 internal sid;

    function setUp() public override {
        super.setUp();
        sid = _id(solver);
    }

    function _exposure() internal view returns (uint256) {
        return reactive.exposure(block.chainid, sid);
    }

    // ------------------------------------------------------------------ FAST

    function test_fast_locksExposure_thenMatures_andCronToggles() public {
        _bond(1_000e6);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        assertFalse(reactive.cronActive());

        _fill(orderId, o);
        assertEq(_tier(0), reactive.TIER_FAST());
        assertEq(_exposure(), 100e6);
        assertEq(reactive.availableCredit(block.chainid, sid), 900e6);
        assertTrue(reactive.cronActive(), "cron should run while exposure is maturing");

        _warpTick(WINDOW - 10);
        assertEq(_exposure(), 100e6, "matured too early");

        _warpTick(20);
        assertEq(_exposure(), 0);
        assertFalse(reactive.cronActive(), "cron should stop when queues drain");
    }

    function test_fast_exhaustsCredit_thenSafe() public {
        _bond(150e6);
        StandardOrder memory a = _simpleOrder(100e6);
        StandardOrder memory b = _simpleOrder(100e6);
        bytes32 ia = _open(a);
        bytes32 ib = _open(b);

        _fill(ia, a);
        assertEq(_callbackCount(), 1);
        assertEq(_tier(0), reactive.TIER_FAST());

        Vm.Log[] memory logs = _fillNoFeed(ib, b);
        vm.expectEmit(true, true, true, true, address(reactive));
        emit SnapbackReactive.AttestationQueued(
            ib,
            block.chainid,
            block.chainid,
            sid,
            uint32(block.timestamp),
            uint64(block.timestamp + WINDOW),
            SnapbackReactive.QueueReason.InsufficientBond
        );
        _feed(logs);
        assertEq(_callbackCount(), 1, "second fill must not be attested immediately");
        assertEq(_exposure(), 100e6);
    }

    /// @notice OIF pays `solver.fromIdentifier()` (lower 160 bits); bonds must be found under the same key.
    function test_fast_dirtySolverIdUsesCanonicalBond() public {
        _bond(1_000e6);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        bytes32 dirty = bytes32(uint256(sid) | (uint256(0xdead) << 200));

        uint32 ts = _fill(orderId, o, 0, dirty);
        assertEq(_tier(0), reactive.TIER_FAST());
        _deliverAll();
        _finalise(o, _solve(ts, dirty));
        assertEq(_exposure(), 100e6);
    }

    // ------------------------------------------------------------------ SAFE

    function test_safe_noBond_releasesAfterWindow_andFinalises() public {
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        uint32 ts = _fill(orderId, o);
        assertEq(_callbackCount(), 0);
        assertTrue(reactive.cronActive());

        _warpTick(WINDOW / 2);
        assertEq(_callbackCount(), 0, "released before window");

        _warpTick(WINDOW);
        assertEq(_callbackCount(), 1);
        assertEq(_tier(0), reactive.TIER_SAFE());
        _deliverAll();

        _finalise(o, _solve(ts, sid));
        assertEq(_exposure(), 0, "safe tier never takes exposure");
        assertFalse(reactive.cronActive());
    }

    /// @notice A fill whose order never opened (e.g. a made-up order id) is held, then dropped: no callback is paid.
    function test_safe_unknownOrder_neverOpened_dropped() public {
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o, false); // Reactive never sees Open
        _fill(orderId, o);
        assertEq(_callbackCount(), 0);

        vm.warp(block.timestamp + WINDOW + 1);
        vm.roll(block.number + 10);
        vm.expectEmit(true, true, false, true, address(reactive));
        emit SnapbackReactive.FillIgnored(orderId, block.chainid, SnapbackReactive.IgnoreReason.Unmatched);
        _tick();
        assertEq(_callbackCount(), 0, "unmatched fill must not cost a callback");
    }

    /// @notice Logs from different chains can arrive in either order: a fill seen before its Open is attested after
    /// the window once the Open has arrived, to the order's real origin.
    function test_safe_fillBeforeOpen_attestedAfterWindow() public {
        StandardOrder memory o = _simpleOrder(100e6);
        vm.recordLogs();
        vm.prank(user);
        escrow.open(o);
        Vm.Log[] memory openLogs = vm.getRecordedLogs();
        bytes32 orderId = escrow.orderIdentifier(o);

        uint32 ts = _fill(orderId, o);
        _feed(openLogs); // Open arrives late
        assertEq(_callbackCount(), 0);

        _warpTick(WINDOW + 1);
        assertEq(_callbackCount(), 1);
        assertEq(sys.callback(0).recipient, address(oracle));
        assertEq(_tier(0), reactive.TIER_SAFE());
        _deliverAll();
        uint256 before = tokenIn.balanceOf(solver);
        _finalise(o, _solve(ts, sid));
        assertEq(tokenIn.balanceOf(solver) - before, 100e6);
    }

    /// @notice A fast solver whose fill reaches Reactive before the Open still gets FAST, as soon as the Open lands,
    /// and the held queue copy is not attested a second time.
    function test_fast_fillBeforeOpen_upgradedWhenOpenArrives() public {
        _bond(1_000e6);
        StandardOrder memory o = _simpleOrder(100e6);
        vm.recordLogs();
        vm.prank(user);
        escrow.open(o);
        Vm.Log[] memory openLogs = vm.getRecordedLogs();
        bytes32 orderId = escrow.orderIdentifier(o);

        uint32 ts = _fill(orderId, o);
        assertEq(_callbackCount(), 0, "held until the Open is seen");
        _feed(openLogs);
        assertEq(_callbackCount(), 1, "upgraded to FAST on Open");
        assertEq(_tier(0), reactive.TIER_FAST());
        assertEq(_exposure(), 100e6);

        _warpTick(WINDOW + 1);
        assertEq(_callbackCount(), 1, "held copy must not be attested again");
        assertEq(_exposure(), 0, "exposure matured");
        _deliverAll();
        uint256 before = tokenIn.balanceOf(solver);
        _finalise(o, _solve(ts, sid));
        assertEq(tokenIn.balanceOf(solver) - before, 100e6);
    }

    function test_safe_zeroRiskWeightToken() public {
        _bond(1_000e6);
        reactive.setRiskWeight(block.chainid, address(tokenIn), 0);
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        _fill(orderId, o);
        assertEq(_callbackCount(), 0);
        (,, bool eligible,,) = reactive.orders(orderId);
        assertFalse(eligible);
    }

    function test_safe_multiOutput_eachOutputAttested() public {
        _bond(1_000e6);
        MandateOutput[] memory outs = new MandateOutput[](2);
        outs[0] = _output(_snapId(), 50e6);
        outs[1] = _output(_snapId(), 49e6);
        StandardOrder memory o = _order(100e6, outs);
        bytes32 orderId = _open(o);

        uint32 t0 = _fill(orderId, o, 0, sid);
        vm.warp(block.timestamp + 1);
        uint32 t1 = _fill(orderId, o, 1, sid);
        assertEq(_callbackCount(), 0, "multi-output orders are never fast");

        _warpTick(WINDOW + 5);
        assertEq(_callbackCount(), 2);
        _deliverAll();

        InputSettlerBase.SolveParams[] memory sp = new InputSettlerBase.SolveParams[](2);
        sp[0] = InputSettlerBase.SolveParams({ timestamp: t0, solver: sid });
        sp[1] = InputSettlerBase.SolveParams({ timestamp: t1, solver: sid });
        uint256 before = tokenIn.balanceOf(solver);
        _finalise(o, sp);
        assertEq(tokenIn.balanceOf(solver) - before, 100e6);
    }

    function test_safe_queueBoundedPerTick() public {
        reactive.setParams(300_000, 200_000, 3);
        StandardOrder[] memory os = new StandardOrder[](7);
        for (uint256 i; i < 7; ++i) {
            os[i] = _simpleOrder(10e6);
            bytes32 id = _open(os[i]);
            _fill(id, os[i]);
        }
        vm.warp(block.timestamp + WINDOW + 1);
        _warpTick(0);
        assertEq(_callbackCount(), 3);
        _warpTick(10);
        assertEq(_callbackCount(), 6);
        _warpTick(10);
        assertEq(_callbackCount(), 7);
        (uint256 s,,) = reactive.queueSizes();
        assertEq(s, 0);
    }

    function test_poke_processesWithoutCron() public {
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        _fill(orderId, o);
        vm.warp(block.timestamp + WINDOW + 1);
        vm.prank(makeAddr("anyone"));
        reactive.poke();
        assertEq(_callbackCount(), 1);
    }

    function test_cronFromWrongEmitterIgnored() public {
        StandardOrder memory o = _simpleOrder(100e6);
        bytes32 orderId = _open(o);
        _fill(orderId, o);
        vm.warp(block.timestamp + WINDOW + 1);
        IReactive.LogRecord memory r;
        r.chainId = block.chainid;
        r.contractAddress = makeAddr("fakeCron");
        r.topic0 = reactive.CRON10_TOPIC0();
        vm.prank(SYSTEM);
        reactive.react(r);
        assertEq(_callbackCount(), 0);
    }

    // ------------------------------------------------------------------ bonds & withdrawals (S7)

    function test_withdraw_creditDropsAtRequest_approvalWaitsForExposure() public {
        _bond(1_000e6);
        StandardOrder memory a = _simpleOrder(100e6);
        bytes32 ia = _open(a);
        _fill(ia, a); // FAST, exposure 100
        _deliverAll();

        uint64 req = _requestWithdraw(950e6); // credit 50 < exposure 100
        assertEq(reactive.availableCredit(block.chainid, sid), 0);

        // New fills cannot go fast against capital that is leaving.
        StandardOrder memory b = _simpleOrder(40e6);
        bytes32 ib = _open(b);
        _fill(ib, b);
        assertEq(_callbackCount(), 1, "fill b must be SAFE");

        // Cron runs, but the withdrawal is not approvable yet.
        _warpTick(30);
        assertEq(_callbackCount(), 1);
        vm.prank(solver);
        vm.expectRevert(SolverBondVault.NotApproved.selector);
        vault.withdraw(req);

        // After the window: exposure matures, b's SAFE attestation releases, withdrawal is approved.
        _warpTick(WINDOW);
        assertEq(_exposure(), 0);
        bool sawApprove;
        for (uint256 i = 1; i < _callbackCount(); ++i) {
            if (_selector(i) == SnapbackOracle.approveWithdraw.selector) sawApprove = true;
        }
        assertTrue(sawApprove, "approval not requested");
        _deliverAll();

        uint256 before = tokenIn.balanceOf(solver);
        vm.recordLogs();
        vm.prank(solver);
        vault.withdraw(req);
        _feed(vm.getRecordedLogs());
        assertEq(tokenIn.balanceOf(solver) - before, 950e6);
        (uint128 bond, uint128 pending,) = reactive.bonds(block.chainid, sid);
        assertEq(bond, 50e6);
        assertEq(pending, 0);
    }

    function test_withdraw_approvedImmediatelyWhenNoExposure() public {
        _bond(500e6);
        uint64 req = _requestWithdraw(200e6);
        assertTrue(reactive.cronActive());
        _warpTick(10);
        assertEq(_selector(0), SnapbackOracle.approveWithdraw.selector);
        _deliverAll();
        vm.prank(solver);
        vault.withdraw(req);
        assertEq(vault.bondOf(solver), 300e6);
    }

    function test_withdraw_cannotExceedFreeBond() public {
        _bond(100e6);
        _requestWithdraw(80e6);
        vm.prank(solver);
        vm.expectRevert(abi.encodeWithSelector(SolverBondVault.InsufficientFreeBond.selector, 30e6, 20e6));
        vault.requestWithdraw(30e6);
    }

    function test_staleBondStateIgnored() public {
        _bond(100e6);
        IReactive.LogRecord memory r;
        r.chainId = block.chainid;
        r.contractAddress = address(vault);
        r.topic0 = reactive.BOND_STATE_TOPIC0();
        r.topic1 = uint256(sid);
        r.data = abi.encode(uint256(1_000_000e6), uint256(0), uint64(1)); // replay of seq 1 with a forged amount
        vm.prank(SYSTEM);
        reactive.react(r);
        (uint128 bond,,) = reactive.bonds(block.chainid, sid);
        assertEq(bond, 100e6);
    }

    function test_slash_guardianOnly_andMirrored() public {
        _bond(100e6);
        vm.expectRevert(SolverBondVault.NotGuardian.selector);
        vault.slash(solver, 10e6, user, bytes32(0));

        vm.recordLogs();
        vm.prank(guardian);
        vault.slash(solver, 60e6, user, keccak256("reorged fill"));
        _feed(vm.getRecordedLogs());
        (uint128 bond,,) = reactive.bonds(block.chainid, sid);
        assertEq(bond, 40e6);
        assertEq(reactive.availableCredit(block.chainid, sid), 40e6);
    }

    function test_vault_setOracleOnce() public {
        vm.expectRevert(SolverBondVault.OracleAlreadySet.selector);
        vault.setOracle(address(1));
    }

    // ------------------------------------------------------------------ invariant S6 (fuzz)

    /// @notice Whatever the bond and order sizes, fast-tier exposure never exceeds the solver's credit.
    function testFuzz_exposureNeverExceedsCredit(uint96 bond, uint64[5] memory sizes, uint8 withdrawPct) public {
        bond = uint96(bound(bond, 1e6, 10_000e6));
        _bond(bond);
        uint256 w = uint256(bond) * bound(withdrawPct, 0, 100) / 100;
        if (w > 0) _requestWithdraw(w);

        for (uint256 i; i < sizes.length; ++i) {
            uint256 amt = bound(sizes[i], 1e6, 5_000e6);
            StandardOrder memory o = _simpleOrder(amt);
            bytes32 id = _open(o);
            _fill(id, o);

            (uint128 b, uint128 p,) = reactive.bonds(block.chainid, sid);
            assertLe(_exposure(), uint256(b) - uint256(p), "S6 violated");
            if (i == 2) _warpTick(WINDOW + 1); // let some exposure mature mid-sequence
        }
    }
}
