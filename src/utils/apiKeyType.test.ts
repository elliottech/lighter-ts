import { describe, expect, it } from 'vitest'
import { type ApiKey, ApiKeyKeyTypeEnum } from 'zklighter-perps'

import { convertApiKey, getApiKeyTypeFromPublicKey } from './restApiConversion'

const SCHNORR_PUBLIC_KEY = `02${'ab'.repeat(39)}`
const ECDSA_PUBLIC_KEY = `03${'ab'.repeat(32)}`

describe('getApiKeyTypeFromPublicKey', () => {
  it('reads a 40-byte key as Schnorr, also when it starts with 02', () => {
    expect(getApiKeyTypeFromPublicKey(SCHNORR_PUBLIC_KEY)).toBe(ApiKeyKeyTypeEnum.Schnorr)
    expect(getApiKeyTypeFromPublicKey(`0x${SCHNORR_PUBLIC_KEY}`)).toBe(ApiKeyKeyTypeEnum.Schnorr)
  })

  it('reads a 33-byte key as ECDSA, with or without 0x', () => {
    expect(getApiKeyTypeFromPublicKey(ECDSA_PUBLIC_KEY)).toBe(ApiKeyKeyTypeEnum.ECDSA)
    expect(getApiKeyTypeFromPublicKey(`0x${ECDSA_PUBLIC_KEY}`)).toBe(ApiKeyKeyTypeEnum.ECDSA)
  })

  it('reads revoked keys by their length', () => {
    expect(getApiKeyTypeFromPublicKey('0'.repeat(80))).toBe(ApiKeyKeyTypeEnum.Schnorr)
    expect(getApiKeyTypeFromPublicKey(`02${'0'.repeat(64)}`)).toBe(ApiKeyKeyTypeEnum.ECDSA)
  })
})

describe('convertApiKey', () => {
  const apiKey = (overrides: Partial<ApiKey>) => overrides as ApiKey

  it('derives a missing key_type from the public key', () => {
    expect(convertApiKey(apiKey({ public_key: SCHNORR_PUBLIC_KEY })).key_type).toBe(
      ApiKeyKeyTypeEnum.Schnorr,
    )
    expect(convertApiKey(apiKey({ public_key: ECDSA_PUBLIC_KEY })).key_type).toBe(
      ApiKeyKeyTypeEnum.ECDSA,
    )
  })

  it('keeps the key_type the server returned', () => {
    expect(
      convertApiKey(apiKey({ public_key: ECDSA_PUBLIC_KEY, key_type: ApiKeyKeyTypeEnum.Schnorr }))
        .key_type,
    ).toBe(ApiKeyKeyTypeEnum.Schnorr)
  })
})
