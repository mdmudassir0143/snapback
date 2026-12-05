// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";

/// @notice Stand-in for the Reactive system contract at 0x8888…8888. Records subscriptions and callback requests.
/// @dev Etched into the SYSTEM address in tests, so it must not rely on constructor-initialised storage.
contract MockSystem {
    struct Sub {
        uint256 chainId;
        address contract_;
        uint256 topic0;
        uint256 topic1;
        uint256 topic2;
        uint256 topic3;
        bool active;
    }

    struct Cb {
        address requester;
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

    Sub[] internal _subs;
    Cb[] internal _callbacks;

    function subscribe(uint256 c, address a, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        _subs.push(Sub(c, a, t0, t1, t2, t3, true));
    }

    function unsubscribe(uint256 c, address a, uint256 t0, uint256 t1, uint256 t2, uint256 t3) external {
        for (uint256 i; i < _subs.length; ++i) {
            Sub storage s = _subs[i];
            if (
                s.active && s.chainId == c && s.contract_ == a && s.topic0 == t0 && s.topic1 == t1 && s.topic2 == t2
                    && s.topic3 == t3
            ) s.active = false;
        }
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config_) external {
        _callbacks.push(Cb(msg.sender, config_.chainId, config_.recipient, config_.gasLimit, config_.payload));
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    receive() external payable { }

    // ---- test helpers

    function subCount() external view returns (uint256) {
        return _subs.length;
    }

    function sub(uint256 i) external view returns (Sub memory) {
        return _subs[i];
    }

    function callbackCount() external view returns (uint256) {
        return _callbacks.length;
    }

    function callback(uint256 i) external view returns (Cb memory) {
        return _callbacks[i];
    }
}
