import { describe, expect, it } from 'vitest'

import { getECDSAApiKeyAddress, isListedApiKey } from './apiKeyAddress'

const GENERATOR = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const GENERATOR_ADDRESS = 'c7cddbf948d1f78144306ac73f197482fe035c2a'
const NEGATED_GENERATOR = '0379be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
const NEGATED_GENERATOR_ADDRESS = '04f5dab89c5a9d30fd2f11f3ae5baf50267946cf'
const DOUBLED_GENERATOR = '02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5'
const DOUBLED_GENERATOR_ADDRESS = '0982a89dc20edb5f62325f514c8da67e26ad9f11'
const REVOKED_ECDSA_KEY = `02${'0'.repeat(64)}`
const SCHNORR_KEY = 'ab'.repeat(40)

describe('getECDSAApiKeyAddress', () => {
  it('gives the address the backend lists, for even and odd y', () => {
    expect(getECDSAApiKeyAddress(GENERATOR)).toBe(GENERATOR_ADDRESS)
    expect(getECDSAApiKeyAddress(NEGATED_GENERATOR)).toBe(NEGATED_GENERATOR_ADDRESS)
    expect(getECDSAApiKeyAddress(DOUBLED_GENERATOR)).toBe(DOUBLED_GENERATOR_ADDRESS)
    expect(getECDSAApiKeyAddress(`0x${GENERATOR.toUpperCase()}`)).toBe(GENERATOR_ADDRESS)
  })

  it('has no address for a revoked key or a key that is not compressed ECDSA', () => {
    expect(getECDSAApiKeyAddress(REVOKED_ECDSA_KEY)).toBeNull()
    expect(getECDSAApiKeyAddress(SCHNORR_KEY)).toBeNull()
    expect(getECDSAApiKeyAddress(GENERATOR_ADDRESS)).toBeNull()
  })
})

describe('isListedApiKey', () => {
  it('matches an ECDSA key listed as its address', () => {
    expect(isListedApiKey(GENERATOR_ADDRESS, GENERATOR)).toBe(true)
    expect(isListedApiKey(`0x${GENERATOR_ADDRESS}`, GENERATOR)).toBe(true)
    expect(isListedApiKey('0xc7cddbf948d1F78144306Ac73F197482fe035C2a', GENERATOR)).toBe(true)
  })

  it('matches a key listed as itself', () => {
    expect(isListedApiKey(GENERATOR, GENERATOR)).toBe(true)
    expect(isListedApiKey(SCHNORR_KEY, `0x${SCHNORR_KEY}`)).toBe(true)
  })

  it('rejects another key, another address and a revoked slot', () => {
    expect(isListedApiKey(NEGATED_GENERATOR_ADDRESS, GENERATOR)).toBe(false)
    expect(isListedApiKey(DOUBLED_GENERATOR, GENERATOR)).toBe(false)
    expect(isListedApiKey(REVOKED_ECDSA_KEY, GENERATOR)).toBe(false)
    expect(isListedApiKey(undefined, GENERATOR)).toBe(false)
  })
})
