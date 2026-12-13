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
