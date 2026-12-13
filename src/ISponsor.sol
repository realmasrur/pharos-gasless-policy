// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice One call of a sponsored transaction. The protocol always passes exactly one.
struct Call {
    address to; // zero address for contract creation
    uint256 value;
    bytes data;
}

/// @notice The 8-field context Pharos passes to `willPay` (see pharos-proposal / sponsored_transaction.md).
struct PaymentContext {
    uint256 chainId;
    address sender; // recovered from the tx signature; also msg.sender of willPay
    uint64 nonce; // sender nonce of the sponsored tx
    uint64 gasLimit;
    uint256 maxFeePerGas;
    uint256 maxPriorityFeePerGas;
    Call[] calls; // exactly one element
    bytes payerData; // opaque, supplied by the sender inside the signed tx
}

interface IERC165 {
    function supportsInterface(bytes4 interfaceId) external view returns (bool);
}

/// @dev interfaceId == selector of willPay == 0x1e0cf379 (the SponsorRegistry probes for it on deposit).
interface ISponsor {
    function willPay(PaymentContext calldata ctx) external returns (bool willing);
}
