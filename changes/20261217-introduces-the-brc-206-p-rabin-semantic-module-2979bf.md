---
release:
  "@bsv/rabin-permission-module": initial
---
Introduces the BRC-206 p rabin semantic module. Applications obtain a wallet-held Rabin public key and canonical Rabin signatures over arbitrary data through BRC-100 encrypt, with no new method or wire message. Results are the minimally encoded Script numbers that Rúnar verifyRabinSig reads. Only encrypt is accepted, p rabin baskets and labels are refused, authorization comes before key derivation, and key generation runs in bounded cooperative slices. Grants are protocol-level as BRC-206 specifies, and each authorization request carries a grant description, including wallet-written prompt text, stating that approval covers key and sign requests for any message under the protocol until the grant expires.

## Migration

No consumer migration is required; this is the first release.
