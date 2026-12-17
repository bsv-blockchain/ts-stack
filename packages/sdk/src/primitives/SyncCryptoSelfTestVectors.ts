// Known answers for the registration self-test of a synchronous crypto backend.
//
// Provenance: every value was produced once with @noble/curves (secp256k1 ECDSA with
// RFC 6979 and low-S, point arithmetic), node:crypto (hashes, HMAC, PBKDF2, AES-256-GCM)
// or the sendover BRC-42 vectors, and was checked against the SDK's JavaScript output.
// The values do not depend on the SDK's JavaScript code. Change a value by hand only
// together with the test that pins it.

export interface SyncCryptoVectorSet {
  /** Deterministic low-S DER signature of a 32-byte digest. */
  sign: Array<{ key: string; digest: string; der: string; pub: string }>
  /** The same for a digest at or above n. The SDK reduces such a digest before it calls a backend, so only the SDK entry points are checked with these. */
  signWide: Array<{ key: string; digest: string; der: string; pub: string }>
  pub: Array<{ key: string; c33: string; u65: string }>
  /** `scalar * point`. */
  ecdh: Array<{ scalar: string; point: string; c33: string; u65: string }>
  tweakPriv: Array<{ key: string; tweak: string; out: string }>
  tweakPub: Array<{ point: string; tweak: string; c33: string; u65: string }>
  /** BRC-42 child private key (hex invoice is the UTF-8 text, not hex). */
  brcPriv: Array<{ key: string; counterparty: string; invoice: string; out: string }>
  brcPub: Array<{ key: string; point: string; invoice: string; out: string }>
  recover: Array<{ digest: string; sig: string; id: number; c33: string; u65: string }>
  /** Digests of the bytes `(i * 7 + 3) & 0xff` for `i < len`. */
  hashes: Array<{ len: number; sha1: string; sha256: string; sha512: string; ripemd160: string }>
  /** HMAC of the bytes `(i * 5 + 1) & 0xff` for `i < len`. */
  hmacs: Array<{ key: string; len: number; sha256: string; sha512: string }>
  pb: Array<{ pw: string; salt: string; it: number; len: number; out: string }>
  /** AES-256-GCM, `sealed` is ciphertext followed by the 16-byte tag. */
  aes: Array<{ key: string; iv: string; plain: string; sealed: string }>
}

export const SELF_TEST_VECTORS: SyncCryptoVectorSet = {
  sign: [
    {
      key: '0000000000000000000000000000000000000000000000000000000000000001',
      digest: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      der: '3044022075601b1385909ea698e3fd6e26e5fa5105127bd2299d3ab0b9d9f93df5b8b99c022028ae7cc8f969e6b6fb1feac477818a75a46e8c364e88dfdc9880e1a5175c4bd1',
      pub: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
    },
    {
      key: '0000000000000000000000000000000000000000000000000000000000000002',
      digest: '0000000000000000000000000000000000000000000000000000000000000000',
      der: '304402203fdeb205601c7501de0436c322579c131efd2f45bb1106f6711c906b3ace405d0220022801050bee091ac1b8e4a20c9190730346c3c459f54a0fa5c28a520f94db1f',
      pub: '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
    },
    {
      key: '1e5edd45de6d22deebef4596b80444ffcc29143839c1dce18db470e25b4be7b5',
      digest: 'a0dc65ffca799873cbea0ac274015b9526505daaaed385155425f7337704883e',
      der: '3044022041a389937b20ac79a393bd397bd0d2c101c0eb2a96ead7a9e8ef0018487c16d002202e5e39ce2b3a805553daeba5850a93f779ca5c66fe43d64d19b6b193c1084f62',
      pub: '0278f0d98c4da2a72dbcbd46f2f086b892eb0946491ec85589e457a788d2b88d75'
    },
    {
      key: 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364140',
      digest: 'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364140',
      der: '30440220775b77bfac3c9bb88544cf7ba7da61a4e6123c820a7af482b207e82214e5a4de022057fcc4e78cba69e8728e72df755bb2d9b70c7546461d7fa17754a63a150d1245',
      pub: '0379be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
    }
  ],
  signWide: [],
  pub: [
    {
      key: '0000000000000000000000000000000000000000000000000000000000000001',
      c33: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      u65: '0479be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8'
    },
    {
      key: '1e5edd45de6d22deebef4596b80444ffcc29143839c1dce18db470e25b4be7b5',
      c33: '0278f0d98c4da2a72dbcbd46f2f086b892eb0946491ec85589e457a788d2b88d75',
      u65: '0478f0d98c4da2a72dbcbd46f2f086b892eb0946491ec85589e457a788d2b88d75d6592ae2ceb6aff7fb9deef580a713407579476736152c622d6a99c4a0c03e70'
    }
  ],
  ecdh: [
    {
      scalar: '1e5edd45de6d22deebef4596b80444ffcc29143839c1dce18db470e25b4be7b5',
      point: '0379be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      c33: '0378f0d98c4da2a72dbcbd46f2f086b892eb0946491ec85589e457a788d2b88d75',
      u65: '0478f0d98c4da2a72dbcbd46f2f086b892eb0946491ec85589e457a788d2b88d7529a6d51d314950080462110a7f58ecbf8a86b898c9ead39dd295663a5f3fbdbf'
    }
  ],
  tweakPriv: [
    {
      key: '0000000000000000000000000000000000000000000000000000000000000001',
      tweak: '0000000000000000000000000000000100000000000000000000000000003039',
      out: '000000000000000000000000000000010000000000000000000000000000303a'
    }
  ],
  tweakPub: [
    {
      point: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      tweak: '0000000000000000000000000000000100000000000000000000000000003039',
      c33: '02ae9a9a3c6cd49a3b2a84cce2f85054953102a480af9a619317d0359519c23f97',
      u65: '04ae9a9a3c6cd49a3b2a84cce2f85054953102a480af9a619317d0359519c23f9705ab19187e668f4d13d4d493c16e926af9f6ce18c0063c89aa2d87c9dbdddc4a'
    }
  ],
  brcPriv: [
    {
      key: '6a1751169c111b4667a6539ee1be6b7cd9f6e9c8fe011a5f2fe31e03a15e0ede',
      counterparty: '033f9160df035156f1c48e75eae99914fa1a1546bec19781e8eddb900200bff9d1',
      invoice: 'f3WCaUmnN9U=',
      out: '761656715bbfa172f8f9f58f5af95d9d0dfd69014cfdcacc9a245a10ff8893ef'
    }
  ],
  brcPub: [
    {
      key: '583755110a8c059de5cd81b8a04e1be884c46083ade3f779c1e022f6f89da94c',
      point: '02c0c1e1a1f7d247827d1bcf399f0ef2deef7695c322fd91a01a91378f101b6ffc',
      invoice: 'IBioA4D/OaE=',
      out: '03c1bf5baadee39721ae8c9882b3cf324f0bf3b9eb3fc1b8af8089ca7a7c2e669f'
    }
  ],
  recover: [
    {
      digest: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      sig: '75601b1385909ea698e3fd6e26e5fa5105127bd2299d3ab0b9d9f93df5b8b99c28ae7cc8f969e6b6fb1feac477818a75a46e8c364e88dfdc9880e1a5175c4bd1',
      id: 1,
      c33: '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
      u65: '0479be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8'
    }
  ],
  hashes: [
    {
      len: 3,
      sha1: '4201de9f98cb0a9b8cf52398be7802b55d45266a',
      sha256: '6ab0dba1f4f1dfbb37b4f9eeb092c09fca4900ad32bdcd147d8dde35d6c87c35',
      sha512:
        '8853167ab14c043919981a6409307ef68b5b726f4b80dcab259daa24b7cabcb8b4bbfd3e2e36ed98465059661f672e6529cdcc673e7eabfa78dd3186745b112a',
      ripemd160: '4198d88f75583a3c1b1dbf18501eaff97669ae63'
    },
    {
      len: 65,
      sha1: 'b05a80522b053d6dc7e0a517d0e70212c7dad11f',
      sha256: 'aacca6ff74fdbb296d165a45cecfa04e5127bc008770fbbdd48006f2d2fae95e',
      sha512:
        '22050d1b2c5bd016c4b04c3e84f513ffbbbc057f83dc9ab196fee6684e5ee19d98b84c6538b3c5e1fc67dbc484e9d0a198254e41d0fa0cf5106991e106632419',
      ripemd160: 'a03bc7711af42632ce8e675adbdc1d690a850f07'
    }
  ],
  hmacs: [
    {
      key: '6b6579',
      len: 43,
      sha256: 'edce25f9180b31526d0f38311faf8273747d2a2f19eb6c8ca0194c0b6b0f6c51',
      sha512:
        'f47aef9d9fbff3ef0ea9a247ad091cfbc8e413356e2405e5d683dae39605f727f79e602e3f2f135c946ccdc94dc66ee7647f50939e2292931cba0d82e92013b6'
    },
    {
      key: 'ababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababababab',
      len: 0,
      sha256: 'd9d73093d153f29a6d83e7d4ecc9ca644a9075664ad85bd32e06c69becef34f0',
      sha512:
        '6002e637b00a6f4b4671dac342947cb6d22f6c0daf72eeba44328eb41b0e7403d48a2b66aac33b2fa6bc9b472f66b071f19c36db01dfad262e590d49d5acc33b'
    }
  ],
  pb: [
    {
      pw: 'password',
      salt: 'salt',
      it: 1,
      len: 64,
      out: '867f70cf1ade02cff3752599a3a53dc4af34c7a669815ae5d513554e1c8cf252c02d470a285a0501bad999bfe943c08f050235d7d68b1da55e63f73b60a57fce'
    }
  ],
  aes: [
    {
      key: '02030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f2021',
      iv: '0205080b0e1114171a1d202326292c2f3235383b3e4144474a4d505356595c5f',
      plain: '020d18232e',
      sealed: 'c02b5b80aa07136c09d7dd4ce90e4670e400d1ee83'
    },
    {
      key: '0405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20212223',
      iv: '04070a0d101316191c1f2225',
      plain: '040f1a25303b46515c67727d88939ea9b4',
      sealed: '30f2906912354d85e17f2792816814cfaeb893c1e0e3013a85f7e30fc79fe0806e'
    }
  ]
}
