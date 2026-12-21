import { ApiKeyKeyTypeEnum } from 'zklighter-perps'

import { type WorkerSigner } from './protocol'
import {
  apis,
  createClient,
  getECDSAPubKeyExpiredAt,
  transactionConfig,
  useLighterStore,
} from '../..'
import { formatUnknownError } from '../engine/errors'
import { isListedApiKey } from '../../utils/apiKeyAddress'
import { captureWorkerException } from './captureWorkerException'

/** The seed or its API key is unusable; only a new signer fixes it, unlike a failed request. */
export class SignerRejectedError extends Error {
  override readonly name = 'SignerRejectedError'
}

let authenticatedSigner:
  | (Pick<WorkerSigner, 'accountIndex' | 'apiKeyIndex'> & { publicKey: string })
  | null = null

const API_KEY_NOT_FOUND_CODE = 21109
const INVALID_PUBLIC_KEY_CODE = 21108
const API_KEY_EXPIRED_CODE = 71001
const API_KEY_IP_NOT_ALLOWED_CODE = 71006

const SIGNER_KEY_REJECTION_CODES = new Set([
  INVALID_PUBLIC_KEY_CODE,
  API_KEY_EXPIRED_CODE,
  API_KEY_IP_NOT_ALLOWED_CODE,
])

export const isSignerKeyRejectionCode = (code: number): boolean =>
  SIGNER_KEY_REJECTION_CODES.has(code)

const readErrorCode = async (response: Response): Promise<number | undefined> => {
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { code?: number } | null
  return body?.code
}

/**
 * Whether a failed response is how a revoked, replaced, expired or
 * IP-restricted API key shows: a 401 on an authenticated read, or a 400 with
 * one of the backend's signer-key rejection codes.
 */
export const isSignerKeyRejection = async (response: Response): Promise<boolean> => {
  if (response.status === 401) return true
  if (response.status !== 400) return false
  const code = await readErrorCode(response)
  return code !== undefined && SIGNER_KEY_REJECTION_CODES.has(code)
}

const getResponseError = (error: unknown): Response | null => {
  if ((error as { name?: string } | null)?.name !== 'ResponseError') return null
  return (error as { response?: Response }).response ?? null
}

// An index that never had a key is a 400 (21109), and an authenticated apikeys
// check also returns 401 or 400 (21108/71001/71006) when the key is unusable.
const classifyApikeysResponse = async (
  response: Response,
  authenticated: boolean,
): Promise<'notRegistered' | 'expired' | 'ipNotAllowed' | null> => {
  if (authenticated && response.status === 401) return 'notRegistered'
  if (response.status !== 400) return null
  const code = await readErrorCode(response)
  if (code === API_KEY_NOT_FOUND_CODE) return 'notRegistered'
  if (!authenticated) return null
  if (code === INVALID_PUBLIC_KEY_CODE) return 'notRegistered'
  if (code === API_KEY_EXPIRED_CODE) return 'expired'
  if (code === API_KEY_IP_NOT_ALLOWED_CODE) return 'ipNotAllowed'
  return null
}

/** Whether a failed `/api/v1/apikeys` response is an expected rejection classified by `findSignerKeyError`. */
export const isApikeysRejection = async (response: Response): Promise<boolean> =>
  (await classifyApikeysResponse(response, true)) !== null

const classifyApikeysError = async (
  error: unknown,
  authenticated: boolean,
): Promise<'notRegistered' | 'expired' | 'ipNotAllowed' | null> => {
  const response = getResponseError(error)
  return response ? classifyApikeysResponse(response, authenticated) : null
}

/** Null while the key is registered with this public key and allowed by the backend; throws when the check itself fails. */
const findSignerKeyError = async (
  accountIndex: number,
  apiKeyIndex: number,
  publicKey: string,
  checkRestrictions = false,
): Promise<string | null> => {
  const params = { account_index: accountIndex, api_key_index: apiKeyIndex }
  const initOverrides = checkRestrictions
    ? await transactionConfig.signers
        .createAuthToken({ accountIndex, apiKeyIndex })
        .then(({ token }) => {
          if (!token) throw new Error('Could not create auth token for signer key check')
          return { headers: { Authorization: token, PreferAuthServer: 'true' } }
        })
    : undefined
  let rejection: 'notRegistered' | 'expired' | 'ipNotAllowed' | null = null
  const apiKeys = await (initOverrides
    ? apis.accountApi.apikeys(params, initOverrides)
    : apis.accountApi.apikeys(params)
  ).then(
    ({ api_keys }) => api_keys,
    async (error: unknown) => {
      rejection = await classifyApikeysError(error, initOverrides !== undefined)
      if (rejection !== null) return []
      throw error
    },
  )
  if (rejection === 'ipNotAllowed') {
    captureWorkerException(new Error('The API key is restricted to other IPs'), {
      tags: { feature: 'strategy-worker-signer-key', accountIndex, apiKeyIndex },
    })
    return 'API key is restricted to other IPs, authenticate again'
  }
  if (rejection === 'expired') {
    captureWorkerException(new Error('The API key has expired'), {
      tags: { feature: 'strategy-worker-signer-key', accountIndex, apiKeyIndex },
    })
    return 'API key has expired, authenticate again'
  }
  const registered = apiKeys.find((key) => key.api_key_index === apiKeyIndex)
  if (!isListedApiKey(registered?.public_key, publicKey)) {
    captureWorkerException(new Error('The API key is no longer registered for this seed'), {
      tags: { feature: 'strategy-worker-signer-key', accountIndex, apiKeyIndex },
    })
    return 'API key is no longer registered, authenticate again'
  }
  return null
}

export const findWorkerSignerKeyError = (checkRestrictions = false): Promise<string | null> => {
  if (!authenticatedSigner)
    return Promise.reject(new Error('The strategy worker is not authenticated'))
  const { accountIndex, apiKeyIndex, publicKey } = authenticatedSigner
  return findSignerKeyError(accountIndex, apiKeyIndex, publicKey, checkRestrictions)
}

export const isWorkerRegistered = (accountIndex: number) =>
  authenticatedSigner?.accountIndex === accountIndex

export const getWorkerAccountIndex = (): number | null => authenticatedSigner?.accountIndex ?? null

/** The worker holds one wasm client; it cannot sign for any other account. */
export const assertWorkerAccount = (accountIndex: number): void => {
  if (isWorkerRegistered(accountIndex)) return
  throw new Error(
    `The strategy worker signs for account ${getWorkerAccountIndex()}, not ${accountIndex}`,
  )
}

export const getWorkerApiKeyIndex = (): number => {
  if (!authenticatedSigner) {
    throw new Error('The strategy worker is not authenticated')
  }
  return authenticatedSigner.apiKeyIndex
}

/** Resolves to the account the worker's wasm client was created for. */
export const authenticateWorker = async (
  signer: WorkerSigner | null,
  {
    verifyKey = false,
    checkRestrictions = false,
  }: { verifyKey?: boolean; checkRestrictions?: boolean } = {},
): Promise<number> => {
  if (!signer) throw new SignerRejectedError('missing signer')
  const { pk } = await createClient({
    expiredAt: getECDSAPubKeyExpiredAt(),
    seed: signer.seed,
    chainId: signer.chainId,
    accountIndex: signer.accountIndex,
    nonce: 0,
    apiKeyIndex: signer.apiKeyIndex,
    keyType: signer.keyType ?? ApiKeyKeyTypeEnum.Schnorr,
  }).catch((error: unknown) => {
    throw new SignerRejectedError(formatUnknownError(error))
  })
  if (verifyKey) {
    const keyError = await findSignerKeyError(
      signer.accountIndex,
      signer.apiKeyIndex,
      pk,
      checkRestrictions,
    )
    if (keyError !== null) throw new SignerRejectedError(keyError)
  }
  authenticatedSigner = {
    accountIndex: signer.accountIndex,
    apiKeyIndex: signer.apiKeyIndex,
    publicKey: pk,
  }
  // Store selectors default to this account, as they do on the main thread.
  useLighterStore.setState({ accountIndex: signer.accountIndex })
  return signer.accountIndex
}
