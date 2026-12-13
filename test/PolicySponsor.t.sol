// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {PolicySponsor} from "../src/PolicySponsor.sol";
import {ReferenceApp} from "../src/ReferenceApp.sol";
import {Call, PaymentContext, ISponsor} from "../src/ISponsor.sol";

/// @dev The protocol calls willPay with msg.sender == ctx.sender, so every "protocol" call in
///      these tests is `vm.prank(sender)`. Rejections are reverts; Forge rolls state back on revert,
///      so the "no quota consumed" assertions below mirror what an invalid sponsored tx does on-chain.
contract PolicySponsorTest is Test {
    PolicySponsor sp;
    ReferenceApp app;

    address owner = address(0x0123);
    uint256 signerPk = 0x5163;
    uint256 otherPk = 0x7777;
    address signer;

    address A = address(0xA);
    address B = address(0xB);
    address C = address(0xC); // never enrolled: zero quota

    uint64 constant GAS_CAP = 200_000;
    uint256 constant FEE_CAP = 100 gwei;

    function setUp() public {
        vm.warp(1_000_000);
        signer = vm.addr(signerPk);
        app = new ReferenceApp();
        sp = new PolicySponsor(owner, signer, GAS_CAP, FEE_CAP, 0, 100);

        vm.startPrank(owner);
        sp.setAllowed(address(app), ReferenceApp.ping.selector, true);
        address[] memory who = new address[](2);
        who[0] = A;
        who[1] = B;
        sp.enroll(who, 3);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- helpers

    function _ctx(
        address sender,
        uint64 nonce,
        uint64 gas,
        address to,
        uint256 value,
        bytes memory data,
        bytes memory payerData
    ) internal view returns (PaymentContext memory ctx) {
        Call[] memory calls = new Call[](1);
        calls[0] = Call({to: to, value: value, data: data});
        ctx = PaymentContext({
            chainId: block.chainid,
            sender: sender,
            nonce: nonce,
            gasLimit: gas,
            maxFeePerGas: 10 gwei,
            maxPriorityFeePerGas: 1 gwei,
            calls: calls,
            payerData: payerData
        });
    }

    function _ping(address sender, uint256 n) internal view returns (PaymentContext memory) {
        return _ctx(sender, 0, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.ping, (n)), "");
    }

    function _voucher(
        address sender,
        address target,
        bytes4 sel,
        uint64 nonce,
        uint64 maxGas,
        uint64 deadline,
        uint256 pk
    ) internal view returns (bytes memory) {
        PolicySponsor.Voucher memory v = PolicySponsor.Voucher(sender, target, sel, nonce, maxGas, deadline);
        (uint8 vv, bytes32 r, bytes32 s) = vm.sign(pk, sp.voucherDigest(v));
        return abi.encode(v, abi.encodePacked(r, s, vv));
    }

    function _reject(PolicySponsor.Reason r) internal {
        vm.expectRevert(abi.encodeWithSelector(PolicySponsor.PolicyRejected.selector, r));
    }

    function _quota(address who) internal view returns (uint64 q) {
        (, q,) = sp.accounts(who);
    }

    // ----------------------------------------------------------- interface

    function test_interfaceIdMatchesRegistryProbe() public view {
        assertEq(ISponsor.willPay.selector, bytes4(0x1e0cf379));
        assertTrue(sp.supportsInterface(0x01ffc9a7));
        assertFalse(sp.supportsInterface(0xffffffff));
        assertTrue(sp.supportsInterface(0x1e0cf379));
    }

    // --------------------------------------------------- enrolled-sender path

    function test_enrolledSenderAcceptedAndQuotaDecrements() public {
        vm.prank(A);
        assertTrue(sp.willPay(_ping(A, 1)));
        assertEq(_quota(A), 2);
        assertEq(_quota(B), 3);
        assertEq(sp.globalRemaining(), 99);
    }

    function test_emitsSponsoredEvent() public {
        vm.expectEmit(true, true, false, true);
        emit PolicySponsor.Sponsored(A, address(app), ReferenceApp.ping.selector, 0, false, 2, 99);
        vm.prank(A);
        sp.willPay(_ping(A, 1));
    }

    function test_unenrolledAccountCIsRejected() public {
        _reject(PolicySponsor.Reason.SENDER_NOT_ENROLLED);
        vm.prank(C);
        sp.willPay(_ping(C, 1));
    }

    function test_quotaExhaustionDoesNotTouchOtherAccounts() public {
        for (uint256 i = 0; i < 3; i++) {
            vm.prank(A);
            sp.willPay(_ping(A, 1));
        }
        assertEq(_quota(A), 0);

        _reject(PolicySponsor.Reason.QUOTA_EXHAUSTED);
        vm.prank(A);
        sp.willPay(_ping(A, 1));

        // B's reserved quota is intact and still usable (the "Account B control")
        assertEq(_quota(B), 3);
        vm.prank(B);
        assertTrue(sp.willPay(_ping(B, 1)));
        assertEq(_quota(B), 2);
    }

    function test_cooldown() public {
        vm.prank(owner);
        sp.setLimits(GAS_CAP, FEE_CAP, 0, 60);

        vm.prank(A);
        sp.willPay(_ping(A, 1));

        _reject(PolicySponsor.Reason.COOLDOWN_ACTIVE);
        vm.prank(A);
        sp.willPay(_ping(A, 1));

        vm.warp(block.timestamp + 60);
        vm.prank(A);
        assertTrue(sp.willPay(_ping(A, 1)));
    }

    function test_globalBudget() public {
        vm.prank(owner);
        sp.setGlobalBudget(1);

        vm.prank(A);
        sp.willPay(_ping(A, 1));

        _reject(PolicySponsor.Reason.GLOBAL_BUDGET_EXHAUSTED);
        vm.prank(B);
        sp.willPay(_ping(B, 1));
    }

    // ------------------------------------------ A. identity and call isolation

    function test_callerMustBeCtxSender_noForgedQuotaBurn() public {
        // C tries to call willPay claiming to be A: would burn A's quota if not blocked.
        _reject(PolicySponsor.Reason.CALLER_NOT_SENDER);
        vm.prank(C);
        sp.willPay(_ping(A, 1));
        assertEq(_quota(A), 3);
    }

    function test_wrongTargetRejected() public {
        PaymentContext memory ctx = _ctx(A, 0, 100_000, address(0xdead), 0, abi.encodeCall(ReferenceApp.ping, (1)), "");
        _reject(PolicySponsor.Reason.TARGET_SELECTOR_NOT_ALLOWED);
        vm.prank(A);
        sp.willPay(ctx);
        assertEq(_quota(A), 3);
    }

    function test_wrongSelectorRejected() public {
        PaymentContext memory ctx = _ctx(A, 0, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.pong, (1)), "");
        _reject(PolicySponsor.Reason.TARGET_SELECTOR_NOT_ALLOWED);
        vm.prank(A);
        sp.willPay(ctx);
        assertEq(_quota(A), 3);
    }

    function test_shortCalldataRejected() public {
        PaymentContext memory ctx = _ctx(A, 0, 100_000, address(app), 0, hex"1234", "");
        _reject(PolicySponsor.Reason.TARGET_SELECTOR_NOT_ALLOWED);
        vm.prank(A);
        sp.willPay(ctx);
    }

    function test_nonzeroValueRejected() public {
        PaymentContext memory ctx = _ctx(A, 0, 100_000, address(app), 1, abi.encodeCall(ReferenceApp.ping, (1)), "");
        _reject(PolicySponsor.Reason.VALUE_NOT_ALLOWED);
        vm.prank(A);
        sp.willPay(ctx);
        assertEq(_quota(A), 3);
    }

    function test_gasLimitAboveCapRejected() public {
        PaymentContext memory ctx =
            _ctx(A, 0, GAS_CAP + 1, address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)), "");
        _reject(PolicySponsor.Reason.GAS_LIMIT_TOO_HIGH);
        vm.prank(A);
        sp.willPay(ctx);

        ctx.gasLimit = GAS_CAP; // boundary value is fine
        vm.prank(A);
        assertTrue(sp.willPay(ctx));
    }

    function test_feeAboveCapRejected() public {
        PaymentContext memory ctx = _ping(A, 1);
        ctx.maxFeePerGas = FEE_CAP + 1;
        _reject(PolicySponsor.Reason.FEE_TOO_HIGH);
        vm.prank(A);
        sp.willPay(ctx);
    }

    function test_wrongChainRejected() public {
        PaymentContext memory ctx = _ping(A, 1);
        ctx.chainId = block.chainid + 1;
        _reject(PolicySponsor.Reason.WRONG_CHAIN);
        vm.prank(A);
        sp.willPay(ctx);
    }

    function test_twoCallsRejected() public {
        PaymentContext memory ctx = _ping(A, 1);
        Call[] memory two = new Call[](2);
        two[0] = ctx.calls[0];
        two[1] = ctx.calls[0];
        ctx.calls = two;
        _reject(PolicySponsor.Reason.BAD_CALL_COUNT);
        vm.prank(A);
        sp.willPay(ctx);
    }

    // ------------------------------------------------------- voucher path

    function test_voucherAcceptedForUnenrolledSender_doesNotTouchQuota() public {
        bytes memory pd = _voucher(C, address(app), ReferenceApp.ping.selector, 7, 100_000, uint64(block.timestamp + 1 hours), signerPk);
        PaymentContext memory ctx = _ctx(C, 7, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)), pd);

        vm.prank(C);
        assertTrue(sp.willPay(ctx));
        assertEq(_quota(C), 0);
        assertEq(_quota(A), 3);
        assertEq(_quota(B), 3);
        assertEq(sp.globalRemaining(), 99);
    }

    function test_voucherIsSingleUse() public {
        bytes memory pd = _voucher(C, address(app), ReferenceApp.ping.selector, 7, 100_000, uint64(block.timestamp + 1 hours), signerPk);
        PaymentContext memory ctx = _ctx(C, 7, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)), pd);

        vm.prank(C);
        sp.willPay(ctx);

        _reject(PolicySponsor.Reason.VOUCHER_USED);
        vm.prank(C);
        sp.willPay(ctx);
    }

    function test_accountCCannotUseAccountAVoucher() public {
        // identity claim through payerData: voucher names A, but the tx sender (recovered by the protocol) is C
        bytes memory pd = _voucher(A, address(app), ReferenceApp.ping.selector, 0, 100_000, uint64(block.timestamp + 1 hours), signerPk);
        PaymentContext memory ctx = _ctx(C, 0, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)), pd);

        _reject(PolicySponsor.Reason.VOUCHER_SENDER_MISMATCH);
        vm.prank(C);
        sp.willPay(ctx);

        // A's voucher is not burned and A's/B's quotas are untouched
        assertEq(_quota(A), 3);
        assertEq(_quota(B), 3);
        PaymentContext memory ctxA = _ctx(A, 0, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)), pd);
        vm.prank(A);
        assertTrue(sp.willPay(ctxA));
    }

    function test_voucherBoundToTargetAndSelector() public {
        vm.prank(owner);
        sp.setAllowed(address(app), ReferenceApp.pong.selector, true); // allowed by policy, but not by this voucher

        bytes memory pd = _voucher(C, address(app), ReferenceApp.ping.selector, 0, 100_000, uint64(block.timestamp + 1 hours), signerPk);
        PaymentContext memory ctx = _ctx(C, 0, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.pong, (1)), pd);

        _reject(PolicySponsor.Reason.VOUCHER_CALL_MISMATCH);
        vm.prank(C);
        sp.willPay(ctx);
    }

    function test_voucherBoundToNonce() public {
        bytes memory pd = _voucher(C, address(app), ReferenceApp.ping.selector, 5, 100_000, uint64(block.timestamp + 1 hours), signerPk);
        PaymentContext memory ctx = _ctx(C, 6, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)), pd);
        _reject(PolicySponsor.Reason.VOUCHER_CALL_MISMATCH);
        vm.prank(C);
        sp.willPay(ctx);
    }

    function test_voucherGasCeiling() public {
        bytes memory pd = _voucher(C, address(app), ReferenceApp.ping.selector, 0, 50_000, uint64(block.timestamp + 1 hours), signerPk);
        PaymentContext memory ctx = _ctx(C, 0, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)), pd);
        _reject(PolicySponsor.Reason.VOUCHER_GAS_EXCEEDED);
        vm.prank(C);
        sp.willPay(ctx);
    }

    function test_voucherExpired() public {
        bytes memory pd = _voucher(C, address(app), ReferenceApp.ping.selector, 0, 100_000, uint64(block.timestamp + 10), signerPk);
        PaymentContext memory ctx = _ctx(C, 0, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)), pd);
        vm.warp(block.timestamp + 11);
        _reject(PolicySponsor.Reason.VOUCHER_EXPIRED);
        vm.prank(C);
        sp.willPay(ctx);
    }

    function test_voucherWrongSigner() public {
        bytes memory pd = _voucher(C, address(app), ReferenceApp.ping.selector, 0, 100_000, uint64(block.timestamp + 1 hours), otherPk);
        PaymentContext memory ctx = _ctx(C, 0, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)), pd);
        _reject(PolicySponsor.Reason.VOUCHER_BAD_SIGNATURE);
        vm.prank(C);
        sp.willPay(ctx);
    }

    function test_malformedPayerData() public {
        PaymentContext memory ctx = _ctx(C, 0, 100_000, address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)), hex"1234");
        _reject(PolicySponsor.Reason.VOUCHER_MALFORMED);
        vm.prank(C);
        sp.willPay(ctx);
    }

    // -------------------------------------------------------------- preview

    function test_previewMatchesWillPay() public {
        assertEq(uint8(sp.preview(_ping(A, 1), A)), uint8(PolicySponsor.Reason.OK));
        assertEq(uint8(sp.preview(_ping(C, 1), C)), uint8(PolicySponsor.Reason.SENDER_NOT_ENROLLED));
        assertEq(uint8(sp.preview(_ping(A, 1), C)), uint8(PolicySponsor.Reason.CALLER_NOT_SENDER));
        assertEq(_quota(A), 3); // preview never writes
    }

    // ---------------------------------------------------------- owner / admin

    function test_onlyOwnerAdmin() public {
        vm.startPrank(C);
        vm.expectRevert(PolicySponsor.NotOwner.selector);
        sp.setAllowed(address(app), ReferenceApp.pong.selector, true);
        vm.expectRevert(PolicySponsor.NotOwner.selector);
        sp.setGlobalBudget(1e18);
        vm.expectRevert(PolicySponsor.NotOwner.selector);
        sp.ownerCall(address(app), 0, "");
        vm.stopPrank();
    }

    function test_ownerCallForwards() public {
        vm.prank(owner);
        sp.ownerCall(address(app), 0, abi.encodeCall(ReferenceApp.ping, (1)));

        vm.prank(owner);
        vm.expectRevert();
        sp.ownerCall(address(app), 0, abi.encodeCall(ReferenceApp.ping, (0)));
    }

    function test_revokeZeroesQuota() public {
        vm.prank(owner);
        sp.revoke(A);
        _reject(PolicySponsor.Reason.SENDER_NOT_ENROLLED);
        vm.prank(A);
        sp.willPay(_ping(A, 1));
    }
}
