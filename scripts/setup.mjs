// Interactive .env writer (phone friendly: no nano needed).
//   node scripts/setup.mjs
// Asks for the values, writes .env (chmod 600). Leave KEY_SIGNER empty to generate a fresh one.
import fs from 'node:fs';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { addressOf } from '../sdk/secp256k1.mjs';

const rl = readline.createInterface({ input: process.stdin });
const lines = rl[Symbol.asyncIterator]();
const question = async (q) => {
  process.stdout.write(q);
  const { value } = await lines.next();
  return value ?? '';
};
const old = {};
if (fs.existsSync('.env')) {
  for (const l of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_0-9]+)\s*=\s*(.*)$/.exec(l);
    if (m) old[m[1]] = m[2];
  }
  console.log('.env exists: press Enter to keep the value shown in [brackets] (keys are hidden).\n');
}
const hidden = (k) => k.startsWith('KEY_');
async function ask(key, label, def = '') {
  const cur = old[key] ?? def;
  const shown = cur && hidden(key) ? '(kept)' : cur;
  const a = (await question(`${label}${shown ? ` [${shown}]` : ''}: `)).trim();
  return a || cur;
}
const isKey = (k) => /^(0x)?[0-9a-fA-F]{64}$/.test(k);
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a);
const norm = (k) => (k.startsWith('0x') ? k : '0x' + k);

const v = {};
v.RPC_URL = await ask('RPC_URL', 'RPC URL (your ZAN/Alchemy URL, or Enter for the public one)', 'https://atlantic.dplabs-internal.com');
v.CHAIN_ID = '688689';
for (const n of ['A', 'B', 'C']) {
  const k = await ask(`KEY_${n}`, `Private key of Account ${n} (from registration)`);
  if (!isKey(k)) throw new Error(`KEY_${n} must be 64 hex characters (optionally starting 0x)`);
  v[`KEY_${n}`] = norm(k);
}
let signer = await ask('KEY_SIGNER', 'Voucher signer private key (Enter to generate a new one)');
if (!signer) {
  signer = '0x' + crypto.randomBytes(32).toString('hex');
  console.log(`  generated a new signer. ITS ADDRESS (put this into PolicySponsor.setVoucherSigner): ${addressOf(signer)}`);
}
v.KEY_SIGNER = norm(signer);
v.SPONSOR = await ask('SPONSOR', 'PolicySponsor address (Enter to skip until you have deployed)');
v.TARGET = await ask('TARGET', 'ReferenceApp address (Enter to skip until you have deployed)');
v.REGISTRY = await ask('REGISTRY', 'SponsorRegistry address', '0x6971878D08a820dCd2ac83a879752788aDE4F6C5');
for (const k of ['SPONSOR', 'TARGET', 'REGISTRY']) if ((v[k] || k === 'REGISTRY') && !isAddr(v[k])) throw new Error(`${k} must be a 0x address with 40 hex characters`);
rl.close();

const out = Object.entries(v).map(([k, x]) => `${k}=${x}`).join('\n') + '\n';
fs.writeFileSync('.env', out, { mode: 0o600 });
console.log('\n.env written. Addresses derived from your keys:');
for (const n of ['A', 'B', 'C']) console.log(`  Account ${n}: ${addressOf(v['KEY_' + n])}`);
console.log(`  Voucher signer: ${addressOf(v.KEY_SIGNER)}`);
console.log('\nNext: node scripts/remix-inputs.mjs   (prints every value to type into Remix)');
