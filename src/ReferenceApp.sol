// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Stand-in for the challenge's reference application: positive integers succeed,
///         0 reverts at application level. `pong` exists only so tests can use a selector
///         that the sponsor policy does NOT allow.
contract ReferenceApp {
    event Ping(address indexed who, uint256 n);

    function ping(uint256 n) external {
        require(n > 0, "zero");
        emit Ping(msg.sender, n);
    }

    function pong(uint256 n) external {
        emit Ping(msg.sender, n);
    }
}
