// Issue an off-chain voucher for PolicySponsor and print the payerData to put in a 0x53 tx.
//
//   node scripts/voucher.mjs --sender 0xAddr --call "ping(uint256)" --nonce 12 [--ttl 3600] [--max-gas 150000]
//   (--sender may also be A|B|C to use that account's address; --nonce defaults to the sender's current nonce)
//
// Uses KEY_SIGNER (must equal PolicySponsor.voucherSigner), $SPONSOR and $TARGET.
import { loadEnv, parseArgs, makeRpc, keyFor, need } from './lib.mjs';
import { signVoucher } from '../sdk/voucher.mjs';
import { selector } from '../sdk/keccak.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';

loadEnv();
const a = parseArgs();
if (!a.sender || !a.call) {
  console.error('usage: node scripts/voucher.mjs --sender <0xAddr|A|B|C> --call "ping(uint256)" [--nonce N] [--ttl 3600] [--max-gas 150000] [--target 0x..]');
  process.exit(2);
}
const rpc = makeRpc();
const sponsor = need('SPONSOR');
const target = a.target ?? need('TARGET');
const sender = /^0x[0-9a-fA-F]{40}$/.test(a.sender) ? a.sender : addressOf(keyFor(a.sender));
const chainId = await rpc.chainId();
const nonce = a.nonce !== undefined ? BigInt(a.nonce) : await rpc.getNonce(sender);
const ttl = Number(a.ttl ?? 3600);

const voucher = {
  sender,
  target,
  selector: selector(a.call),
  nonce,
  maxGas: BigInt(a['max-gas'] ?? process.env.GAS_LIMIT ?? 150000),
  deadline: BigInt(Math.floor(Date.now() / 1000) + ttl),
};
const out = signVoucher({ sponsor, chainId, voucher, signerKey: keyFor('SIGNER') });
console.log(JSON.stringify({ voucher, digest: out.digest, payerData: out.payerData }, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
console.error(`\nuse:  node scripts/send53.mjs --from <sender> --call "${a.call}" --args <...> --payer-data ${out.payerData.slice(0, 18)}…`);
