// Off-chain voucher for PolicySponsor: signed by the sponsor's voucherSigner, carried in the
// sponsored tx's payerData as abi.encode(Voucher, bytes signature).
import { typedDataDigest } from './eip712.mjs';
import { sign, signatureBytes65 } from './secp256k1.mjs';
import { encodeParams } from './abi.mjs';
import { bytesToHex } from './bytes.mjs';

export const VOUCHER_TYPES = {
  Voucher: [
    { name: 'sender', type: 'address' },
    { name: 'target', type: 'address' },
    { name: 'selector', type: 'bytes4' },
    { name: 'nonce', type: 'uint64' },
    { name: 'maxGas', type: 'uint64' },
    { name: 'deadline', type: 'uint64' },
  ],
};

export function voucherDigest({ sponsor, chainId, voucher }) {
  return typedDataDigest({
    domain: { name: 'PolicySponsor', version: '1', chainId, verifyingContract: sponsor },
    types: VOUCHER_TYPES,
    primaryType: 'Voucher',
    message: voucher,
  });
}

/** Returns the hex to place in the 0x53 tx `payer_data` field. */
export function signVoucher({ sponsor, chainId, voucher, signerKey }) {
  const digest = voucherDigest({ sponsor, chainId, voucher });
  const sig = signatureBytes65(sign(digest, signerKey));
  const v = voucher;
  return {
    digest: bytesToHex(digest),
    signature: bytesToHex(sig),
    payerData: bytesToHex(
      encodeParams(
        ['(address,address,bytes4,uint64,uint64,uint64)', 'bytes'],
        [[v.sender, v.target, v.selector, v.nonce, v.maxGas, v.deadline], sig],
      ),
    ),
  };
}
