# Submission proof

Track 1: PolicySponsor (custom willPay policy).
PolicySponsor: 0x32B5B3027799495A3A58f2f96e3DdC82F8504E4E
ReferenceApp: 0x72124f98aa2dfcE7EcaEa7fB6495eb868ef8A060
Vault deposit tx (lockFor): 0x471a8f26a73c10efdfacfe10bddd3e3bcbc5c5132e820eea5d599e855203b848
Chain: Pharos Atlantic 688689

# Reproducible policy decisions (read-only `eth_call`)

PolicySponsor `0x32B5B3027799495A3A58f2f96e3DdC82F8504E4E`, ReferenceApp `0x72124f98aa2dfcE7EcaEa7fB6495eb868ef8A060`, chain 688689, read at block 34550325. Nothing was sent; quotas before and after are identical.
Reproduce: `node scripts/policy-evidence.mjs preview`

| Case | Caller | Input (call) | Decision | Expected |
|---|---|---|---|---|
| OK_B_CONTROL | 0x3f54b8…029a | to 0x72124f…A060, sel 0x773acdef, value 0, gas 150000, ctx.sender 0x3f54b8…029a | **OK** | OK ✓ |
| OK_A | 0xaa2172…4a4f | to 0x72124f…A060, sel 0x773acdef, value 0, gas 150000, ctx.sender 0xaa2172…4a4f | **OK** | OK ✓ |
| A1_C_CLAIMS_A_ID | 0xb67cf3…2ead | to 0x72124f…A060, sel 0x773acdef, value 0, gas 150000, ctx.sender 0xb67cf3…2ead, payerData voucher(A) | **VOUCHER_SENDER_MISMATCH** | VOUCHER_SENDER_MISMATCH ✓ |
| A1_C_FORGES_A_CTX | 0xb67cf3…2ead | to 0x72124f…A060, sel 0x773acdef, value 0, gas 150000, ctx.sender 0xaa2172…4a4f | **CALLER_NOT_SENDER** | CALLER_NOT_SENDER ✓ |
| A1B_C_ZERO_QUOTA | 0xb67cf3…2ead | to 0x72124f…A060, sel 0x773acdef, value 0, gas 150000, ctx.sender 0xb67cf3…2ead | **SENDER_NOT_ENROLLED** | SENDER_NOT_ENROLLED ✓ |
| A2A_TARGET | 0xaa2172…4a4f | to 0x32B5B3…4E4E, sel 0x773acdef, value 0, gas 150000, ctx.sender 0xaa2172…4a4f | **TARGET_SELECTOR_NOT_ALLOWED** | TARGET_SELECTOR_NOT_ALLOWED ✓ |
| A2B_SELECTOR | 0xaa2172…4a4f | to 0x72124f…A060, sel 0x13ceedb7, value 0, gas 150000, ctx.sender 0xaa2172…4a4f | **TARGET_SELECTOR_NOT_ALLOWED** | TARGET_SELECTOR_NOT_ALLOWED ✓ |
| A3A_VALUE | 0xaa2172…4a4f | to 0x72124f…A060, sel 0x773acdef, value 1, gas 150000, ctx.sender 0xaa2172…4a4f | **VALUE_NOT_ALLOWED** | VALUE_NOT_ALLOWED ✓ |
| A3B_GAS_CAP | 0xaa2172…4a4f | to 0x72124f…A060, sel 0x773acdef, value 0, gas 200001, ctx.sender 0xaa2172…4a4f | **GAS_LIMIT_TOO_HIGH** | GAS_LIMIT_TOO_HIGH ✓ |
# On-chain evidence: direct self-paid `willPay` calls

PolicySponsor `0x32B5B3027799495A3A58f2f96e3DdC82F8504E4E`, ReferenceApp `0x72124f98aa2dfcE7EcaEa7fB6495eb868ef8A060`, chain 688689. Accounts: A `0xaa2172432331a72b60e87c2fcaf9e927ffb54a4f`, B `0x3f54b89c8f54858cca2085a9ec00c01e65bf029a`, C `0xb67cf3975faab151a698f3a4e6c0521aac5c2ead`.
Each row is a real transaction sent by the named account straight to `willPay`. The policy requires `msg.sender == ctx.sender`, so a state-changing
approval is only possible for the caller itself. Valid calls consume quota and emit `Sponsored`. Invalid calls revert (included with status 0; the
SENDER pays gas on a self-paid call) and move **no** quota. Reproduce: `node scripts/policy-evidence.mjs onchain`.

| Case | Tx | Outcome | Policy reason | Quota delta A/B/C | Gas paid by |
|---|---|---|---|---|---|
| OK_B_CONTROL | [0xf834ca…820b](https://atlantic.pharosscan.xyz/tx/0xf834ca6965d9d3de5cbae2ae4c663164a2835561a6f1f609762ce8a0d732820b) | INCLUDED_SUCCESS (status 1) | OK | 0/-1/0 | sender |
| OK_A | [0x636c5c…026d](https://atlantic.pharosscan.xyz/tx/0x636c5cd669b420160de0db0e716a76d421f7028d48ccaf3c81702fe2ee96026d) | INCLUDED_SUCCESS (status 1) | OK | -1/0/0 | sender |
| A1_C_FORGES_A_CTX | [0xcd3534…5df2](https://atlantic.pharosscan.xyz/tx/0xcd35346250d93d9dd1d9c14d7b24ace5fd396edb1d0f36cd9080c0eadf665df2) | INCLUDED_REVERTED (status 0) | CALLER_NOT_SENDER | 0/0/0 | sender |
| A1B_C_ZERO_QUOTA | [0x5c9f79…be6a](https://atlantic.pharosscan.xyz/tx/0x5c9f79aea63376dfa70b98896ca73a34e0f2d888af40256b6e1d86067066be6a) | INCLUDED_REVERTED (status 0) | SENDER_NOT_ENROLLED | 0/0/0 | sender |
| A2A_TARGET | [0x7335c8…6028](https://atlantic.pharosscan.xyz/tx/0x7335c85d823176b841d21a5da8861f3b89e2596a417e74bf3bf9ed64aa1b6028) | INCLUDED_REVERTED (status 0) | TARGET_SELECTOR_NOT_ALLOWED | 0/0/0 | sender |
| A2B_SELECTOR | [0x37e146…b3e6](https://atlantic.pharosscan.xyz/tx/0x37e146d6938bc98253d6185cb0e7189724782b5e3a0a8666999705cddb05b3e6) | INCLUDED_REVERTED (status 0) | TARGET_SELECTOR_NOT_ALLOWED | 0/0/0 | sender |
| A3A_VALUE | [0x0193bf…bd11](https://atlantic.pharosscan.xyz/tx/0x0193bfa096480211c52aaa76bcf990383d2de55f26ade625b40888561ec8bd11) | INCLUDED_REVERTED (status 0) | VALUE_NOT_ALLOWED | 0/0/0 | sender |
| A3B_GAS_CAP | [0xacebdf…0a4c](https://atlantic.pharosscan.xyz/tx/0xacebdf488bf0be8d221ddef82eb381d8a32ae9c4be671340c53340ca72120a4c) | INCLUDED_REVERTED (status 0) | GAS_LIMIT_TOO_HIGH | 0/0/0 | sender |

Result: all cases behaved as expected.
