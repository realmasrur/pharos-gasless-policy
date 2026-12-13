// Read-only readiness check. Sends no transactions. Tells you exactly what to fix before boundary.mjs.
//   node scripts/check.mjs
import { loadEnv, makeRpc, keyFor, need, fmtPhrs, fmtGwei } from './lib.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';
import { readAccount, readLimits, readAllowed, selectors } from '../sdk/policy.mjs';

loadEnv();
const rpc = makeRpc();
const sponsor = need('SPONSOR');
const target = need('TARGET');
const addr = { A: addressOf(keyFor('A')), B: addressOf(keyFor('B')), C: addressOf(keyFor('C')) };
const signer = addressOf(keyFor('SIGNER'));
const GAS = BigInt(process.env.GAS_LIMIT ?? 150000);
let bad = 0;
const ok = (m) => console.log(`  OK   ${m}`);
const fix = (m, how) => { bad++; console.log(`  FIX  ${m}\n       -> ${how}`); };
const eq = (a, b) => a.toLowerCase() === b.toLowerCase();

console.log('Network');
const chainId = await rpc.chainId();
chainId === 688689n ? ok(`chain id 688689 (Pharos Atlantic)`) : fix(`chain id is ${chainId}, expected 688689`, 'check RPC_URL in .env');
const gp = await rpc.gasPrice();
ok(`gas price ${fmtGwei(gp)}`);

console.log('\nContracts');
for (const [n, a] of [['PolicySponsor (SPONSOR)', sponsor], ['ReferenceApp (TARGET)', target]]) {
  const code = await rpc.getCode(a);
  code && code !== '0x' ? ok(`${n} has code at ${a}`) : fix(`${n} has NO code at ${a}`, 'copy the address again from the Deployed Contracts list / explorer');
}

console.log('\nAccounts (from your keys)');
for (const n of ['A', 'B', 'C']) {
  const bal = await rpc.getBalance(addr[n]);
  console.log(`       ${n}: ${addr[n]}  balance ${fmtPhrs(bal)}`);
}
console.log(`       voucher signer: ${signer}`);
if ((await rpc.getBalance(addr.A)) === 0n) fix('Account A has no PHRS (needed for the self-paid direct willPay case)', 'use the diagnostic balance from registration, or send A a little PHRS');

console.log('\nPolicySponsor state');
let L;
try {
  L = await readLimits(rpc, sponsor);
} catch (e) {
  fix(`could not read PolicySponsor (${e.message})`, 'SPONSOR is probably not the PolicySponsor address');
}
if (L) {
  console.log(`       owner ${L.owner}\n       maxGasLimit ${L.maxGasLimit}  maxFeePerGasCap ${fmtGwei(L.maxFeePerGasCap)}  maxValue ${L.maxValue}  cooldown ${L.cooldown}s  global budget left ${L.globalRemaining}`);
  eq(L.voucherSigner, signer) ? ok('voucherSigner on-chain matches KEY_SIGNER') : fix(`voucherSigner on-chain is ${L.voucherSigner}, your KEY_SIGNER address is ${signer}`, `Remix -> PolicySponsor -> setVoucherSigner(${signer}) from the owner wallet`);
  L.maxValue === 0n ? ok('maxValue is 0') : fix(`maxValue is ${L.maxValue}, must be 0`, 'Remix -> setLimits(...) with maxValue 0');
  L.maxGasLimit >= GAS ? ok(`maxGasLimit ${L.maxGasLimit} >= test gas ${GAS}`) : fix(`maxGasLimit ${L.maxGasLimit} is below the test gas limit ${GAS}`, 'Remix -> setLimits(...) with maxGasLimit >= 150000 (e.g. 200000), or set GAS_LIMIT lower in .env');
  L.maxFeePerGasCap >= gp ? ok('maxFeePerGasCap covers the current gas price') : fix(`maxFeePerGasCap ${fmtGwei(L.maxFeePerGasCap)} is below the current gas price ${fmtGwei(gp)}`, 'Remix -> setLimits(...) with a higher maxFeePerGasCap (e.g. 100000000000 = 100 gwei)');
  L.globalRemaining >= 6n ? ok('global budget >= 6') : fix(`global budget is ${L.globalRemaining}, need >= 6`, 'Remix -> setGlobalBudget(100)');
  L.maxGasLimit < 50_000_000n ? ok('gas cap is below 50,000,000 (so the "gas above cap" test can be built)') : fix('maxGasLimit is huge', 'lower it with setLimits');

  const a = await readAccount(rpc, sponsor, addr.A);
  const b = await readAccount(rpc, sponsor, addr.B);
  const c = await readAccount(rpc, sponsor, addr.C);
  a.enrolled && a.quota >= 3n ? ok(`A enrolled, quota ${a.quota}`) : fix(`A not ready (enrolled=${a.enrolled}, quota=${a.quota})`, `Remix -> enroll(["${addr.A}","${addr.B}"], 3)`);
  b.enrolled && b.quota >= 2n ? ok(`B enrolled, quota ${b.quota}`) : fix(`B not ready (enrolled=${b.enrolled}, quota=${b.quota})`, `Remix -> enroll(["${addr.A}","${addr.B}"], 3)`);
  !c.enrolled ? ok('C is not enrolled (correct)') : fix('C is enrolled', `Remix -> revoke(${addr.C})`);
  (await readAllowed(rpc, sponsor, target, selectors.ping)) ? ok('ping(uint256) is allowlisted on TARGET') : fix('ping(uint256) is not allowlisted', `Remix -> setAllowed(${target}, 0x773acdef, true)`);
  !(await readAllowed(rpc, sponsor, target, selectors.pong)) ? ok('pong(uint256) is not allowlisted (correct)') : fix('pong(uint256) is allowlisted', `Remix -> setAllowed(${target}, <pong selector>, false)`);
}

console.log(bad ? `\n${bad} thing(s) to fix. Fix them, then run this again.` : '\nAll good. Run:  node scripts/boundary.mjs');
console.log('(the vault deposit itself cannot be read here; if the boundary run says "sponsor rejected: insufficient balance", the lockFor deposit is missing)');
process.exit(bad ? 1 : 0);
