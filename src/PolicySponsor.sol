// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Call, PaymentContext, ISponsor, IERC165} from "./ISponsor.sol";

/// @title PolicySponsor
/// @notice Reusable `willPay` policy for Pharos native sponsored transactions (type 0x53).
///         It protects a SponsorRegistry vault from unauthorized use and quota draining with:
///           * (target, selector) allowlist, exactly one call, bounded value
///           * per-tx gas-limit cap and max-fee cap (inflated limits cannot lock the budget)
///           * per-sender quota + cooldown for enrolled senders
///           * single-use EIP-712 vouchers carried in `payerData` (off-chain authorization)
///           * a global sponsored-tx budget
///
/// @dev Protocol facts this contract relies on (pharos-proposal/sponsored_transaction.md):
///      - The protocol calls `willPay` with `msg.sender == ctx.sender` (the tx sender), non-static,
///        zero value. So `msg.sender` is NOT a protocol identity; anyone can also call `willPay`
///        directly. We therefore require `msg.sender == ctx.sender`, so nobody can burn another
///        account's quota/vouchers by calling `willPay` with a forged context.
///      - State written in an accepted `willPay` persists even if the tx body later reverts. That is
///        why an application revert still consumes quota here, matching the protocol fee rule.
///      - A rejected authorization (revert or non-`true` return) makes the tx invalid: no inclusion,
///        no quota use, no state change.
///      - The registry probes ERC-165 (0x01ffc9a7 true, 0xffffffff false, 0x1e0cf379 true) on deposit.
contract PolicySponsor is ISponsor, IERC165 {
    // ---------------------------------------------------------------- types

    enum Reason {
        OK,
        WRONG_CHAIN,
        CALLER_NOT_SENDER,
        BAD_CALL_COUNT,
        VALUE_NOT_ALLOWED,
        TARGET_SELECTOR_NOT_ALLOWED,
        GAS_LIMIT_TOO_HIGH,
        FEE_TOO_HIGH,
        GLOBAL_BUDGET_EXHAUSTED,
        SENDER_NOT_ENROLLED,
        QUOTA_EXHAUSTED,
        COOLDOWN_ACTIVE,
        VOUCHER_MALFORMED,
        VOUCHER_SENDER_MISMATCH,
        VOUCHER_CALL_MISMATCH,
        VOUCHER_GAS_EXCEEDED,
        VOUCHER_EXPIRED,
        VOUCHER_USED,
        VOUCHER_BAD_SIGNATURE
    }

    /// @dev Signed off-chain by `voucherSigner`; carried in payerData as abi.encode(Voucher, bytes signature).
    struct Voucher {
        address sender; // the only account that may use it
        address target; // the one call target it permits
        bytes4 selector; // the one function selector it permits
        uint64 nonce; // must equal the sponsored tx nonce (binds to one tx slot)
        uint64 maxGas; // gas limit ceiling the issuer approved
        uint64 deadline; // unix seconds
    }

    struct Account {
        bool enrolled;
        uint64 quota; // remaining sponsored txs
        uint64 lastUsed; // unix seconds of last accepted tx
    }

    // --------------------------------------------------------------- storage

    address public owner;
    address public voucherSigner;

    uint64 public maxGasLimit; // ctx.gasLimit must be <= this
    uint256 public maxFeePerGasCap; // ctx.maxFeePerGas must be <= this
    uint256 public maxValue; // ctx.calls[0].value must be <= this (default 0)
    uint64 public cooldown; // seconds between accepted txs of one enrolled sender (0 = off)
    uint256 public globalRemaining; // total sponsored txs this policy will still accept

    mapping(address => mapping(bytes4 => bool)) public allowed; // target => selector => ok
    mapping(address => Account) public accounts;
    mapping(bytes32 => bool) public voucherUsed; // EIP-712 digest => used

    bytes32 public constant VOUCHER_TYPEHASH =
        keccak256("Voucher(address sender,address target,bytes4 selector,uint64 nonce,uint64 maxGas,uint64 deadline)");
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    uint256 private constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    // ---------------------------------------------------------------- events/errors

    event Sponsored(
        address indexed sender,
        address indexed target,
        bytes4 selector,
        uint64 nonce,
        bool viaVoucher,
        uint64 senderQuotaLeft,
        uint256 globalLeft
    );
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event VoucherSignerSet(address indexed signer);
    event LimitsSet(uint64 maxGasLimit, uint256 maxFeePerGasCap, uint256 maxValue, uint64 cooldown);
    event GlobalBudgetSet(uint256 remaining);
    event AllowedSet(address indexed target, bytes4 indexed selector, bool ok);
    event Enrolled(address indexed account, uint64 quota);
    event Revoked(address indexed account);

    error NotOwner();
    error ZeroAddress();
    error LengthMismatch();
    error PolicyRejected(Reason reason);
    error CallFailed(bytes returndata);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        address owner_,
        address voucherSigner_,
        uint64 maxGasLimit_,
        uint256 maxFeePerGasCap_,
        uint64 cooldown_,
        uint256 globalBudget_
    ) {
        if (owner_ == address(0)) revert ZeroAddress();
        owner = owner_;
        voucherSigner = voucherSigner_;
        maxGasLimit = maxGasLimit_;
        maxFeePerGasCap = maxFeePerGasCap_;
        cooldown = cooldown_;
        globalRemaining = globalBudget_;
        emit OwnershipTransferred(address(0), owner_);
        emit VoucherSignerSet(voucherSigner_);
        emit LimitsSet(maxGasLimit_, maxFeePerGasCap_, 0, cooldown_);
        emit GlobalBudgetSet(globalBudget_);
    }

    /// @dev Lets the owner move funds into/out of the SponsorRegistry vault (lock, withdraw, ...)
    ///      without this contract hard-coding the registry ABI.
    receive() external payable {}

    // ------------------------------------------------------------ ISponsor

    /// @notice Called by the protocol during validation. Reverts (rejects) unless the policy allows it.
    function willPay(PaymentContext calldata ctx) external returns (bool willing) {
        (Reason r, bytes4 sel, bytes32 key) = _evaluate(ctx, msg.sender);
        if (r != Reason.OK) revert PolicyRejected(r);

        globalRemaining -= 1;

        uint64 left;
        if (key != bytes32(0)) {
            voucherUsed[key] = true;
        } else {
            Account storage a = accounts[ctx.sender];
            a.quota -= 1;
            a.lastUsed = uint64(block.timestamp);
            left = a.quota;
        }

        emit Sponsored(ctx.sender, ctx.calls[0].to, sel, ctx.nonce, key != bytes32(0), left, globalRemaining);
        return true;
    }

    /// @notice Read-only dry run: what would `willPay` say if `caller` called it with `ctx`?
    ///         Use with eth_call (from = ctx.sender) for preflight checks.
    function preview(PaymentContext calldata ctx, address caller) external view returns (Reason) {
        (Reason r,,) = _evaluate(ctx, caller);
        return r;
    }

    // ------------------------------------------------------------- ERC-165

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 || interfaceId == type(ISponsor).interfaceId;
    }

    // ------------------------------------------------------ voucher helpers

    function domainSeparator() public view returns (bytes32) {
        return keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("PolicySponsor"), keccak256("1"), block.chainid, address(this))
        );
    }

    function voucherDigest(Voucher memory v) public view returns (bytes32) {
        bytes32 structHash =
            keccak256(abi.encode(VOUCHER_TYPEHASH, v.sender, v.target, v.selector, v.nonce, v.maxGas, v.deadline));
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator(), structHash));
    }

    // ------------------------------------------------------- policy checks

    function _evaluate(PaymentContext calldata ctx, address caller)
        internal
        view
        returns (Reason, bytes4, bytes32)
    {
        (Reason r, bytes4 sel) = _checkCommon(ctx, caller);
        if (r != Reason.OK) return (r, sel, bytes32(0));

        if (ctx.payerData.length == 0) {
            return (_checkEnrolled(ctx.sender), sel, bytes32(0));
        }
        (Reason vr, bytes32 key) = _checkVoucher(ctx, sel);
        return (vr, sel, key);
    }

    function _checkCommon(PaymentContext calldata ctx, address caller) internal view returns (Reason, bytes4) {
        if (ctx.chainId != block.chainid) return (Reason.WRONG_CHAIN, bytes4(0));
        if (caller != ctx.sender) return (Reason.CALLER_NOT_SENDER, bytes4(0));
        if (ctx.calls.length != 1) return (Reason.BAD_CALL_COUNT, bytes4(0));

        Call calldata c = ctx.calls[0];
        if (c.value > maxValue) return (Reason.VALUE_NOT_ALLOWED, bytes4(0));
        if (c.data.length < 4) return (Reason.TARGET_SELECTOR_NOT_ALLOWED, bytes4(0));

        bytes4 sel = bytes4(c.data[:4]);
        if (!allowed[c.to][sel]) return (Reason.TARGET_SELECTOR_NOT_ALLOWED, sel);
        if (ctx.gasLimit > maxGasLimit) return (Reason.GAS_LIMIT_TOO_HIGH, sel);
        if (ctx.maxFeePerGas > maxFeePerGasCap) return (Reason.FEE_TOO_HIGH, sel);
        if (globalRemaining == 0) return (Reason.GLOBAL_BUDGET_EXHAUSTED, sel);
        return (Reason.OK, sel);
    }

    function _checkEnrolled(address sender) internal view returns (Reason) {
        Account storage a = accounts[sender];
        if (!a.enrolled) return Reason.SENDER_NOT_ENROLLED;
        if (a.quota == 0) return Reason.QUOTA_EXHAUSTED;
        if (cooldown != 0 && a.lastUsed != 0 && block.timestamp < uint256(a.lastUsed) + uint256(cooldown)) {
            return Reason.COOLDOWN_ACTIVE;
        }
        return Reason.OK;
    }

    function _checkVoucher(PaymentContext calldata ctx, bytes4 sel) internal view returns (Reason, bytes32) {
        // 6 static words + offset word + length word = 256 bytes minimum
        if (ctx.payerData.length < 256) return (Reason.VOUCHER_MALFORMED, bytes32(0));

        (Voucher memory v, bytes memory sig) = abi.decode(ctx.payerData, (Voucher, bytes));
        Call calldata c = ctx.calls[0];

        if (v.sender != ctx.sender) return (Reason.VOUCHER_SENDER_MISMATCH, bytes32(0));
        if (v.target != c.to || v.selector != sel || v.nonce != ctx.nonce) {
            return (Reason.VOUCHER_CALL_MISMATCH, bytes32(0));
        }
        if (ctx.gasLimit > v.maxGas) return (Reason.VOUCHER_GAS_EXCEEDED, bytes32(0));
        if (block.timestamp > v.deadline) return (Reason.VOUCHER_EXPIRED, bytes32(0));

        bytes32 digest = voucherDigest(v);
        if (voucherUsed[digest]) return (Reason.VOUCHER_USED, bytes32(0));

        address signer = _recover(digest, sig);
        if (signer == address(0) || signer != voucherSigner) return (Reason.VOUCHER_BAD_SIGNATURE, bytes32(0));
        return (Reason.OK, digest);
    }

    function _recover(bytes32 digest, bytes memory sig) internal pure returns (address) {
        if (sig.length != 65) return address(0);
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := mload(add(sig, 32))
            s := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
        if (v < 27) v += 27;
        if (v != 27 && v != 28) return address(0);
        if (uint256(s) > HALF_N) return address(0);
        return ecrecover(digest, v, r, s);
    }

    // ----------------------------------------------------------- owner API

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    function setVoucherSigner(address signer) external onlyOwner {
        voucherSigner = signer;
        emit VoucherSignerSet(signer);
    }

    function setLimits(uint64 maxGasLimit_, uint256 maxFeePerGasCap_, uint256 maxValue_, uint64 cooldown_)
        external
        onlyOwner
    {
        maxGasLimit = maxGasLimit_;
        maxFeePerGasCap = maxFeePerGasCap_;
        maxValue = maxValue_;
        cooldown = cooldown_;
        emit LimitsSet(maxGasLimit_, maxFeePerGasCap_, maxValue_, cooldown_);
    }

    function setGlobalBudget(uint256 remaining) external onlyOwner {
        globalRemaining = remaining;
        emit GlobalBudgetSet(remaining);
    }

    function setAllowed(address target, bytes4 selector, bool ok) external onlyOwner {
        allowed[target][selector] = ok;
        emit AllowedSet(target, selector, ok);
    }

    function setAllowedBatch(address[] calldata targets, bytes4[] calldata selectors, bool ok) external onlyOwner {
        if (targets.length != selectors.length) revert LengthMismatch();
        for (uint256 i = 0; i < targets.length; i++) {
            allowed[targets[i]][selectors[i]] = ok;
            emit AllowedSet(targets[i], selectors[i], ok);
        }
    }

    /// @notice Enroll senders with a fixed quota (overwrites any previous quota).
    function enroll(address[] calldata who, uint64 quota) external onlyOwner {
        for (uint256 i = 0; i < who.length; i++) {
            accounts[who[i]] = Account({enrolled: true, quota: quota, lastUsed: accounts[who[i]].lastUsed});
            emit Enrolled(who[i], quota);
        }
    }

    function revoke(address who) external onlyOwner {
        accounts[who].enrolled = false;
        accounts[who].quota = 0;
        emit Revoked(who);
    }

    /// @notice Escape hatch for vault management (e.g. SponsorRegistry lock/withdraw) from this contract.
    function ownerCall(address to, uint256 value, bytes calldata data)
        external
        payable
        onlyOwner
        returns (bytes memory ret)
    {
        bool ok;
        (ok, ret) = to.call{value: value}(data);
        if (!ok) revert CallFailed(ret);
    }
}
