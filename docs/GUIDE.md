# UPDATE (13 Dec 2026): the organisers' Step 2 rules changed the plan

Source: the organisers' "Step 2 guide" gist. Deadline: **Sat 19 Dec 2026, 23:59 UTC+8** (= 21:59 Asia/Dhaka, 15:59 UTC).
Last day to email funding / allowlist / BYO-wallet requests: **Wed 16 Dec, 23:59 UTC+8**.

- A/B/C budgets live on the organisers' **ChallengeSponsor** `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` with the target
  ReferenceApp `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` (A 0.02, B 0.01, C 0 PROS). Use the official starter kit for those.
- A Track 1 sponsor of your own needs a locked balance above the vault water level (organisers say about 400 PROS at a 20 gwei cap)
  and the vault max gas price is set by the protocol team. Request funding by email: code@pharos.xyz, subject "Track 1 funding: <name>",
  with your public repo, the sponsor address and the gas cap you plan to use.
- Submission needs: at least one boundary with on-chain evidence, a second boundary (a reproducible preflight decision is accepted),
  one successful control tx from B, source, SUBMISSION_PROOF.md and evidence files. No private keys.

What this repo gives you without a funded vault:

```
node scripts/policy-evidence.mjs preview     # read-only: reproducible decisions of YOUR PolicySponsor (inputs -> decision -> reason)
node scripts/policy-evidence.mjs onchain     # real receipts: direct self-paid willPay calls (valid ones consume quota, invalid ones revert and move none)
```
`onchain` uses 1 quota each from A and B; restore with `node scripts/admin.mjs enroll --quota 3`.

---------------------------------------------------------------------------------------------------

# Full guide: finish and submit from an Android phone

Tools you need: **MetaMask** (with Pharos Atlantic, chain 688689), **Remix** in the phone browser,
**Termux** (install from **F-Droid**, not the Play Store), and a GitHub account.

Do the parts in order. After each part there is a CHECK line. Do not move on until it is true.

---------------------------------------------------------------------------------------------------

## PART 0: What you already have

- ReferenceApp and PolicySponsor deployed from your owner wallet (the MetaMask account in Remix).
- `ping` allowlisted on ReferenceApp, and a vault deposit made with `lockFor`.
- Registered accounts **A, B, C** (addresses and private keys from the registration form).

If Remix was reset and you lost the contract list, you do not need it any more: the addresses are on the
explorer (https://atlantic.pharosscan.xyz, search your owner wallet address) and everything else is done from Termux.

CHECK: you can write down PolicySponsor address, ReferenceApp address and your owner wallet address.

## PART 1: Termux setup (once)

```
pkg update -y && pkg install -y nodejs unzip
termux-setup-storage
cd ~
rm -rf pharos
unzip ~/storage/downloads/"Pharos Gasless PolicySponsor.zip" -d pharos
cd pharos/pharos-gasless-policy
npm test
```
CHECK: `npm test` ends with `33 passed, 0 failed`, `ALL CASES PASSED` and `All good`.
(Use the newest zip I sent you. Download it into your Downloads folder first.)

## PART 1B: Deploy fresh, wired to your registered accounts A, B, C (Remix)

Use this if your first deployment used your own wallets as A and B. A, B and C go into the contract as the
enrolled/test accounts; the **deployer/owner is your MetaMask wallet** (it needs PHRS for the vault deposit).

```
node scripts/setup.mjs          # paste A, B, C keys; Enter to generate the signer; Enter to skip SPONSOR/TARGET
node scripts/remix-inputs.mjs --owner 0xYOUR_METAMASK_WALLET
```
The second command prints every value to type into Remix, in order: ReferenceApp (no arguments), PolicySponsor
(one comma-separated constructor line), `setAllowed`, `enroll` with your real A and B, and the OneShot deposit.
Finish by running `node scripts/setup.mjs` again and enter the two new addresses (Enter keeps the other values).

## PART 2: Write your settings (`.env`)

```
node scripts/setup.mjs
```
It asks one value per line and writes `.env` (readable only by you). Paste:

1. RPC URL: your ZAN/Alchemy URL. Press Enter for the public one (works, but slower: it is limited to 500 requests per 5 minutes).
2. Private keys of Account A, B and C from the registration.
3. Voucher signer key: press **Enter** to generate a new one. It prints the signer **address**. Copy it.
4. PolicySponsor address and ReferenceApp address.
5. Registry: press Enter (`0x6971878D08a820dCd2ac83a879752788aDE4F6C5`).

Then add your owner key (needed for the admin script). Use a test wallet only:
MetaMask -> your owner account -> menu -> Account details -> Show private key. Then:
```
echo "KEY_OWNER=0xYOUR_OWNER_PRIVATE_KEY" >> .env
```
Never paste private keys into a chat or commit `.env` (it is in `.gitignore`).

CHECK: `node scripts/admin.mjs show` prints owner, limits and the three accounts without an error.

## PART 3: Make the contract match the test (admin script)

The owner address printed by `show` must equal your MetaMask owner wallet. Then run these one at a time and
wait for `"status": 1` after each:

```
node scripts/admin.mjs set-signer
node scripts/admin.mjs enroll --quota 3
node scripts/admin.mjs allow ping
node scripts/admin.mjs allow pong --off
```
Only if `check` (next part) asks for it:
```
node scripts/admin.mjs limits --gas 200000 --fee 100000000000 --value 0 --cooldown 0
node scripts/admin.mjs budget 100
```
`--gas` is the max gas per sponsored tx, `--fee` is the max fee per gas in wei (100000000000 = 100 gwei).

CHECK: run `node scripts/check.mjs`. Every line starts with `OK`, and it ends with `All good`.
Any `FIX` line tells you the exact command to run.

(Do **not** enroll C. C must have zero quota.)

## PART 4: Vault deposit

You already deposited, so skip this unless the boundary run later says the sponsor has no balance.
To top up from Termux (uses your owner key):
```
node scripts/fund-vault.mjs --amount 0.01
```
Keep your deposit transaction hash for the write-up.

## PART 5: Warm-up (challenge step 1)

The challenge asks for one valid and one deliberately rejected transaction through the FaucetSponsor
`0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356`. Follow the Quickstart's exact call for the faucet if it gives one.
This is the generic way to send them (save both transaction hashes):

```
# valid
node scripts/send53.mjs --from A --payer 0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356 --call "ping(uint256)" --args 1 --no-preflight --label WARMUP_VALID
# intentionally rejected (gas limit far above any sensible cap)
node scripts/send53.mjs --from A --payer 0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356 --call "ping(uint256)" --args 1 --gas 50000000 --no-preflight --label WARMUP_REJECTED
```
If the faucet rejects the valid one, read its error text and match the Quickstart's rules (target, gas).
Write down what happened either way. Rejections are also useful evidence.

## PART 6: The real boundary run

```
node scripts/boundary.mjs
```
It sends about a dozen transactions and about 265 RPC requests. It takes a few minutes. It stops with a clear
message if something is not ready. At the end you want:

```
ALL CASES PASSED; requirement MET
```
Evidence is written to `evidence/`: `initial-snapshot.json`, `boundary-results.json`, `RESULTS.md`.
Open the transaction hashes in `RESULTS.md` on https://atlantic.pharosscan.xyz and confirm they show as confirmed.

Important:
- Quotas are fixed. A run uses all of A's quota (3) and 2 of B's. To run again you must re-enroll
  (`node scripts/admin.mjs enroll --quota 3`) and top up the global budget (`budget 100`). Run it once for real.
- If a case FAILS, do not hand-edit the results. Read the line with `FAIL`, tell me the text, and we fix the cause.
- Files whose names start with `chain...-` are from a non-Atlantic chain and are not evidence.

## PART 7: Finish the write-up

Open `docs/FEE_ATTRIBUTION.md` and replace every `<...>` with the real values from `evidence/RESULTS.md`
(use `nano docs/FEE_ATTRIBUTION.md`, or send me the file's text and I will fill it in).
Also list: your PolicySponsor and ReferenceApp addresses, the deploy transaction hashes, the vault deposit
transaction hash and the warm-up hashes. Do not include private keys.

## PART 8: Publish to GitHub (phone)

Easiest: in Termux
```
pkg install -y git gh
gh auth login          # choose GitHub.com, HTTPS, login with a browser or token
git init && git add -A
git status             # CHECK: .env must NOT be listed
git commit -m "Gasless PolicySponsor: Track 1 entry"
gh repo create pharos-gasless-policy --public --source=. --push
```
CHECK: open the repo in the browser and confirm `.env` is not there, and `evidence/` is.

## PART 9: Submit

Open https://forms.gle/MZh3wVj4VYKg8qb36 and give: the repo link, track (Track 1), PolicySponsor and ReferenceApp
addresses, the confirmed hashes (at least two boundary cases and Account B's control transaction,
`CONTROL_B_1` and `CONTROL_B_2`), and the fee-attribution write-up.
The challenge window ends 17 Dec 2026. The exact cut-off time is not stated, so submit early.

---------------------------------------------------------------------------------------------------

## Troubleshooting

| You see | Meaning | Do |
|---|---|---|
| `sponsor rejected ... (PolicyRejected X)` on a case that should pass | the policy refused it for reason X | read X; `check.mjs` usually names the fix |
| `insufficient balance` / vault error | the payer's vault is empty | `node scripts/fund-vault.mjs --amount 0.01` |
| `rate limited` / slow | public RPC limit | use a ZAN/Alchemy URL in `.env` (`RPC_URL=`) |
| `admin.mjs` says transaction failed | `KEY_OWNER` is not the owner | `admin.mjs show` prints the owner address; use that wallet's key |
| `missing env var` | `.env` incomplete | run `node scripts/setup.mjs` again (Enter keeps old values) |
| Case failed with `NOT_INCLUDED` | slow block | wait, check the printed hash on the explorer, run `check.mjs` |
