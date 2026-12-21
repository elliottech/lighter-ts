import { type WorkerSigner } from './protocol'
import { useLighterStore } from '../..'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiKeyKeyTypeEnum } from 'zklighter-perps'

import {
  SignerRejectedError,
  assertWorkerAccount,
  authenticateWorker,
  findWorkerSignerKeyError,
  getWorkerApiKeyIndex,
  isApikeysRejection,
  isSignerKeyRejection,
  isWorkerRegistered,
} from './workerAuth'

const createClient = vi.hoisted(() => vi.fn())
const createAuthToken = vi.hoisted(() => vi.fn())
const apikeys = vi.hoisted(() => vi.fn())
const captureWorkerException = vi.hoisted(() => vi.fn())

vi.mock('./captureWorkerException', () => ({ captureWorkerException }))

vi.mock('../..', async (original) => ({
  ...(await original<typeof import('../..')>()),
  createClient,
  getECDSAPubKeyExpiredAt: () => 1_800_000_600_000,
  apis: { accountApi: { apikeys } },
  transactionConfig: { signers: { createAuthToken } },
}))

const signer: WorkerSigner = {
  seed: 'seed-1',
  accountIndex: 42,
  apiKeyIndex: 3,
  chainId: 300,
}

describe('authenticateWorker', () => {
  beforeEach(() => {
    createClient.mockReset().mockResolvedValue({ pk: 'ABCD' })
    createAuthToken
      .mockReset()
      .mockResolvedValue({ token: 'auth-token-1', deadline: 1_900_000_000 })
    apikeys.mockReset()
  })

  it('creates the wasm client from the main thread signer', async () => {
    expect(isWorkerRegistered(42)).toBe(false)
    expect(() => getWorkerApiKeyIndex()).toThrow()
    await expect(authenticateWorker(signer)).resolves.toBe(42)
    expect(createClient).toHaveBeenCalledWith({
      expiredAt: 1_800_000_600_000,
      seed: 'seed-1',
      chainId: 300,
      accountIndex: 42,
      nonce: 0,
      apiKeyIndex: 3,
      keyType: ApiKeyKeyTypeEnum.Schnorr,
    })
    expect(isWorkerRegistered(42)).toBe(true)
    expect(isWorkerRegistered(7)).toBe(false)
    expect(getWorkerApiKeyIndex()).toBe(3)
    expect(useLighterStore.getState().accountIndex).toBe(42)
    expect(() => assertWorkerAccount(42)).not.toThrow()
    expect(() => assertWorkerAccount(7)).toThrow('The strategy worker signs for account 42, not 7')
  })

  it('creates an ECDSA client when the existing signer is ECDSA', async () => {
    await authenticateWorker({ ...signer, keyType: ApiKeyKeyTypeEnum.ECDSA })
    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({ keyType: ApiKeyKeyTypeEnum.ECDSA }),
    )
  })

  it.each([
    ['its address', '0xc7cddbf948d1F78144306Ac73F197482fe035C2a'],
    ['its Robinhood address', '0xc928584a7e3c2efba96CC128D0E86E28f6e35cA2'],
  ])('verifies an ECDSA key listed as %s', async (_, listedAddress) => {
    createClient.mockResolvedValue({
      pk: '0279BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798',
    })
    apikeys.mockResolvedValue({
      api_keys: [{ api_key_index: 3, public_key: listedAddress }],
    })
    const ecdsaSigner = { ...signer, keyType: ApiKeyKeyTypeEnum.ECDSA }
    await expect(authenticateWorker(ecdsaSigner, { verifyKey: true })).resolves.toBe(42)
    await expect(findWorkerSignerKeyError()).resolves.toBeNull()

    apikeys.mockResolvedValue({
      api_keys: [{ api_key_index: 3, public_key: '04f5dab89c5a9d30fd2f11f3ae5baf50267946cf' }],
    })
    await expect(findWorkerSignerKeyError()).resolves.toBe(
      'API key is no longer registered, authenticate again',
    )
  })

  it('verifies the key is still registered for the seed', async () => {
    apikeys.mockResolvedValue({ api_keys: [{ api_key_index: 3, public_key: '0xabcd' }] })
    await expect(authenticateWorker(signer, { verifyKey: true })).resolves.toBe(42)
    expect(apikeys).toHaveBeenCalledWith({ account_index: 42, api_key_index: 3 })
    await expect(findWorkerSignerKeyError()).resolves.toBeNull()

    apikeys.mockResolvedValue({ api_keys: [{ api_key_index: 3, public_key: '0x0000' }] })
    await expect(findWorkerSignerKeyError()).resolves.toBe(
      'API key is no longer registered, authenticate again',
    )
  })

  it('rejects a seed whose key was revoked or replaced, logging its key and account', async () => {
    captureWorkerException.mockReset()
    apikeys.mockResolvedValue({ api_keys: [] })
    await expect(authenticateWorker(signer, { verifyKey: true })).rejects.toThrow(
      new SignerRejectedError('API key is no longer registered, authenticate again'),
    )
    expect(captureWorkerException).toHaveBeenCalledWith(
      new Error('The API key is no longer registered for this seed'),
      { tags: { feature: 'strategy-worker-signer-key', accountIndex: 42, apiKeyIndex: 3 } },
    )
  })

  it('rejects a key index that was never registered', async () => {
    const response = new Response(JSON.stringify({ code: 21109, message: 'api key not found' }), {
      status: 400,
    })
    apikeys.mockRejectedValue(
      Object.assign(new Error('Response returned an error code'), {
        name: 'ResponseError',
        response,
      }),
    )
    await expect(authenticateWorker(signer, { verifyKey: true })).rejects.toThrow(
      'API key is no longer registered, authenticate again',
    )
  })

  it('fails the check, without rejecting the key, when the request fails', async () => {
    apikeys.mockRejectedValue(new TypeError('fetch failed'))
    await expect(authenticateWorker(signer, { verifyKey: true })).rejects.toThrow('fetch failed')
    await expect(authenticateWorker(signer, { verifyKey: true })).rejects.not.toBeInstanceOf(
      SignerRejectedError,
    )
    const response = new Response(JSON.stringify({ code: 20001 }), { status: 400 })
    apikeys.mockRejectedValue(
      Object.assign(new Error('bad request'), { name: 'ResponseError', response }),
    )
    await expect(authenticateWorker(signer, { verifyKey: true })).rejects.toThrow('bad request')
  })

  it('uses an authenticated apikeys request when checkRestrictions is set', async () => {
    apikeys.mockResolvedValue({
      api_keys: [
        { api_key_index: 3, public_key: '0xabcd', restrictions: { allowed_ips: ['5.6.7.8'] } },
      ],
    })
    await expect(
      authenticateWorker(signer, { verifyKey: true, checkRestrictions: true }),
    ).resolves.toBe(42)
    expect(createAuthToken).toHaveBeenCalledWith({ accountIndex: 42, apiKeyIndex: 3 })
    expect(apikeys).toHaveBeenCalledWith(
      { account_index: 42, api_key_index: 3 },
      { headers: { Authorization: 'auth-token-1', PreferAuthServer: 'true' } },
    )
    await expect(findWorkerSignerKeyError(true)).resolves.toBeNull()
  })

  it('rejects on 401 and 400 signer-rejection codes from authenticated apikeys', async () => {
    const rejectWith = (status: number, code: number) =>
      apikeys.mockRejectedValue(
        Object.assign(new Error('rejected'), {
          name: 'ResponseError',
          response: new Response(JSON.stringify({ code }), { status }),
        }),
      )

    rejectWith(401, 20013)
    await expect(
      authenticateWorker(signer, { verifyKey: true, checkRestrictions: true }),
    ).rejects.toThrow(
      new SignerRejectedError('API key is no longer registered, authenticate again'),
    )

    rejectWith(400, 21108)
    await expect(
      authenticateWorker(signer, { verifyKey: true, checkRestrictions: true }),
    ).rejects.toThrow(
      new SignerRejectedError('API key is no longer registered, authenticate again'),
    )

    rejectWith(400, 71001)
    await expect(
      authenticateWorker(signer, { verifyKey: true, checkRestrictions: true }),
    ).rejects.toThrow(new SignerRejectedError('API key has expired, authenticate again'))

    rejectWith(400, 71006)
    await expect(
      authenticateWorker(signer, { verifyKey: true, checkRestrictions: true }),
    ).rejects.toThrow(
      new SignerRejectedError('API key is restricted to other IPs, authenticate again'),
    )
  })
})

describe('isSignerKeyRejection', () => {
  const response = (status: number, body: unknown = { code: 20001 }) =>
    new Response(JSON.stringify(body), { status })

  it('is a 401, or a 400 rejecting the public key, expiry or IP', async () => {
    await expect(isSignerKeyRejection(response(401))).resolves.toBe(true)
    await expect(isSignerKeyRejection(response(400, { code: 21108 }))).resolves.toBe(true)
    await expect(isSignerKeyRejection(response(400, { code: 71001 }))).resolves.toBe(true)
    await expect(isSignerKeyRejection(response(400, { code: 71006 }))).resolves.toBe(true)
  })

  it('is not any other failure', async () => {
    await expect(isSignerKeyRejection(response(400))).resolves.toBe(false)
    await expect(isSignerKeyRejection(new Response('nope', { status: 400 }))).resolves.toBe(false)
    await expect(isSignerKeyRejection(response(429))).resolves.toBe(false)
    await expect(isSignerKeyRejection(response(500))).resolves.toBe(false)
  })
})

describe('isApikeysRejection', () => {
  const response = (status: number, body: unknown = { code: 20001 }) =>
    new Response(JSON.stringify(body), { status })

  it('matches all expected apikeys rejection responses', async () => {
    await expect(isApikeysRejection(response(401))).resolves.toBe(true)
    await expect(isApikeysRejection(response(400, { code: 21109 }))).resolves.toBe(true)
    await expect(isApikeysRejection(response(400, { code: 21108 }))).resolves.toBe(true)
    await expect(isApikeysRejection(response(400, { code: 71001 }))).resolves.toBe(true)
    await expect(isApikeysRejection(response(400, { code: 71006 }))).resolves.toBe(true)
  })

  it('does not match unexpected failures', async () => {
    await expect(isApikeysRejection(response(400))).resolves.toBe(false)
    await expect(isApikeysRejection(response(429))).resolves.toBe(false)
    await expect(isApikeysRejection(response(500))).resolves.toBe(false)
  })
})
