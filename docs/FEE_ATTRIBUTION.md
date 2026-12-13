# Fee attribution write-up

> **Template. Complete it from your real run** (`evidence/RESULTS.md`, `evidence/boundary-results.json`).
> Replace every `<...>`. Do not leave claims here that your evidence does not support.

## Setup

- Network: Pharos Atlantic Testnet (chain 688689), run on `<date/time UTC>`
- PolicySponsor `<address>`, ReferenceApp `<address>`, deploy tx `<hash>`
- Accounts: A `<addr>` (quota `<n>`), B `<addr>` (quota `<n>`), C `<addr>` (not enrolled)
- Initial snapshot: `evidence/initial-snapshot.json`

## Method

For each transaction the suite records the **sender's** native balance at block N-1 and block N, the
receipt (`status`, `gasUsed`, `effectiveGasPrice`), the `Sponsored` event emitted by the policy, and
the A/B/C/global quota before and after. Gas is attributed to the sender only if
`balance(N-1) - balance(N) == value + gasUsed * effectiveGasPrice`, and to the payer if the sender's balance
moved by `value` alone. Shared-vault deltas are **not** used as attribution evidence.

## Results

| Case | Tx hash | Outcome | Sender balance delta | Gas paid by | Quota delta (A/B/C) |
|---|---|---|---|---|---|
| CONTROL_B_1 | `<hash>` | | | | |
| A1_C_CLAIMS_A_ID | `<hash or RPC error>` | | | | |
| ... | | | | | |

(Paste the table from `evidence/RESULTS.md`.)

## What the evidence shows

1. **Approved sponsored tx:** `<hash>`: sender balance unchanged, quota -1, `Sponsored` event present, so gas was paid by the payer.
2. **Application revert:** `<hash>` (`ping(0)`): included with status 0, quota still -1, sender not charged: *expected protocol behaviour, not a vulnerability.*
3. **Self-paid direct `willPay`:** `<hash>`: the sender paid `gasUsed * price`; `willPay` state persisted (quota -1).
4. **Rejected requests:** `<describe how each was rejected: RPC error text, or included-and-reverted>` and whether any sender was charged. If any rejected request was **included on-chain**, record whether the sender was charged (the documented rule says it may be) and show the receipt.
5. **Isolation:** C's attempt to use A's identity through `payerData` changed no quota, and A's voucher stayed unused; B's control tx after A was exhausted succeeded (`<hash>`), so B's reserved quota was intact.

## Expected vs unexpected

List anything that differed from the documented fee rules. If nothing did, say so. Distinguish clearly
between documented behaviour (e.g. revert deductions) and a real discrepancy.
