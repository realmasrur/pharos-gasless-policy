// Owner (admin) actions for PolicySponsor from Termux, so you do not depend on Remix's session.
// Needs KEY_OWNER in .env (the private key of the wallet that deployed PolicySponsor; use a test wallet).
//
//   node scripts/admin.mjs show
//   node scripts/admin.mjs set-signer [0xAddress]        (default: address of KEY_SIGNER)
//   node scripts/admin.mjs enroll [--quota 3]            (enrolls Account A and B from your keys)
//   node scripts/admin.mjs revoke C|0xAddress
//   node scripts/admin.mjs allow ping|pong|0xSelector [--off]
//   node scripts/admin.mjs limits --gas 200000 --fee 100000000000 --value 0 --cooldown 0
//   node scripts/admin.mjs budget 100
//   node scripts/admin.mjs vault                          (reads registry: locked balance + max gas price of SPONSOR)
//   node scripts/admin.mjs vault-max-price 1000000000     (calls registry.setMaxGasPrice via PolicySponsor.ownerCall; value in wei)
//   add --dry to any command to print the calldata without sending
import { loadEnv, parseArgs, makeRpc, keyFor, need, defaultFees, jsonSafe, fmtGwei } from './lib.mjs';
import { encodeCall, decodeWords } from '../sdk/abi.mjs';
import { signEip1559 } from '../sdk/tx.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';
import { parseReceipt } from '../sdk/rpc.mjs';
import { readLimits, readAccount, readAllowed, selectors } from '../sdk/policy.mjs';

loadEnv();
const a = parseArgs();
const [cmd, arg] = a._;
const rpc = makeRpc();
const sponsor = need('SPONSOR');
const target = process.env.TARGET;
const addrOf = (n) => addressOf(keyFor(n));

if (!cmd || cmd === 'show') {
  const L = await readLimits(rpc, sponsor);
  console.log(`owner ${L.owner}\nvoucherSigner ${L.voucherSigner}\nmaxGasLimit ${L.maxGasLimit}  maxFeePerGasCap ${fmtGwei(L.maxFeePerGasCap)}  maxValue ${L.maxValue}  cooldown ${L.cooldown}s  global ${L.globalRemaining}`);
  for (const n of ['A', 'B', 'C']) {
    if (!process.env[`KEY_${n}`]) continue;
    const x = await readAccount(rpc, sponsor, addrOf(n));
    console.log(`${n} ${addrOf(n)} enrolled=${x.enrolled} quota=${x.quota}`);
  }
  if (target) {
    console.log(`ping allowed: ${await readAllowed(rpc, sponsor, target, selectors.ping)}   pong allowed: ${await readAllowed(rpc, sponsor, target, selectors.pong)}`);
  }
  process.exit(0);
}

if (cmd === 'vault') {
  const reg = need('REGISTRY');
  const rd = async (sig) => {
    try {
      return (decodeWords(await rpc.ethCall({ to: reg, data: encodeCall(sig, [sponsor]) })))[0];
    } catch (e) {
      return `error: ${e.message}`;
    }
  };
  const locked = await rd('lockedBalanceOf(address)');
  const maxp = await rd('maxGasPriceOf(address)');
  console.log(`registry ${reg}\nlockedBalanceOf(SPONSOR) = ${locked}${typeof locked === 'bigint' ? `  (${Number(locked) / 1e18} PHRS)` : ''}\nmaxGasPriceOf(SPONSOR)  = ${maxp}${typeof maxp === 'bigint' ? `  (${Number(maxp) / 1e9} gwei)` : ''}`);
  if (typeof maxp === 'bigint') console.log(`water level estimate (M=1000, G=20,000,000 - unconfirmed): ${(1000 * 20_000_000 * Number(maxp)) / 1e18} PHRS`);
  process.exit(0);
}

let data;
if (cmd === 'vault-max-price') {
  const inner = encodeCall('setMaxGasPrice(uint256)', [BigInt(arg)]);
  data = encodeCall('ownerCall(address,uint256,bytes)', [need('REGISTRY'), 0n, inner]);
} else if (cmd === 'set-signer') data = encodeCall('setVoucherSigner(address)', [arg ?? addrOf('SIGNER')]);
else if (cmd === 'enroll') data = encodeCall('enroll(address[],uint64)', [[addrOf('A'), addrOf('B')], BigInt(a.quota ?? 3)]);
else if (cmd === 'revoke') data = encodeCall('revoke(address)', [/^0x/i.test(arg ?? '') ? arg : addrOf(arg ?? 'C')]);
else if (cmd === 'allow') {
  const sel = arg === 'ping' ? selectors.ping : arg === 'pong' ? selectors.pong : arg;
  if (!sel) throw new Error('usage: allow ping|pong|0xSelector [--off]');
  data = encodeCall('setAllowed(address,bytes4,bool)', [need('TARGET'), sel, !a.off]);
} else if (cmd === 'limits') {
  const L = await readLimits(rpc, sponsor);
  data = encodeCall('setLimits(uint64,uint256,uint256,uint64)', [BigInt(a.gas ?? L.maxGasLimit), BigInt(a.fee ?? L.maxFeePerGasCap), BigInt(a.value ?? L.maxValue), BigInt(a.cooldown ?? L.cooldown)]);
} else if (cmd === 'budget') data = encodeCall('setGlobalBudget(uint256)', [BigInt(arg)]);
else throw new Error(`unknown command ${cmd}`);

if (a.dry) {
  console.log(`to ${sponsor}\ndata ${data}`);
  process.exit(0);
}
const key = keyFor('OWNER');
const fees = await defaultFees(rpc);
const tx = signEip1559({ chainId: await rpc.chainId(), nonce: await rpc.getNonce(addressOf(key)), ...fees, gasLimit: BigInt(a.gasLimit ?? 300000), to: sponsor, value: 0n, data }, key);
console.log(`${cmd} from ${tx.sender} -> ${sponsor}`);
const hash = await rpc.sendRaw(tx.raw);
const r = parseReceipt(await rpc.waitReceipt(hash, 60000));
console.log(JSON.stringify(jsonSafe({ hash, status: r?.status, block: r?.blockNumber }), null, 2));
if (!r || r.status !== 1) {
  console.error('transaction failed or not confirmed (is KEY_OWNER the deployer/owner of PolicySponsor?)');
  process.exit(1);
}
