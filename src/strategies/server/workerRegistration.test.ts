import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiKeyKeyTypeEnum } from 'zklighter-perps'
import {
  REGISTRATION_REFRESH_MARGIN_MS,
  REGISTRATION_RETRY_MS,
  type RegistrationTxRequest,
  type SignedWorkerRegistration,
  createWorkerRegistrar,
  signRegistrationTx,
  signWorkerRegistration,
} from './workerRegistration'

vi.mock('../..', async (original) => ({
  ...(await original<typeof import('../..')>()),
  getECDSAPubKeyExpiredAt: () => 1_800_000_600_000,
}))

const REQUEST: RegistrationTxRequest = {
  seed: 'ab'.repeat(32),
  chainId: 300,
  accountIndex: 7,
  apiKeyIndex: 4,
  nonce: 3,
}

const signers = (txInfo: Record<string, unknown> = { L1Sig: '0x00', ExpiredAt: 1000 }) => ({
  createClient: vi.fn((_: { seed: string }) =>
    Promise.resolve({ pk: 'cd'.repeat(40), prv: 'unused', body: 'unused' }),
  ),
  signChangePubKey: vi.fn(() =>
    Promise.resolve({ txInfo: JSON.stringify(txInfo), txHash: 'unused' }),
  ),
})

describe('signRegistrationTx', () => {
  it('signs with a placeholder L1Sig and hands the tx out with an empty one', async () => {
    const fake = signers({ AccountIndex: 7, L1Sig: `0x${'00'.repeat(65)}`, ExpiredAt: 1000 })

    expect(await signRegistrationTx(fake, REQUEST)).toEqual({
      publicKey: 'cd'.repeat(40),
      txInfo: JSON.stringify({ AccountIndex: 7, L1Sig: '', ExpiredAt: 1000 }),
      expiredAt: 1000,
    })
    expect(fake.createClient).toHaveBeenCalledWith({
      ...REQUEST,
      skipNonce: true,
      expiredAt: 1_800_000_600_000,
      keyType: ApiKeyKeyTypeEnum.Schnorr,
    })
    expect(fake.signChangePubKey).toHaveBeenCalledWith({
      accountIndex: 7,
      signature: `0x${'00'.repeat(65)}`,
      expiredAt: 1_800_000_600_000,
      nonce: 3,
      apiKeyIndex: 4,
      keyType: ApiKeyKeyTypeEnum.Schnorr,
    })
  })

  it('throws on a tx without ExpiredAt', async () => {
    await expect(signRegistrationTx(signers({ L1Sig: '' }), REQUEST)).rejects.toThrow(
      'The signed changePubKey has no ExpiredAt',
    )
  })
})

describe('signWorkerRegistration', () => {
  const target = { accountIndex: 7, apiKeyIndex: 4, chainId: 300 }

  it('signs a new seed with the next nonce when the target has none', async () => {
    const fake = signers()
    const fetchNonce = vi.fn(() => Promise.resolve(9))

    const signed = await signWorkerRegistration(
      { ...target, seed: null },
      { signers: fake, fetchNonce, generateSeed: () => 'ef'.repeat(32) },
    )

    expect(fetchNonce).toHaveBeenCalledWith(7, 4)
    expect(fake.createClient.mock.calls[0]?.[0]).toMatchObject({ seed: 'ef'.repeat(32), nonce: 9 })
    expect(signed).toMatchObject({
      seed: 'ef'.repeat(32),
      accountIndex: 7,
      apiKeyIndex: 4,
      nonce: 9,
    })
  })

  it('signs the pending seed again when the target has one', async () => {
    const fake = signers()
    const generateSeed = vi.fn(() => 'ef'.repeat(32))

    const signed = await signWorkerRegistration(
      { ...target, seed: 'ab'.repeat(32) },
      { signers: fake, fetchNonce: () => Promise.resolve(9), generateSeed },
    )

    expect(generateSeed).not.toHaveBeenCalled()
    expect(signed.seed).toBe('ab'.repeat(32))
  })
})

describe('createWorkerRegistrar', () => {
  const target = { accountIndex: 7, apiKeyIndex: 4, chainId: 300, seed: null }
  const TEN_MINUTES = 10 * 60_000

  const setup = () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    let nonce = 3
    const fake = {
      createClient: vi.fn((_: { seed: string }) =>
        Promise.resolve({ pk: 'cd'.repeat(40), prv: 'unused', body: 'unused' }),
      ),
      signChangePubKey: vi.fn(() =>
        Promise.resolve({
          txInfo: JSON.stringify({ L1Sig: '', ExpiredAt: Date.now() + TEN_MINUTES }),
          txHash: 'unused',
        }),
      ),
    }
    const fetchNonce = vi.fn(() => Promise.resolve(nonce++))
    const post = vi.fn()
    const onError = vi.fn()
    const registrar = createWorkerRegistrar({
      clock: {
        now: () => Date.now(),
        setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
        clearTimeout: (handle) => clearTimeout(handle),
      },
      signers: fake,
      fetchNonce,
      post,
      onError,
    })
    registrar.setTarget(target)
    return { registrar, fake, fetchNonce, post, onError }
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it('signs the same seed again before the registration expires', async () => {
    const { registrar, post } = setup()

    registrar.register()
    await vi.advanceTimersByTimeAsync(0)
    expect(post).toHaveBeenCalledTimes(1)
    const first = post.mock.calls[0]?.[0] as SignedWorkerRegistration

    await vi.advanceTimersByTimeAsync(TEN_MINUTES - REGISTRATION_REFRESH_MARGIN_MS - 1)
    expect(post).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)

    expect(post).toHaveBeenCalledTimes(2)
    const second = post.mock.calls[1]?.[0] as SignedWorkerRegistration
    expect(second.seed).toBe(first.seed)
    expect(second.nonce).toBe(4)
    expect(second.expiredAt).toBeGreaterThan(first.expiredAt)
  })

  it('retries a failed signing with a growing delay', async () => {
    const { registrar, fetchNonce, post, onError } = setup()
    fetchNonce.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'))

    registrar.register()
    await vi.advanceTimersByTimeAsync(0)
    expect(onError).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(REGISTRATION_RETRY_MS)
    expect(onError).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(REGISTRATION_RETRY_MS)
    expect(post).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(REGISTRATION_RETRY_MS)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('stops signing and forgets the seed once the signer is adopted', async () => {
    const { registrar, post } = setup()

    registrar.register()
    await vi.advanceTimersByTimeAsync(0)
    const first = post.mock.calls[0]?.[0] as SignedWorkerRegistration
    registrar.reset()
    await vi.advanceTimersByTimeAsync(TEN_MINUTES)
    expect(post).toHaveBeenCalledTimes(1)

    registrar.register()
    await vi.advanceTimersByTimeAsync(0)
    const second = post.mock.calls[1]?.[0] as SignedWorkerRegistration
    expect(second.seed).not.toBe(first.seed)
  })
})
