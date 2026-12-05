// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test, Vm } from "forge-std/Test.sol";

import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";

import { InputSettlerBase } from "oif/input/InputSettlerBase.sol";
import { InputSettlerEscrow } from "oif/input/escrow/InputSettlerEscrow.sol";
import { MandateOutput } from "oif/input/types/MandateOutputType.sol";
import { StandardOrder } from "oif/input/types/StandardOrderType.sol";
import { OutputSettlerSimple } from "oif/output/simple/OutputSettlerSimple.sol";

import { TestUSD } from "../../src/mocks/TestUSD.sol";
import { SnapbackOracle } from "../../src/origin/SnapbackOracle.sol";
import { SolverBondVault } from "../../src/origin/SolverBondVault.sol";
import { SnapbackReactive } from "../../src/reactive/SnapbackReactive.sol";
import { MockSystem } from "../mocks/MockSystem.sol";

/// @notice Shared fixture: real OIF escrow + output settler, Snapback contracts, simulated Reactive system and proxy.
/// Origin and destination are the same local chain. Logs reach `react()` only if MockSystem holds a matching active
/// subscription, so tests also exercise the subscription set.
abstract contract SnapbackTestBase is Test {
    address internal constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address internal constant LEGACY_SYSTEM = 0x0000000000000000000000000000000000fffFfF;

    address internal proxy = makeAddr("callbackProxy");
    address internal user = makeAddr("user");
    address internal solver = makeAddr("solver");
    address internal guardian = makeAddr("guardian");

    MockSystem internal sys;
    SnapbackReactive internal reactive;
    SnapbackOracle internal oracle;
    SolverBondVault internal vault;
    InputSettlerEscrow internal escrow;
    OutputSettlerSimple internal outputSettler;
    TestUSD internal tokenIn; // origin token, also the bond token
    TestUSD internal tokenOut; // destination token

    uint256 internal delivered; // index of the next callback to deliver
    uint256 internal nonce;

    uint256 internal constant WINDOW = 120;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        vm.etch(SYSTEM, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM));

        tokenIn = new TestUSD();
        tokenOut = new TestUSD();
        escrow = new InputSettlerEscrow();
        outputSettler = new OutputSettlerSimple();

        reactive = new SnapbackReactive();
        vault = new SolverBondVault(tokenIn, guardian);
        oracle = new SnapbackOracle(IPayable(payable(proxy)), address(reactive), vault, address(escrow));
        vault.setOracle(address(oracle));

        reactive.registerOrigin(block.chainid, address(escrow), address(oracle), address(vault));
        reactive.setOutputSettler(block.chainid, address(outputSettler), block.chainid);
        reactive.setRiskWeight(block.chainid, address(tokenIn), 10_000);
        reactive.setSafetyWindow(block.chainid, uint64(WINDOW));

        tokenIn.mint(user, 1_000_000e6);
        tokenIn.mint(solver, 1_000_000e6);
        tokenOut.mint(solver, 1_000_000e6);

        vm.prank(user);
        tokenIn.approve(address(escrow), type(uint256).max);
        vm.startPrank(solver);
        tokenOut.approve(address(outputSettler), type(uint256).max);
        tokenIn.approve(address(vault), type(uint256).max);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------ identifiers

    function _id(address a) internal pure returns (bytes32) {
        return bytes32(uint256(uint160(a)));
    }

    function _snapId() internal view returns (bytes32) {
        return reactive.SNAPBACK_ID();
    }

    // ------------------------------------------------------------------ order building

    function _output(bytes32 oracleId, uint256 amountOut) internal view returns (MandateOutput memory) {
        return MandateOutput({
            oracle: oracleId,
            settler: _id(address(outputSettler)),
            chainId: block.chainid,
            token: _id(address(tokenOut)),
            amount: amountOut,
            recipient: _id(user),
            callbackData: "",
            context: ""
        });
    }

    function _order(uint256 amountIn, MandateOutput[] memory outputs) internal returns (StandardOrder memory o) {
        uint256[2][] memory inputs = new uint256[2][](1);
        inputs[0] = [uint256(uint160(address(tokenIn))), amountIn];
        o = StandardOrder({
            user: user,
            nonce: ++nonce,
            originChainId: block.chainid,
            expires: uint32(block.timestamp + 1 hours),
            fillDeadline: uint32(block.timestamp + 30 minutes),
            inputOracle: address(oracle),
            inputs: inputs,
            outputs: outputs
        });
    }

    function _simpleOrder(uint256 amountIn) internal returns (StandardOrder memory) {
        MandateOutput[] memory outs = new MandateOutput[](1);
        outs[0] = _output(_snapId(), amountIn - amountIn / 1000);
        return _order(amountIn, outs);
    }

    // ------------------------------------------------------------------ actions (each feeds resulting logs)

    function _open(StandardOrder memory o, bool feed) internal returns (bytes32 orderId) {
        vm.recordLogs();
        vm.prank(user);
        escrow.open(o);
        orderId = escrow.orderIdentifier(o);
        if (feed) _feed(vm.getRecordedLogs());
        else vm.getRecordedLogs();
    }

    function _open(StandardOrder memory o) internal returns (bytes32) {
        return _open(o, true);
    }

    function _fill(bytes32 orderId, StandardOrder memory o, uint256 outputIndex, bytes32 solverId)
        internal
        returns (uint32 ts)
    {
        vm.recordLogs();
        vm.prank(solver);
        outputSettler.fill(orderId, o.outputs[outputIndex], o.fillDeadline, abi.encode(solverId));
        ts = uint32(block.timestamp);
        _feed(vm.getRecordedLogs());
    }

    function _fill(bytes32 orderId, StandardOrder memory o) internal returns (uint32) {
        return _fill(orderId, o, 0, _id(solver));
    }

    /// @dev Fills without feeding, so a test can set expectations right before `_feed` (vm.expectEmit binds to the
    /// next call).
    function _fillNoFeed(bytes32 orderId, StandardOrder memory o) internal returns (Vm.Log[] memory) {
        vm.recordLogs();
        vm.prank(solver);
        outputSettler.fill(orderId, o.outputs[0], o.fillDeadline, abi.encode(_id(solver)));
        return vm.getRecordedLogs();
    }

    function _solve(uint32 ts, bytes32 solverId) internal pure returns (InputSettlerBase.SolveParams[] memory sp) {
        sp = new InputSettlerBase.SolveParams[](1);
        sp[0] = InputSettlerBase.SolveParams({ timestamp: ts, solver: solverId });
    }

    function _finalise(StandardOrder memory o, InputSettlerBase.SolveParams[] memory sp) internal {
        vm.recordLogs();
        vm.prank(solver);
        escrow.finalise(o, sp, _id(solver), "");
        _feed(vm.getRecordedLogs());
    }

    function _bond(uint256 amount) internal {
        vm.recordLogs();
        vm.prank(solver);
        vault.deposit(amount);
        _feed(vm.getRecordedLogs());
    }

    function _requestWithdraw(uint256 amount) internal returns (uint64 id) {
        vm.recordLogs();
        vm.prank(solver);
        id = vault.requestWithdraw(amount);
        _feed(vm.getRecordedLogs());
    }

    /// @dev Emits a Cron10 log into react() if the contract is currently subscribed to it.
    function _tick() internal {
        Vm.Log memory l;
        bytes32[] memory topics = new bytes32[](1);
        topics[0] = bytes32(reactive.CRON10_TOPIC0());
        l.topics = topics;
        l.data = abi.encode(block.number);
        l.emitter = LEGACY_SYSTEM;
        Vm.Log[] memory ls = new Vm.Log[](1);
        ls[0] = l;
        _feed(ls);
    }

    /// @dev Emits a Cron100 log (refund cron) into react() if subscribed.
    function _refundTick() internal {
        Vm.Log memory l;
        bytes32[] memory topics = new bytes32[](1);
        topics[0] = bytes32(reactive.CRON100_TOPIC0());
        l.topics = topics;
        l.data = abi.encode(block.number);
        l.emitter = LEGACY_SYSTEM;
        Vm.Log[] memory ls = new Vm.Log[](1);
        ls[0] = l;
        _feed(ls);
    }

    function _warpTick(uint256 secs) internal {
        vm.warp(block.timestamp + secs);
        vm.roll(block.number + 10);
        _tick();
    }

    // ------------------------------------------------------------------ Reactive simulation

    function _rec(Vm.Log memory l, uint256 logIndex) internal view returns (IReactive.LogRecord memory r) {
        r.chainId = block.chainid;
        r.contractAddress = l.emitter;
        r.topic0 = l.topics.length > 0 ? uint256(l.topics[0]) : 0;
        r.topic1 = l.topics.length > 1 ? uint256(l.topics[1]) : 0;
        r.topic2 = l.topics.length > 2 ? uint256(l.topics[2]) : 0;
        r.topic3 = l.topics.length > 3 ? uint256(l.topics[3]) : 0;
        r.data = l.data;
        r.blockNumber = block.number;
        r.opCode = l.topics.length;
        r.logIndex = logIndex;
    }

    function _subscribed(Vm.Log memory l) internal view returns (bool) {
        if (l.topics.length == 0) return false;
        uint256 n = sys.subCount();
        for (uint256 i; i < n; ++i) {
            MockSystem.Sub memory s = sys.sub(i);
            if (!s.active) continue;
            if (s.chainId != 0 && s.chainId != block.chainid) continue;
            if (s.contract_ != address(0) && s.contract_ != l.emitter) continue;
            if (s.topic0 != uint256(l.topics[0])) continue;
            return true;
        }
        return false;
    }

    function _feed(Vm.Log[] memory logs) internal {
        for (uint256 i; i < logs.length; ++i) {
            if (!_subscribed(logs[i])) continue;
            vm.prank(SYSTEM);
            reactive.react(_rec(logs[i], i));
        }
    }

    function _callbackCount() internal view returns (uint256) {
        return sys.callbackCount();
    }

    /// @dev Delivers callback `i` as the proxy would: injects the requester into argument 0.
    function _deliver(uint256 i) internal returns (bool ok, bytes memory ret) {
        MockSystem.Cb memory cb = sys.callback(i);
        bytes memory payload = cb.payload;
        address requester = cb.requester;
        assembly {
            mstore(add(payload, 36), requester)
        }
        vm.prank(proxy);
        (ok, ret) = cb.recipient.call{ gas: cb.gasLimit }(payload);
    }

    /// @dev Delivers every not-yet-delivered callback and requires success.
    function _deliverAll() internal {
        uint256 n = sys.callbackCount();
        for (; delivered < n; ++delivered) {
            (bool ok,) = _deliver(delivered);
            assertTrue(ok, "callback reverted");
        }
    }

    function _selector(uint256 i) internal view returns (bytes4 s) {
        bytes memory p = sys.callback(i).payload;
        assembly {
            s := mload(add(p, 32))
        }
    }

    /// @dev Tier argument (7th) of an attest() callback payload.
    function _tier(uint256 i) internal view returns (uint8) {
        bytes memory p = sys.callback(i).payload;
        uint256 v;
        assembly {
            v := mload(add(p, add(36, mul(32, 6))))
        }
        return uint8(v);
    }
}
