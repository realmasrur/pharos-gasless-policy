# Fee attribution write-up

All transaction hashes, receipts and tables are in `SUBMISSION_PROOF.md` (Part 1: own PolicySponsor, Part 2: organisers' ChallengeSponsor).
Method: gas is attributed from the sender's own balance (before and after the transaction), the receipt (`gasUsed`, `effectiveGasPrice`), and the sponsor's logs. Shared-vault balance changes are not used as evidence.

## Own PolicySponsor (self-paid direct willPay calls, chain 688689)
- Valid calls (A and B): included, status 1, quota -1 for the caller only, `Sponsored` event emitted, and the sender paid `gasUsed * effectiveGasPrice` itself.
- Invalid calls: C forging A's identity (ctx.sender = A), C with no quota, A changing target, A changing selector, A sending nonzero value, and A setting a gas limit above the cap were all included with status 0 (revert). No quota moved for A, B, C or the global budget, no `Sponsored` event was emitted, and the sender paid the gas for the reverted call.
- Read-only decisions for the same cases, with reason codes, are in `evidence/policy-preview.md`.

## Organisers' ChallengeSponsor (starter kit v0.20.0)
- B's control call was approved: sender balance delta 0, fee charged to the payer through SponsorRegistry, B's budget reduced by the reserved amount only.
- C's spoof and A's tampered call were declined; A's budget was untouched.
- A's approved call that reverted (application revert) was still charged to the payer and spent quota, as the protocol rules state.
- A's direct call was charged to the sender and did not touch A's budget; B's budget stayed independent of A's.

## Expected vs unexpected
Everything matched the documented fee rules. Not demonstrated: sponsored (0x53) calls against my own PolicySponsor vault. They are rejected at RPC with TX_SPONSOR_GASPRICE_TOO_HIGH because the vault is below the registry's water level and its max gas price is not set by me; I requested Track 1 funding by email. `scripts/boundary.mjs` runs the full sponsored suite once that is in place.
