import { TX_TIMEOUT } from '../constants/order'
import type { LighterWsInterface } from '../lighter-ws/types/LighterWs'
import type {
  WsErrorMessage,
  WsSendBatchTxMessage,
  WsSendTxMessage,
} from '../lighter-ws/types/WsMessage'
import { ApiError } from '../types/ApiError'

// The frame never left the client (e.g. socket already closing), so falling back
// to REST cannot duplicate the transaction.
export class WsTxNotSentError extends Error {
  constructor(message = 'WebSocket transaction was not sent') {
    super(message)
    Object.setPrototypeOf(this, WsTxNotSentError.prototype)
  }
}

export const isWsTxNotSentError = (error: unknown): error is WsTxNotSentError =>
  error instanceof WsTxNotSentError

// The frame was written to the socket before it closed, so the server may have
// received it. Callers must check status by hash and never resend.
export class WsTxDisconnectedError extends Error {
  constructor(message = 'WebSocket disconnected before transaction response') {
    super(message)
    Object.setPrototypeOf(this, WsTxDisconnectedError.prototype)
  }
}

export const isWsTxDisconnectedError = (error: unknown): error is WsTxDisconnectedError =>
  error instanceof WsTxDisconnectedError

type PendingRequest<T> = {
  resolve: (response: T) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const pendingTxRequests = new Map<string, PendingRequest<WsSendTxMessage>>()
const pendingBatchTxRequests = new Map<string, PendingRequest<WsSendBatchTxMessage>>()
let nextRequestId = 0

const createRequestId = () => `ws-tx-${++nextRequestId}`

const registerPending = <T>(
  map: Map<string, PendingRequest<T>>,
  id: string,
  resolve: (response: T) => void,
  reject: (error: Error) => void,
) => {
  const timer = setTimeout(() => {
    if (!map.delete(id)) return
    reject(new WsTxDisconnectedError('WebSocket transaction ack timed out'))
  }, TX_TIMEOUT)
  map.set(id, { resolve, reject, timer })
}

const takePending = <T>(
  map: Map<string, PendingRequest<T>>,
  id: string,
): PendingRequest<T> | undefined => {
  const pending = map.get(id)
  if (!pending) return undefined
  map.delete(id)
  clearTimeout(pending.timer)
  return pending
}

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const sendTxViaWs = (
  ws: LighterWsInterface,
  txType: number,
  txInfo: string,
): Promise<WsSendTxMessage> => {
  let parsedTxInfo: unknown
  try {
    parsedTxInfo = JSON.parse(txInfo)
  } catch {
    return Promise.reject(new WsTxNotSentError('Invalid tx_info JSON'))
  }
  if (!isJsonObject(parsedTxInfo)) {
    return Promise.reject(new WsTxNotSentError('tx_info must be a JSON object'))
  }

  if (ws.isOpen?.() === false) {
    return Promise.reject(new WsTxNotSentError('WebSocket is not open'))
  }

  const id = createRequestId()
  return new Promise<WsSendTxMessage>((resolve, reject) => {
    registerPending(pendingTxRequests, id, resolve, reject)
    try {
      ws.sendMessage({
        type: 'jsonapi/sendtx',
        data: {
          id,
          tx_type: txType,
          tx_info: txInfo,
        },
      })
    } catch {
      takePending(pendingTxRequests, id)
      reject(new WsTxNotSentError())
    }
  })
}

export const sendTxBatchViaWs = (
  ws: LighterWsInterface,
  txTypes: string,
  txInfos: string,
): Promise<WsSendBatchTxMessage> => {
  if (ws.isOpen?.() === false) {
    return Promise.reject(new WsTxNotSentError('WebSocket is not open'))
  }

  const id = createRequestId()
  return new Promise<WsSendBatchTxMessage>((resolve, reject) => {
    registerPending(pendingBatchTxRequests, id, resolve, reject)
    try {
      ws.sendMessage({
        type: 'jsonapi/sendtxbatch',
        data: {
          id,
          tx_types: txTypes,
          tx_infos: txInfos,
        },
      })
    } catch {
      takePending(pendingBatchTxRequests, id)
      reject(new WsTxNotSentError())
    }
  })
}

export const handleWsTxResponse = (message: WsSendTxMessage | WsSendBatchTxMessage): void => {
  if (!message.id) return
  if (message.type === 'jsonapi/sendtx') {
    takePending(pendingTxRequests, message.id)?.resolve(message)
    return
  }
  takePending(pendingBatchTxRequests, message.id)?.resolve(message)
}

export const handleWsTxError = (message: WsErrorMessage): boolean => {
  if (!message.id) return false
  const pendingTx = takePending(pendingTxRequests, message.id)
  if (pendingTx) {
    pendingTx.reject(new ApiError(message.error.message, message.error.code))
    return true
  }
  const pendingBatch = takePending(pendingBatchTxRequests, message.id)
  if (pendingBatch) {
    pendingBatch.reject(new ApiError(message.error.message, message.error.code))
    return true
  }
  return false
}

export const failInFlightWsTxRequests = (): void => {
  const inFlightTx = Array.from(pendingTxRequests.values())
  const inFlightBatch = Array.from(pendingBatchTxRequests.values())
  pendingTxRequests.clear()
  pendingBatchTxRequests.clear()
  for (const pending of inFlightTx) {
    clearTimeout(pending.timer)
    pending.reject(new WsTxDisconnectedError())
  }
  for (const pending of inFlightBatch) {
    clearTimeout(pending.timer)
    pending.reject(new WsTxDisconnectedError())
  }
}
