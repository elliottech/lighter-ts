import type { RespSendTx } from 'zklighter-perps'
import {
  TX_LOOKUP_ATTEMPTS,
  TX_LOOKUP_RETRY_DELAY,
  TX_LOOKUP_TIMEOUT,
  TX_TIMEOUT,
} from '../constants/order'
import { TX_STATUSES } from '../constants/shared'
import { apis } from '../lib/apis'
import { errorReporting } from '../lib/errorReporting'
import { transactionConfig } from '../lib/transactionConfig'
import type { Tx } from '../store/types'
import type { TxEventInfo } from '../types/api-types'
import { ApiError } from '../types/ApiError'
import type { TxResponse } from '../types/order'
import type { TxTypes } from '../types/user'
import { hasCodegenResponse, parseErrorFromCodegen } from '../utils/parseErrorFromCodegen'
import { parseRequestBodyToFormData } from '../utils/parseRequestBodyToFormData'
import { useWsSubStore } from '../ws-sub-store/useWsSubStore'
import { subscribeToAccountTx, unsubscribeToAccountTx } from '../ws-sub-store/utils'
import {
  isWsTxDisconnectedError,
  isWsTxNotSentError,
  sendTxViaWs,
} from '../ws-sub-store/wsTxClient'
import { getNonce } from './getNonce'

export const INVALID_NONCE_CODE = 21104
export const MAX_NONCE_RETRIES = 3
// The order is no longer on the book: it filled, was cancelled or expired before the tx executed.
export const INVALID_ORDER_INDEX_CODE = 21700

export const isInvalidOrderIndexError = (error: unknown) =>
  error instanceof ApiError && error.code === INVALID_ORDER_INDEX_CODE

// The tx was neither confirmed nor found by hash in time. It can still execute until its ExpiredAt.
export class TxTimeoutError extends Error {
  constructor(public txHash: string) {
    super('Tx Timeout')
    Object.setPrototypeOf(this, TxTimeoutError.prototype)
  }
}

export const isTxTimeoutError = (error: unknown): error is TxTimeoutError =>
  error instanceof TxTimeoutError

// Both apps show a dedicated toast for these.
const ORDER_COUNT_LIMIT_CODES = [21717, 21718, 21719, 21720]

// Expected rejections the user already sees, so they are not reported.
const UNREPORTED_CODES = new Set([...ORDER_COUNT_LIMIT_CODES, 20558, 21739])

const isUnreportedError = (error: Error) =>
  error instanceof ApiError && error.code !== undefined && UNREPORTED_CODES.has(error.code)

export const handleTxError = (
  error: string | Error,
  txHash: string,
  additionalTags?: Record<string, string | number>,
) => {
  const errorObj = typeof error === 'string' ? new Error(error) : error
  if (!isUnreportedError(errorObj)) {
    errorReporting.captureException(errorObj, { tags: { txHash, ...additionalTags } })
  }
  return errorObj
}

// `ae` carries the backend error as JSON, e.g. {"code":21700,"message":"invalid order index"}
const parseAppError = (ae?: string): { code: number; message: string } | null => {
  if (!ae) return null
  try {
    const { code, message } = JSON.parse(ae) as { code?: unknown; message?: unknown }
    if (typeof code === 'number' && typeof message === 'string') return { code, message }
  } catch {
    // plain-string app error
  }
  return null
}

export const checkTxStatus = (
  tx: Tx,
  txHash: string,
): { isSuccess: true; error: null } | { isSuccess: false; error: Error } => {
  const { ae, code, message } = JSON.parse(tx.event_info) as TxEventInfo

  if (tx.status === TX_STATUSES.StatusFailed || !!ae) {
    const appError = code && message ? { code, message } : parseAppError(ae)
    const error = appError
      ? new ApiError(appError.message, appError.code)
      : handleTxError(ae ?? 'Unknown error', txHash)
    return { isSuccess: false, error }
  }

  return { isSuccess: true, error: null }
}

// fetch has no timeout of its own, and after a network drop the request can sit
// on a dead connection indefinitely. Without a bound here the tx promise never
// settles and the caller's pending state never clears. The request is aborted
// too, so a retry is not queued behind it on the same dead connection.
export const withTxLookupTimeout = (txHash: string, lookup: (signal: AbortSignal) => Promise<Tx>) =>
  new Promise<Tx>((resolve, reject) => {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => {
      controller.abort()
      reject(new TxTimeoutError(txHash))
    }, TX_LOOKUP_TIMEOUT)
    lookup(controller.signal)
      .then(resolve, reject)
      .finally(() => clearTimeout(timeoutId))
  })

// A lookup can fail, time out or find the tx still pending. Each of those is
// worth another try. The last attempt's result is used as it is.
export const lookupTxWithRetry = async (
  txHash: string,
  lookup: (signal: AbortSignal) => Promise<Tx>,
) => {
  for (let attempt = 1; ; attempt++) {
    const isLastAttempt = attempt >= TX_LOOKUP_ATTEMPTS
    try {
      const tx = await withTxLookupTimeout(txHash, lookup)
      if (tx.status !== TX_STATUSES.StatusPending || isLastAttempt) return tx
    } catch (e) {
      if (isLastAttempt) throw e
    }
    await new Promise((resolve) => setTimeout(resolve, TX_LOOKUP_RETRY_DELAY))
  }
}

export const handleAndSendTxResponse = (txType: TxTypes, { txHash, txInfo }: TxResponse) =>
  new Promise<Tx>((resolve, reject) => {
    let settled = false
    let lookupStarted = false

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutId)
      unsubscribeToAccountTx(callback)
      fn()
    }

    const settleByLookup = async () => {
      if (settled || lookupStarted) return
      lookupStarted = true
      clearTimeout(timeoutId)
      unsubscribeToAccountTx(callback)

      try {
        const tx = await lookupTxWithRetry(txHash, (signal) =>
          apis.transactionApi.tx({ by: 'hash', value: txHash }, { signal }),
        )
        const { isSuccess, error } = checkTxStatus(tx, txHash)

        finish(() => {
          if (isSuccess) {
            resolve(tx)
          } else {
            reject(error)
          }
        })
      } catch {
        finish(() => {
          const timeoutError = handleTxError(new TxTimeoutError(txHash), txHash)
          reject(timeoutError)
        })
      }
    }

    const timeoutId = setTimeout(() => {
      void settleByLookup()
    }, TX_TIMEOUT)

    const callback = (tx: Tx) => {
      const { hash, status } = tx

      if (hash !== txHash || status === TX_STATUSES.StatusPending) {
        return
      }

      finish(() => {
        try {
          const { isSuccess, error } = checkTxStatus(tx, txHash)

          if (isSuccess) {
            resolve(tx)
          } else {
            reject(error)
          }
        } catch (e) {
          reject(e)
        }
      })
    }

    subscribeToAccountTx(callback)

    const sendRest = () => {
      const reqBody = { tx_type: txType, tx_info: txInfo, price_protection: false }

      apis.transactionApi
        .sendTx(reqBody, { body: parseRequestBodyToFormData(reqBody) })
        .catch((e) => {
          // Without a response the tx may still have reached the server, so the
          // by-hash lookup after TX_TIMEOUT settles it instead.
          if (settled || !hasCodegenResponse(e)) return

          return parseErrorFromCodegen(e)
            .then(({ message, code }) =>
              finish(() => reject(handleTxError(new ApiError(message, code), txHash, { message }))),
            )
            .catch((err) => finish(() => reject(err)))
        })
    }

    const ws = transactionConfig.sendTxTransport === 'ws' ? useWsSubStore.getState().ws : null
    if (!ws) {
      sendRest()
      return
    }

    sendTxViaWs(ws, txType, txInfo).catch((e: unknown) => {
      if (settled) return
      if (isWsTxNotSentError(e)) {
        sendRest()
        return
      }
      if (isWsTxDisconnectedError(e)) {
        void settleByLookup()
        return
      }
      if (e instanceof ApiError) {
        if (e.code !== undefined) transactionConfig.onWsTxRejected?.(e.code)
        finish(() => reject(handleTxError(e, txHash, { message: e.message })))
        return
      }
      finish(() => reject(e))
    })
  })

const accountWsSendQueues = new Map<number, Promise<void>>()

// Serializes `getNonce -> sign -> dispatch` per account when sending over WS,
// releasing the queue as soon as the frame is written to the socket (without
// waiting for the WS ack or L2 execution) so concurrent calls stay strictly
// FIFO on the wire and in nonce order.
export const enqueueWsSignAndDispatch = <T>(
  accountIndex: number,
  signAndDispatch: () => Promise<{ execution: Promise<T> }>,
): Promise<T> => {
  if (transactionConfig.sendTxTransport !== 'ws') {
    return signAndDispatch().then(({ execution }) => execution)
  }

  const prev = accountWsSendQueues.get(accountIndex) ?? Promise.resolve()
  let releaseQueue: () => void
  const next = new Promise<void>((resolve) => {
    releaseQueue = resolve
  })
  accountWsSendQueues.set(accountIndex, next)

  const cleanup = () => {
    if (accountWsSendQueues.get(accountIndex) === next) {
      accountWsSendQueues.delete(accountIndex)
    }
    releaseQueue()
  }

  return prev
    .then(async () => {
      try {
        return await signAndDispatch()
      } finally {
        cleanup()
      }
    })
    .then(({ execution }) => execution)
}

// In skip-nonce mode a tx can lose a nonce race: concurrent txs on the same
// account get processed out of order and the backend advances the nonce floor
// to the highest accepted nonce, so a lower (earlier-generated) nonce that lands
// later is rejected as invalid. The tx never executed, so we re-sign with a
// fresh, higher timestamp nonce and resend.
export const sendWithNonceRetry = async (
  txType: TxTypes,
  accountIndex: number,
  sign: (nonce: number) => Promise<TxResponse>,
): Promise<Tx> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await enqueueWsSignAndDispatch(accountIndex, async () => {
        const nonce = await getNonce(accountIndex)
        const txResponse = await sign(nonce)
        return { execution: handleAndSendTxResponse(txType, txResponse) }
      })
    } catch (e) {
      const isInvalidNonce = e instanceof ApiError && e.code === INVALID_NONCE_CODE
      if (!transactionConfig.skipNonce || !isInvalidNonce || attempt >= MAX_NONCE_RETRIES) {
        throw e
      }
    }
  }
}

type L2ChangePubKeyTxInfo = {
  AccountIndex: number
  ApiKeyIndex: number
  Nonce: number
  ExpiredAt: number
}

const getChangePubKeyErrorTags = (txInfo: string): Record<string, number> => {
  const { AccountIndex, ApiKeyIndex, Nonce, ExpiredAt } = JSON.parse(txInfo) as L2ChangePubKeyTxInfo
  return { AccountIndex, ApiKeyIndex, Nonce, ExpiredAt }
}

const reportAndThrowSendTxError = (
  message: string,
  code: number | undefined,
  txHash: string,
  txInfo: string,
): never => {
  let extraTags: Record<string, string | number> =
    code !== undefined ? { message, code } : { message }
  if (code === 21504 || code === 21120) {
    extraTags = { ...extraTags, ...getChangePubKeyErrorTags(txInfo) }
  }
  const error = handleTxError(new ApiError(message, code), txHash, extraTags)
  throw error
}

const sendTxViaRest = async (txType: TxTypes, { txHash, txInfo }: TxResponse) => {
  const reqBody = { tx_type: txType, tx_info: txInfo, price_protection: false }
  try {
    return await apis.transactionApi.sendTx(reqBody, {
      body: parseRequestBodyToFormData(reqBody),
    })
  } catch (e) {
    return parseErrorFromCodegen(e).then(({ message, code }) =>
      reportAndThrowSendTxError(message, code, txHash, txInfo),
    )
  }
}

export const sendTx = async (txType: TxTypes, txResponse: TxResponse): Promise<RespSendTx> => {
  const { txHash, txInfo } = txResponse
  const ws = transactionConfig.sendTxTransport === 'ws' ? useWsSubStore.getState().ws : null
  if (!ws) {
    return sendTxViaRest(txType, txResponse)
  }

  try {
    const resp = await sendTxViaWs(ws, txType, txInfo)
    return {
      code: resp.code,
      tx_hash: resp.tx_hash,
      predicted_execution_time_ms: resp.predicted_execution_time_ms ?? 0,
      volume_quota_remaining: resp.volume_quota_remaining ?? 0,
      remaining_send_tx: resp.remaining_send_tx ?? 0,
      remaining_cancel_tx: resp.remaining_cancel_tx ?? 0,
    }
  } catch (e: unknown) {
    if (isWsTxNotSentError(e)) {
      return sendTxViaRest(txType, txResponse)
    }
    if (isWsTxDisconnectedError(e)) {
      let tx: Tx
      try {
        tx = await lookupTxWithRetry(txHash, (signal) =>
          apis.transactionApi.tx({ by: 'hash', value: txHash }, { signal }),
        )
      } catch {
        throw handleTxError(new TxTimeoutError(txHash), txHash)
      }
      const { isSuccess, error } = checkTxStatus(tx, txHash)
      if (!isSuccess) throw error
      return {
        code: 200,
        tx_hash: txHash,
        predicted_execution_time_ms: 0,
        volume_quota_remaining: 0,
        remaining_send_tx: 0,
        remaining_cancel_tx: 0,
      }
    }
    if (e instanceof ApiError) {
      if (e.code !== undefined) transactionConfig.onWsTxRejected?.(e.code)
      return reportAndThrowSendTxError(e.message, e.code, txHash, txInfo)
    }
    throw e
  }
}
