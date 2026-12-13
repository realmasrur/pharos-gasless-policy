// Prints every value you must type into Remix, built from the A/B/C keys in .env. Sends nothing.
//   node scripts/remix-inputs.mjs [--owner 0xYourMetaMaskWallet]
import { loadEnv, parseArgs, keyFor } from './lib.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';
import { selectors } from '../sdk/policy.mjs';

loadEnv();
const a = parseArgs();
const A = addressOf(keyFor('A')), B = addressOf(keyFor('B')), C = addressOf(keyFor('C')), S = addressOf(keyFor('SIGNER'));
const owner = a.owner ?? process.env.OWNER_ADDRESS ?? '<YOUR METAMASK WALLET ADDRESS, the one that deploys>';
const registry = process.env.REGISTRY ?? '0x6971878D08a820dCd2ac83a879752788aDE4F6C5';
const line = '-'.repeat(70);
console.log(`
Accounts from your registration (derived from your keys):
  A ${A}\n  B ${B}\n  C ${C}  (never enroll C)\n  voucher signer ${S}
${line}
STEP 1  Deploy ReferenceApp          (no arguments, no value)  -> copy its address = REFERENCE
${line}
STEP 2  Deploy PolicySponsor, constructor arguments in this order:
  owner_            ${owner}
  voucherSigner_    ${S}
  maxGasLimit_      200000
  maxFeePerGasCap_  100000000000
  cooldown_         0
  globalBudget_     100
  One line to paste into the Remix argument box:
  ${owner},${S},200000,100000000000,0,100
  -> copy its address = SPONSOR
${line}
STEP 3  On PolicySponsor, call (from the owner wallet):
  setAllowed   target: REFERENCE   selector: ${selectors.ping}   ok: true
  enroll       who: ["${A}","${B}"]   quota: 3
  (do NOT allow the pong selector; do NOT enroll C)
${line}
STEP 4  Fund the vault: deploy OneShot with Value 5 finney and arguments:
  registry ${registry}
  payer    SPONSOR
${line}
STEP 5  Termux: node scripts/setup.mjs (fill SPONSOR and REFERENCE), then
  node scripts/check.mjs   and then   node scripts/boundary.mjs
`);
