import { randomBytes } from 'node:crypto'
import { ApiKeyKeyTypeEnum } from 'zklighter-perps'

import { type Signers, getECDSAPubKeyExpiredAt } from '../..'
import type { Clock } from '../engine/types'
import type { StrategiesServerRegistration } from '../wsProtocol'

// The signer only checks an L1Sig's length, and the key's signature does not cover it.
const PLACEHOLDER_L1_SIG = `0x${'00'.repeat(65)}`

export interface RegistrationTxRequest {
  seed: string
  chainId: number
  accountIndex: number
  apiKeyIndex: number
  nonce: number
}

export interface SignedRegistrationTx {
  publicKey: string
  /** With `L1Sig` empty. */
  txInfo: string
  expiredAt: number
}

type RegistrationTxSigners = Pick<Signers, 'createClient' | 'signChangePubKey'>

/** Signs the seed key's changePubKey, for the frontend to add the wallet's `L1Sig`. */
export const signRegistrationTx = async (
  signers: RegistrationTxSigners,
  { seed, chainId, accountIndex, apiKeyIndex, nonce }: RegistrationTxRequest,
): Promise<SignedRegistrationTx> => {
  const transactionExpiredAt = getECDSAPubKeyExpiredAt()
  const { pk } = await signers.createClient({
    seed,
    chainId,
    accountIndex,
    nonce,
    apiKeyIndex,
    expiredAt: transactionExpiredAt,
    skipNonce: true,
    keyType: ApiKeyKeyTypeEnum.Schnorr,
  })
  const { txInfo } = await signers.signChangePubKey({
    accountIndex,
    signature: PLACEHOLDER_L1_SIG,
    nonce,
    apiKeyIndex,
    expiredAt: transactionExpiredAt,
    keyType: ApiKeyKeyTypeEnum.Schnorr,
  })
  const tx = JSON.parse(txInfo) as Record<string, unknown>
  const expiredAt = tx.ExpiredAt
  if (typeof expiredAt !== 'number' || !Number.isSafeInteger(expiredAt)) {
    throw new Error('The signed changePubKey has no ExpiredAt')
  }
  return { publicKey: pk, txInfo: JSON.stringify({ ...tx, L1Sig: '' }), expiredAt }
}

/** Where a worker whose signer was rejected registers a new key. */
export interface WorkerRegistrationTarget {
  accountIndex: number
  apiKeyIndex: number
  chainId: number
  /** The pending seed to sign for again; a new one is generated when null. */
  seed: string | null
}

/** A registration with the seed it was signed for, which only the server keeps. */
export type SignedWorkerRegistration = StrategiesServerRegistration & { seed: string }

const generateHexSeed = () => randomBytes(32).toString('hex')

/**
 * Signs the changePubKey of the target's seed, or of a new one, with the
 * nonce the backend expects next. Replaces the wasm client of the account.
 */
export const signWorkerRegistration = async (
  { accountIndex, apiKeyIndex, chainId, seed }: WorkerRegistrationTarget,
  {
    signers,
    fetchNonce,
    generateSeed = generateHexSeed,
  }: {
    signers: RegistrationTxSigners
    fetchNonce: (accountIndex: number, apiKeyIndex: number) => Promise<number>
    generateSeed?: () => string
  },
): Promise<SignedWorkerRegistration> => {
  const registrationSeed = seed ?? generateSeed()
  const nonce = await fetchNonce(accountIndex, apiKeyIndex)
  const tx = await signRegistrationTx(signers, {
    seed: registrationSeed,
    chainId,
    accountIndex,
    apiKeyIndex,
    nonce,
  })
  return { seed: registrationSeed, accountIndex, apiKeyIndex, nonce, ...tx }
}

export const REGISTRATION_RETRY_MS = 5_000
export const REGISTRATION_RETRY_MAX_MS = 60_000
/** How long before its changePubKey expires a registration is signed again. */
export const REGISTRATION_REFRESH_MARGIN_MS = 60_000

/**
 * Signs registrations for the target, retrying a failed one, and signs the
 * same seed again before each expires, so the frontend always has one it can send.
 */
export const createWorkerRegistrar = ({
  clock,
  signers,
  fetchNonce,
  post,
  onError,
}: {
  clock: Clock
  signers: RegistrationTxSigners
  fetchNonce: (accountIndex: number, apiKeyIndex: number) => Promise<number>
  post: (registration: SignedWorkerRegistration) => void
  onError: (error: unknown) => void
}) => {
  let target: WorkerRegistrationTarget | null = null
  let registering = false
  let retryMs = REGISTRATION_RETRY_MS
  let timer: number | null = null

  const cancel = () => {
    if (timer !== null) clock.clearTimeout(timer)
    timer = null
  }

  const schedule = (ms: number) => {
    cancel()
    timer = clock.setTimeout(() => {
      timer = null
      register()
    }, ms)
  }

  const register = () => {
    const signing = target
    if (!signing || registering) return
    registering = true
    signWorkerRegistration(signing, { signers, fetchNonce })
      .then(
        (registration) => {
          retryMs = REGISTRATION_RETRY_MS
          if (target === signing) target = { ...signing, seed: registration.seed }
          post(registration)
          schedule(
            Math.max(0, registration.expiredAt - REGISTRATION_REFRESH_MARGIN_MS - clock.now()),
          )
        },
        (error: unknown) => {
          onError(error)
          schedule(retryMs)
          retryMs = Math.min(retryMs * 2, REGISTRATION_RETRY_MAX_MS)
        },
      )
      .finally(() => {
        registering = false
      })
  }

  return {
    setTarget: (next: WorkerRegistrationTarget) => {
      target = next
    },
    /** The signer was adopted: a later rejection registers a new seed. */
    reset: () => {
      cancel()
      if (target) target = { ...target, seed: null }
    },
    register,
  }
}
