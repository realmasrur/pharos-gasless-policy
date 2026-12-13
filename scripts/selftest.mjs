// Offline self-test: no network, no dependencies.  node scripts/selftest.mjs
// Validates the SDK against external ground truth, most importantly the OFFICIAL 0x53 test vector
// published in PharosNetwork/pharos-proposal (proposals/sponsored_transaction.md).
import { keccak256Hex, utf8, selector } from '../sdk/keccak.mjs';
import { hexToBytes, bytesToHex } from '../sdk/bytes.mjs';
import { addressOf } from '../sdk/secp256k1.mjs';
import { decodeSponsored, signSponsored, senderDigest, payerDigest, signEip1559 } from '../sdk/tx.mjs';
import { encodeParams, encodeCall, encodeWillPay, decodeParams, paymentContextFromTuple, PAYMENT_CONTEXT_TYPE, WILLPAY_SIGNATURE } from '../sdk/abi.mjs';
import { typedDataDigest } from '../sdk/eip712.mjs';
import { signVoucher, voucherDigest } from '../sdk/voucher.mjs';

let pass = 0;
let fail = 0;
function check(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name} ${detail}`);
  }
}
const eq = (name, got, want) => check(name, String(got).toLowerCase() === String(want).toLowerCase(), `\n       got  ${got}\n       want ${want}`);

console.log('keccak256');
eq('empty string', keccak256Hex(new Uint8Array(0)), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
eq('"abc"', keccak256Hex(utf8('abc')), '0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
eq('transfer(address,uint256) selector', selector('transfer(address,uint256)'), '0xa9059cbb');

console.log('secp256k1');
eq('privkey 1 -> address', addressOf('0x' + '00'.repeat(31) + '01'), '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf');

console.log('Pharos interface ids');
eq('willPay(PaymentContext) selector == registry ERC-165 probe id', selector(WILLPAY_SIGNATURE), '0x1e0cf379');
eq('supportsInterface(bytes4) selector == ERC-165 id', selector('supportsInterface(bytes4)'), '0x01ffc9a7');

console.log('ABI encoder (Solidity docs example sam(bytes,bool,uint256[]))');
{
  const got = encodeCall('sam(bytes,bool,uint256[])', [utf8('dave'), true, [1n, 2n, 3n]]);
  const want =
    '0xa5643bf2' +
    '0000000000000000000000000000000000000000000000000000000000000060' +
    '0000000000000000000000000000000000000000000000000000000000000001' +
    '00000000000000000000000000000000000000000000000000000000000000a0' +
    '0000000000000000000000000000000000000000000000000000000000000004' +
    '6461766500000000000000000000000000000000000000000000000000000000' +
    '0000000000000000000000000000000000000000000000000000000000000003' +
    '0000000000000000000000000000000000000000000000000000000000000001' +
    '0000000000000000000000000000000000000000000000000000000000000002' +
    '0000000000000000000000000000000000000000000000000000000000000003';
  eq('calldata matches Solidity spec', got, want);
}

console.log('ABI decode round trip (PaymentContext)');
{
  const ctx = { chainId: 688689n, sender: '0x' + '0a'.repeat(20), nonce: 9n, gasLimit: 123456n, maxFeePerGas: 5n, maxPriorityFeePerGas: 1n, calls: [{ to: '0x' + '0b'.repeat(20), value: 0n, data: '0x773acdef' + '00'.repeat(31) + '01' }], payerData: '0xdeadbeef' };
  const cd = hexToBytes(encodeWillPay(ctx));
  eq('selector prefix is willPay', bytesToHex(cd.slice(0, 4)), '0x1e0cf379');
  const back = paymentContextFromTuple(decodeParams([PAYMENT_CONTEXT_TYPE], cd.slice(4))[0]);
  check('PaymentContext round-trips through encode/decode', JSON.stringify(back, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) === JSON.stringify(ctx, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

console.log('EIP-712 (EIP example: Mail)');
{
  const digest = typedDataDigest({
    domain: { name: 'Ether Mail', version: '1', chainId: 1, verifyingContract: '0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC' },
    types: {
      Person: [
        { name: 'name', type: 'string' },
        { name: 'wallet', type: 'address' },
      ],
      Mail: [
        { name: 'from', type: 'Person' },
        { name: 'to', type: 'Person' },
        { name: 'contents', type: 'string' },
      ],
    },
    primaryType: 'Mail',
    message: {
      from: { name: 'Cow', wallet: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826' },
      to: { name: 'Bob', wallet: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB' },
      contents: 'Hello, Bob!',
    },
  });
  eq('digest matches EIP-712 spec', bytesToHex(digest), '0xbe609aee343fb3c4b28e1df9e632fca64fcfaede20f02e86244efddf30957bd2');
}

console.log('0x53 official vector (PharosNetwork/pharos-proposal)');
{
  const signed =
    '0x53f8aa82053980010a82c3508080826000c0941563915e194d8cfba1943570603f7606a3115508b8418db884349cab407ff72e20e2210dce9c197fb20972669e5229c63b6797a9786813be0756a50d40116344bea784813e3edc06c12297b69c28bb517609c3da324f0001a095792930f25103b264d0214d94b1474761e60ac682fcf4fb872025f7fc0464d0a04ada0eb20f64b5be56c19f9c34fcf026079129a9393da5d5171ab398a1d441eb';
  const d = decodeSponsored(signed);
  check('14 fields decode; chain_id=1337, gas_limit=50000, contract creation', d.fields.chainId === 1337n && d.fields.gasLimit === 50000n && d.fields.to === null);
  eq('sender_digest', d.senderDigest, '0xbcdd6a47eb61aebd0bf0c10495715e0b79117e7574f9c29232a13c1dd469e761');
  eq('payer_digest', d.payerDigest, '0xa869aff4d1e5e7842591555af8f4d4ae957f4f16ce67846dae43ce4917401143');
  eq('recovered sender', d.sender, '0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a');
  eq('recovered payer (from payer_data)', d.recoveredPayer, '0x1563915e194d8cfba1943570603f7606a3115508');
  eq('transaction_hash', d.hash, '0xc66e09ea428485b2dbf61a7c74b39acaf302aa8670b3dd7d4f212c06709607fe');
  check('re-encoding reproduces the signed tx byte-for-byte', d.canonical === true);
}

console.log('0x53 sign/verify round trips');
{
  const senderKey = '0x' + '11'.repeat(32);
  const payerKey = '0x' + '22'.repeat(32);
  const base = {
    chainId: 688689,
    nonce: 4,
    maxPriorityFeePerGas: 1_000_000_000n,
    maxFeePerGas: 3_000_000_000n,
    gasLimit: 100_000,
    to: '0x' + 'ab'.repeat(20),
    value: 0,
    data: '0x1234abcd',
  };
  const s = signSponsored(base, senderKey, { payerKey });
  const d = decodeSponsored(s.raw);
  eq('EOA payer: sender recovered', d.sender, addressOf(senderKey));
  eq('EOA payer: payer recovered from payer_data', d.recoveredPayer, addressOf(payerKey));
  check('EOA payer: canonical encoding', d.canonical);
  eq('hash matches signer output', d.hash, s.hash);

  // spec test case 3: changing only to/value/data/access_list leaves payer_digest unchanged but changes sender_digest
  const f1 = { ...d.fields };
  const f2 = { ...d.fields, data: '0xdeadbeef' };
  eq('payer_digest ignores call data', bytesToHex(payerDigest(f2, d.sender)), bytesToHex(payerDigest(f1, d.sender)));
  check('sender_digest commits to call data', bytesToHex(senderDigest(f2)) !== bytesToHex(senderDigest(f1)));
  check('payer_digest commits to gas_limit', bytesToHex(payerDigest({ ...f1, gasLimit: 1n }, d.sender)) !== bytesToHex(payerDigest(f1, d.sender)));

  // contract payer with opaque payerData (the PolicySponsor case)
  const sp = '0x' + 'cd'.repeat(20);
  const c = signSponsored({ ...base, payer: sp, payerData: '0x' }, senderKey);
  const dc = decodeSponsored(c.raw);
  eq('contract payer: sender recovered', dc.sender, addressOf(senderKey));
  eq('contract payer: payer field', dc.fields.payer, sp);
  check('contract payer: empty payerData preserved', dc.fields.payerData === '0x');

  let threw = false;
  try {
    decodeSponsored('0x02c0');
  } catch {
    threw = true;
  }
  check('rejects non-0x53 envelope', threw);
}

console.log('EIP-1559 signer');
{
  const k = '0x' + '33'.repeat(32);
  const t = signEip1559({ chainId: 688689, nonce: 0, maxPriorityFeePerGas: 1, maxFeePerGas: 2, gasLimit: 21000, to: '0x' + '01'.repeat(20), value: 1, data: '0x' }, k);
  check('produces a 0x02 tx', t.raw.startsWith('0x02'));
}

console.log('Voucher payerData layout');
{
  const signerKey = '0x' + '44'.repeat(32);
  const v = { sender: '0x' + 'aa'.repeat(20), target: '0x' + 'bb'.repeat(20), selector: '0x12345678', nonce: 7, maxGas: 100000, deadline: 2000000000 };
  const out = signVoucher({ sponsor: '0x' + 'cc'.repeat(20), chainId: 688689, voucher: v, signerKey });
  const bytes = hexToBytes(out.payerData);
  check('payerData is 352 bytes (6 static words + offset + len + 3 padded sig words)', bytes.length === 352, `len=${bytes.length}`);
  check('offset word points past the 6 static words (0xe0)', bytes[6 * 32 + 31] === 0xe0 && bytes.slice(6 * 32, 6 * 32 + 31).every((x) => x === 0));
  check('signature length word == 65', bytes[7 * 32 + 31] === 65);
  eq('digest is deterministic', bytesToHex(voucherDigest({ sponsor: '0x' + 'cc'.repeat(20), chainId: 688689, voucher: v })), out.digest);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
