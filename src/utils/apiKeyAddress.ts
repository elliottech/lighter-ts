import { bytesToHex, concat, hexToBytes, keccak256, numberToBytes, stringToBytes } from 'viem'

const SECP256K1_P = 2n ** 256n - 2n ** 32n - 977n
const ECDSA_ADDRESS_DOMAIN = stringToBytes('LIGHTER_L2_ECDSA_V1')
const COMPRESSED_KEY_PATTERN = /^0[23][0-9a-f]{64}$/
const ADDRESS_PATTERN = /^[0-9a-f]{40}$/

const normalizeKey = (key: string) => key.toLowerCase().replace(/^0x/, '')

const modPow = (base: bigint, exponent: bigint, modulus: bigint) => {
  let result = 1n
  let b = base % modulus
  let e = exponent
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus
    b = (b * b) % modulus
    e >>= 1n
  }
  return result
}

/**
 * The address `/apikeys` lists for a compressed ECDSA public key:
 * `keccak256("LIGHTER_L2_ECDSA_V1" || x || y)[12:]`, lowercase hex without 0x.
 * Null for a key that is not a point on secp256k1, like the zero key of a revoked slot.
 */
export const getECDSAApiKeyAddress = (publicKey: string): string | null => {
  const key = normalizeKey(publicKey)
  if (!COMPRESSED_KEY_PATTERN.test(key)) return null
  const x = BigInt(`0x${key.slice(2)}`)
  if (x >= SECP256K1_P) return null
  const ySquared = (modPow(x, 3n, SECP256K1_P) + 7n) % SECP256K1_P
  let y = modPow(ySquared, (SECP256K1_P + 1n) / 4n, SECP256K1_P)
  if ((y * y) % SECP256K1_P !== ySquared) return null
  if ((y & 1n) !== BigInt(Number.parseInt(key.slice(0, 2), 16) & 1)) y = SECP256K1_P - y
  const hash = keccak256(
    concat([ECDSA_ADDRESS_DOMAIN, hexToBytes(`0x${key.slice(2)}`), numberToBytes(y, { size: 32 })]),
    'bytes',
  )
  return bytesToHex(hash.slice(12)).slice(2)
}

/** Whether the listed address is the one `/apikeys` gives for this ECDSA public key. */
export const isECDSAApiKeyAddressOf = (listedKey: string, publicKey: string) => {
  const listed = normalizeKey(listedKey)
  return ADDRESS_PATTERN.test(listed) && getECDSAApiKeyAddress(publicKey) === listed
}

/**
 * Whether the `public_key` `/apikeys` lists for a slot is this public key. ECDSA keys are listed
 * either as the key itself or as its address, so this holds before and after the backend switches.
 */
export const isListedApiKey = (listedKey: string | undefined, publicKey: string) =>
  listedKey !== undefined &&
  (normalizeKey(listedKey) === normalizeKey(publicKey) ||
    isECDSAApiKeyAddressOf(listedKey, publicKey))
