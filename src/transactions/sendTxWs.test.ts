import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TX_LOOKUP_RETRY_DELAY, TX_TIMEOUT } from '../constants/order'
import { TX_STATUSES } from '../constants/shared'
import { apis } from '../lib/apis'
import { errorReporting } from '../lib/errorReporting'
import { transactionConfig } from '../lib/transactionConfig'
import type { LighterWsInterface } from '../lighter-ws/types/LighterWs'
import type {
  SendWsBatchTransactionMessage,
  SendWsMessage,
  SendWsTransactionMessage,
} from '../lighter-ws/types/SendWsMessage'
import type { Tx } from '../store/types'
import { ApiError } from '../types/ApiError'
import type { OrderParams } from '../types/order'
import { TxTypes } from '../types/user'
import { useWsSubStore } from '../ws-sub-store/useWsSubStore'
import { handleWsMessage } from '../ws-sub-store/utils'
import { failInFlightWsTxRequests } from '../ws-sub-store/wsTxClient'
import { createOrderBatch } from './orders'
import { TxTimeoutError, handleAndSendTxResponse, sendTx, sendWithNonceRetry } from './sendTx'

const makeTx = (overrides: Partial<Tx> = {}): Tx => ({
  hash: '0xtx1',
  event_info: '{}',
  status: TX_STATUSES.StatusExecuted,
  ...overrides,
})

const createMockWs = (overrides?: Partial<LighterWsInterface>) => {
  const sent: SendWsMessage[] = []
  const ws: LighterWsInterface = {
    close: vi.fn(),
    isOpen: vi.fn(() => true),
    sendMessage: vi.fn((message: SendWsMessage) => {
      sent.push(message)
    }),
    ...overrides,
  }
  return { ws, sent }
}

const makeCreateOrderParam = (orderBookIndex: number): OrderParams =>
  ({ type: 'create', params: { accountIndex: 1, orderBookIndex } }) as OrderParams

const emitAccountTx = (tx: Tx) => {
  handleWsMessage(
    {
      channel: 'account_tx:1',
      type: 'update/account_tx',
      txs: [tx],
    },
    vi.fn(),
  )
}

describe('WebSocket transaction transport', () => {
  const restSendTx = vi.fn()
  const restSendTxBatch = vi.fn()
  const restTxLookup = vi.fn()
  const restNextNonce = vi.fn()
  const onWsTxRejected = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    restSendTx.mockReset().mockResolvedValue({
      code: 200,
      tx_hash: '0xrest',
      predicted_execution_time_ms: 5,
      volume_quota_remaining: 100,
      remaining_send_tx: 10,
      remaining_cancel_tx: 10,
    })
    restSendTxBatch.mockReset().mockResolvedValue({
      code: 200,
      tx_hash: ['0xleg1', '0xleg2'],
    })
    restTxLookup.mockReset()
    restNextNonce.mockReset()
    onWsTxRejected.mockReset()

    apis.transactionApi = {
      sendTx: restSendTx,
      sendTxBatch: restSendTxBatch,
      tx: restTxLookup,
      nextNonce: restNextNonce,
    } as unknown as typeof apis.transactionApi

    errorReporting.captureException = vi.fn()
    transactionConfig.sendTxTransport = 'ws'
    transactionConfig.onWsTxRejected = onWsTxRejected
    transactionConfig.skipNonce = true
    transactionConfig.getApiKeyIndex = () => 3
    transactionConfig.generateClientOrderIndex = vi.fn(() => Promise.resolve(100))
    transactionConfig.signers = {
      signCreateOrder: vi.fn(
        ({ orderBookIndex, nonce }: { orderBookIndex: number; nonce: number }) =>
          Promise.resolve({
            txHash: `0xleg${orderBookIndex}`,
            txInfo: JSON.stringify({ Nonce: nonce, Market: orderBookIndex }),
          }),
      ),
    } as unknown as typeof transactionConfig.signers
  })

  afterEach(() => {
    failInFlightWsTxRequests()
    useWsSubStore.setState({ ws: null })
    transactionConfig.sendTxTransport = 'rest'
    transactionConfig.onWsTxRejected = undefined
    vi.useRealTimers()
  })

  describe('default REST transport', () => {
    it('uses REST for all three paths when sendTxTransport is rest even if WS is open', async () => {
      transactionConfig.sendTxTransport = 'rest'
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      // 1. handleAndSendTxResponse
      const tx1 = makeTx({ hash: '0x1' })
      const p1 = handleAndSendTxResponse(TxTypes.TxTypeL2CreateOrder, {
        txHash: '0x1',
        txInfo: '{"Nonce":1}',
      })
      emitAccountTx(tx1)
      await expect(p1).resolves.toEqual(tx1)

      // 2. createOrderBatch
      const tx2 = makeTx({ hash: '0xleg2' })
      const p2 = createOrderBatch(1, [makeCreateOrderParam(2)])
      await vi.advanceTimersByTimeAsync(0)
      emitAccountTx(tx2)
      await expect(p2).resolves.toEqual([tx2])

      // 3. standalone sendTx
      await expect(
        sendTx(TxTypes.TxTypeL2ChangePubKey, { txHash: '0x3', txInfo: '{"Nonce":3}' }),
      ).resolves.toMatchObject({ code: 200, tx_hash: '0xrest' })

      expect(sent).toHaveLength(0)
      expect(restSendTx).toHaveBeenCalledTimes(2)
      expect(restSendTxBatch).toHaveBeenCalledTimes(1)
    })
  })

  describe('handleAndSendTxResponse over WS', () => {
    it('sends over WS and settles via update/account_tx without calling REST', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      const tx = makeTx({ hash: '0xws1' })
      const promise = handleAndSendTxResponse(TxTypes.TxTypeL2CreateOrder, {
        txHash: '0xws1',
        txInfo: '{"Nonce":7}',
      })

      expect(restSendTx).not.toHaveBeenCalled()
      expect(sent).toHaveLength(1)
      const msg = sent[0] as SendWsTransactionMessage
      expect(msg.type).toBe('jsonapi/sendtx')
      expect(msg.data.tx_type).toBe(TxTypes.TxTypeL2CreateOrder)
      expect(msg.data.tx_info).toBe(JSON.stringify({ Nonce: 7 }))

      handleWsMessage(
        { type: 'jsonapi/sendtx', id: msg.data.id, code: 200, tx_hash: '0xws1' },
        vi.fn(),
      )
      emitAccountTx(tx)

      await expect(promise).resolves.toEqual(tx)
    })

    it('falls back immediately to REST when WS is null or not open', async () => {
      // Case 1: ws is null
      useWsSubStore.setState({ ws: null })
      const tx1 = makeTx({ hash: '0xfallback1' })
      const p1 = handleAndSendTxResponse(TxTypes.TxTypeL2CreateOrder, {
        txHash: '0xfallback1',
        txInfo: '{"Nonce":1}',
      })
      expect(restSendTx).toHaveBeenCalledTimes(1)
      emitAccountTx(tx1)
      await expect(p1).resolves.toEqual(tx1)

      // Case 2: ws exists in store but readyState is no longer OPEN
      const { ws } = createMockWs({ isOpen: () => false })
      useWsSubStore.setState({ ws })
      const tx2 = makeTx({ hash: '0xfallback2' })
      const p2 = handleAndSendTxResponse(TxTypes.TxTypeL2CreateOrder, {
        txHash: '0xfallback2',
        txInfo: '{"Nonce":2}',
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(restSendTx).toHaveBeenCalledTimes(2)
      emitAccountTx(tx2)
      await expect(p2).resolves.toEqual(tx2)
    })

    it('looks up by hash immediately on mid-flight WS disconnect without resending via REST', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      const executedTx = makeTx({ hash: '0xmidflight' })
      restTxLookup.mockResolvedValueOnce(executedTx)

      const promise = handleAndSendTxResponse(TxTypes.TxTypeL2CreateOrder, {
        txHash: '0xmidflight',
        txInfo: '{"Nonce":9}',
      })

      expect(sent).toHaveLength(1)
      expect(restSendTx).not.toHaveBeenCalled()

      // Simulate socket drop before ack arrives
      useWsSubStore.setState({ ws: null })
      failInFlightWsTxRequests()

      // Resolves without waiting TX_TIMEOUT (15s)
      await expect(promise).resolves.toEqual(executedTx)
      expect(restSendTx).not.toHaveBeenCalled()
      expect(restTxLookup).toHaveBeenCalledTimes(1)
      expect(restTxLookup).toHaveBeenCalledWith(
        { by: 'hash', value: '0xmidflight' },
        expect.objectContaining({ signal: expect.any(AbortSignal) as AbortSignal }),
      )
    })

    it('rejects with TxTimeoutError when mid-flight WS disconnect lookup never finds the tx', async () => {
      const { ws } = createMockWs()
      useWsSubStore.setState({ ws })
      restTxLookup.mockRejectedValue(new Error('not found'))

      const promise = handleAndSendTxResponse(TxTypes.TxTypeL2CreateOrder, {
        txHash: '0xlost',
        txInfo: '{"Nonce":10}',
      })
      const rejection = expect(promise).rejects.toBeInstanceOf(TxTimeoutError)

      failInFlightWsTxRequests()
      // Advance through lookup retries, still well under TX_TIMEOUT
      await vi.advanceTimersByTimeAsync(TX_LOOKUP_RETRY_DELAY * 3)

      await rejection
      expect(restSendTx).not.toHaveBeenCalled()
    })

    it('does not run lookup if update/account_tx already settled before WS disconnects', async () => {
      const { ws } = createMockWs()
      useWsSubStore.setState({ ws })

      const tx = makeTx({ hash: '0xsettled' })
      const promise = handleAndSendTxResponse(TxTypes.TxTypeL2CreateOrder, {
        txHash: '0xsettled',
        txInfo: '{"Nonce":11}',
      })

      emitAccountTx(tx)
      await expect(promise).resolves.toEqual(tx)

      // Socket closes later while ack was still pending
      failInFlightWsTxRequests()
      await vi.advanceTimersByTimeAsync(TX_TIMEOUT)

      expect(restTxLookup).not.toHaveBeenCalled()
      expect(restSendTx).not.toHaveBeenCalled()
    })

    it('rejects with ApiError and triggers onWsTxRejected on WS error response', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      const promise = handleAndSendTxResponse(TxTypes.TxTypeL2CreateOrder, {
        txHash: '0xrevoked',
        txInfo: '{"Nonce":12}',
      })

      const id = (sent[0] as SendWsTransactionMessage).data.id
      handleWsMessage(
        { type: undefined, id, error: { code: 21108, message: 'invalid public key' } },
        vi.fn(),
      )

      await expect(promise).rejects.toSatisfy(
        (err: unknown) => err instanceof ApiError && err.code === 21108,
      )
      expect(onWsTxRejected).toHaveBeenCalledWith(21108)
      expect(restSendTx).not.toHaveBeenCalled()
    })

    it('retries invalid nonce (21104) through sendWithNonceRetry over WS', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      let attempt = 0
      const sign = vi.fn((nonce: number) => {
        attempt += 1
        return Promise.resolve({
          txHash: `0xretry-${attempt}`,
          txInfo: JSON.stringify({ Nonce: nonce }),
        })
      })

      const promise = sendWithNonceRetry(TxTypes.TxTypeL2CreateOrder, 1, sign)
      await vi.advanceTimersByTimeAsync(0)

      // First attempt rejected with 21104 invalid nonce
      const firstId = (sent[0] as SendWsTransactionMessage).data.id
      handleWsMessage(
        { type: undefined, id: firstId, error: { code: 21104, message: 'invalid nonce' } },
        vi.fn(),
      )

      await vi.advanceTimersByTimeAsync(0)
      expect(sent).toHaveLength(2)

      // Second attempt succeeds
      const secondTx = makeTx({ hash: '0xretry-2' })
      const secondId = (sent[1] as SendWsTransactionMessage).data.id
      handleWsMessage(
        { type: 'jsonapi/sendtx', id: secondId, code: 200, tx_hash: '0xretry-2' },
        vi.fn(),
      )
      emitAccountTx(secondTx)

      await expect(promise).resolves.toEqual(secondTx)
      expect(sign).toHaveBeenCalledTimes(2)
      expect(restSendTx).not.toHaveBeenCalled()
    })
  })

  describe('createOrderBatch over WS', () => {
    it('sends jsonapi/sendtxbatch over WS and settles all legs via update/account_tx', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      const leg1 = makeTx({ hash: '0xleg1' })
      const leg2 = makeTx({ hash: '0xleg2' })

      const promise = createOrderBatch(1, [makeCreateOrderParam(1), makeCreateOrderParam(2)])
      await vi.advanceTimersByTimeAsync(0)

      expect(restSendTxBatch).not.toHaveBeenCalled()
      expect(sent).toHaveLength(1)
      const msg = sent[0] as SendWsBatchTransactionMessage
      expect(msg.type).toBe('jsonapi/sendtxbatch')
      expect(msg.data.tx_types).toBe(
        JSON.stringify([TxTypes.TxTypeL2CreateOrder, TxTypes.TxTypeL2CreateOrder]),
      )

      handleWsMessage(
        { type: 'jsonapi/sendtxbatch', id: msg.data.id, code: 200, tx_hash: ['0xleg1', '0xleg2'] },
        vi.fn(),
      )
      emitAccountTx(leg1)
      emitAccountTx(leg2)

      await expect(promise).resolves.toEqual([leg1, leg2])
    })

    it('falls back immediately to REST sendTxBatch when WS is disconnected', async () => {
      useWsSubStore.setState({ ws: null })

      const leg1 = makeTx({ hash: '0xleg1' })
      const promise = createOrderBatch(1, [makeCreateOrderParam(1)])
      await vi.advanceTimersByTimeAsync(0)

      expect(restSendTxBatch).toHaveBeenCalledTimes(1)
      emitAccountTx(leg1)
      await expect(promise).resolves.toEqual([leg1])
    })

    it('looks up missing batch legs in parallel on mid-flight WS disconnect without resending', async () => {
      const { ws } = createMockWs()
      useWsSubStore.setState({ ws })

      const leg1 = makeTx({ hash: '0xleg1' })
      const leg2Failed = makeTx({
        hash: '0xleg2',
        status: TX_STATUSES.StatusFailed,
        event_info: JSON.stringify({ code: 21700, message: 'invalid order index' }),
      })

      restTxLookup.mockImplementation(({ value }: { value: string }) => {
        if (value === '0xleg1') return Promise.resolve(leg1)
        if (value === '0xleg2') return Promise.resolve(leg2Failed)
        return Promise.reject(new Error('not found'))
      })

      const promise = createOrderBatch(1, [
        makeCreateOrderParam(1),
        makeCreateOrderParam(2),
        makeCreateOrderParam(3),
      ])
      await vi.advanceTimersByTimeAsync(0)

      failInFlightWsTxRequests()
      await vi.advanceTimersByTimeAsync(TX_LOOKUP_RETRY_DELAY * 3)

      const results = await promise
      expect(restSendTxBatch).not.toHaveBeenCalled()
      expect(results[0]).toEqual(leg1)
      expect(results[1]).toBeInstanceOf(ApiError)
      expect((results[1] as ApiError).code).toBe(21700)
      expect(results[2]).toBeInstanceOf(TxTimeoutError)
    })

    it('rejects batch and calls onWsTxRejected on WS error response', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      const promise = createOrderBatch(1, [makeCreateOrderParam(1)])
      const rejection = expect(promise).rejects.toSatisfy(
        (err: unknown) => err instanceof ApiError && err.code === 71001,
      )
      await vi.advanceTimersByTimeAsync(0)

      const id = (sent[0] as SendWsBatchTransactionMessage).data.id
      handleWsMessage(
        { type: undefined, id, error: { code: 71001, message: 'api key expired' } },
        vi.fn(),
      )

      await rejection
      expect(onWsTxRejected).toHaveBeenCalledWith(71001)
      expect(restSendTxBatch).not.toHaveBeenCalled()
    })
  })

  describe('standalone sendTx over WS', () => {
    it('sends over WS and returns RespSendTx shape', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      const promise = sendTx(TxTypes.TxTypeL2ChangePubKey, {
        txHash: '0xcpk',
        txInfo: '{"Nonce":1}',
      })

      const id = (sent[0] as SendWsTransactionMessage).data.id
      handleWsMessage(
        {
          type: 'jsonapi/sendtx',
          id,
          code: 200,
          tx_hash: '0xcpk',
          predicted_execution_time_ms: 12,
          volume_quota_remaining: 50,
        },
        vi.fn(),
      )

      await expect(promise).resolves.toEqual({
        code: 200,
        tx_hash: '0xcpk',
        predicted_execution_time_ms: 12,
        volume_quota_remaining: 50,
        remaining_send_tx: 0,
        remaining_cancel_tx: 0,
      })
      expect(restSendTx).not.toHaveBeenCalled()
    })

    it('falls back immediately to REST when WS is disconnected or not open', async () => {
      useWsSubStore.setState({ ws: null })
      await expect(
        sendTx(TxTypes.TxTypeL2ChangePubKey, { txHash: '0x1', txInfo: '{"Nonce":1}' }),
      ).resolves.toMatchObject({ code: 200, tx_hash: '0xrest' })

      const { ws } = createMockWs({ isOpen: () => false })
      useWsSubStore.setState({ ws })
      await expect(
        sendTx(TxTypes.TxTypeL2ChangePubKey, { txHash: '0x2', txInfo: '{"Nonce":2}' }),
      ).resolves.toMatchObject({ code: 200, tx_hash: '0xrest' })

      expect(restSendTx).toHaveBeenCalledTimes(2)
    })

    it('resolves by hash lookup on mid-flight WS disconnect without resending', async () => {
      const { ws } = createMockWs()
      useWsSubStore.setState({ ws })

      restTxLookup.mockResolvedValueOnce(makeTx({ hash: '0xstandalone-ok' }))
      const okPromise = sendTx(TxTypes.TxTypeL2ChangePubKey, {
        txHash: '0xstandalone-ok',
        txInfo: '{"Nonce":1}',
      })
      failInFlightWsTxRequests()
      await expect(okPromise).resolves.toMatchObject({ code: 200, tx_hash: '0xstandalone-ok' })
      expect(restSendTx).not.toHaveBeenCalled()

      // Failed tx found on lookup
      restTxLookup.mockResolvedValueOnce(
        makeTx({
          hash: '0xstandalone-fail',
          status: TX_STATUSES.StatusFailed,
          event_info: JSON.stringify({ code: 21104, message: 'invalid nonce' }),
        }),
      )
      const failPromise = sendTx(TxTypes.TxTypeL2ChangePubKey, {
        txHash: '0xstandalone-fail',
        txInfo: '{"Nonce":2}',
      })
      failInFlightWsTxRequests()
      await expect(failPromise).rejects.toSatisfy(
        (err: unknown) => err instanceof ApiError && err.code === 21104,
      )

      // Never found on lookup
      restTxLookup.mockRejectedValue(new Error('not found'))
      const lostPromise = sendTx(TxTypes.TxTypeL2ChangePubKey, {
        txHash: '0xstandalone-lost',
        txInfo: '{"Nonce":3}',
      })
      const lostRejection = expect(lostPromise).rejects.toBeInstanceOf(TxTimeoutError)
      failInFlightWsTxRequests()
      await vi.advanceTimersByTimeAsync(TX_LOOKUP_RETRY_DELAY * 3)
      await lostRejection
      expect(restSendTx).not.toHaveBeenCalled()
    })

    it('rejects with ApiError and calls onWsTxRejected on WS error response', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      const promise = sendTx(TxTypes.TxTypeL2ChangePubKey, {
        txHash: '0xerr',
        txInfo: '{"Nonce":1}',
      })

      const id = (sent[0] as SendWsTransactionMessage).data.id
      handleWsMessage(
        { type: undefined, id, error: { code: 71006, message: 'ip not allowed' } },
        vi.fn(),
      )

      await expect(promise).rejects.toSatisfy(
        (err: unknown) => err instanceof ApiError && err.code === 71006,
      )
      expect(onWsTxRejected).toHaveBeenCalledWith(71006)
      expect(restSendTx).not.toHaveBeenCalled()
    })
  })

  describe('FIFO sign-to-send ordering over WS', () => {
    it('serializes sign -> ws.sendMessage per account without blocking on L2 execution', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      let resolveFirstSign!: (value: { txHash: string; txInfo: string }) => void
      const firstSign = vi.fn(
        () =>
          new Promise<{ txHash: string; txInfo: string }>((resolve) => {
            resolveFirstSign = resolve
          }),
      )
      const secondSign = vi.fn(() => Promise.resolve({ txHash: '0xsecond', txInfo: '{"Order":2}' }))

      const firstPromise = sendWithNonceRetry(TxTypes.TxTypeL2CreateOrder, 1, firstSign)
      const secondPromise = sendWithNonceRetry(TxTypes.TxTypeL2CancelOrder, 1, secondSign)
      await vi.advanceTimersByTimeAsync(0)

      // Second tx waits while first tx is still signing
      expect(firstSign).toHaveBeenCalledTimes(1)
      expect(secondSign).not.toHaveBeenCalled()
      expect(sent).toHaveLength(0)

      // Finish signing first tx -> first frame is sent, then second signs & sends
      // immediately even though first tx has NOT received ack or update/account_tx yet
      resolveFirstSign({ txHash: '0xfirst', txInfo: '{"Order":1}' })
      await vi.advanceTimersByTimeAsync(0)

      expect(secondSign).toHaveBeenCalledTimes(1)
      expect(sent).toHaveLength(2)
      expect((sent[0] as SendWsTransactionMessage).data.tx_info).toBe(JSON.stringify({ Order: 1 }))
      expect((sent[1] as SendWsTransactionMessage).data.tx_info).toBe(JSON.stringify({ Order: 2 }))

      const tx1 = makeTx({ hash: '0xfirst' })
      const tx2 = makeTx({ hash: '0xsecond' })
      emitAccountTx(tx1)
      emitAccountTx(tx2)
      await expect(firstPromise).resolves.toEqual(tx1)
      await expect(secondPromise).resolves.toEqual(tx2)
    })

    it('does not deadlock subsequent txs when an earlier sign fails', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      const failingSign = vi.fn(() => Promise.reject(new Error('wasm sign error')))
      const okSign = vi.fn(() => Promise.resolve({ txHash: '0xok', txInfo: '{"Order":2}' }))

      const p1 = sendWithNonceRetry(TxTypes.TxTypeL2CreateOrder, 1, failingSign)
      const p2 = sendWithNonceRetry(TxTypes.TxTypeL2CreateOrder, 1, okSign)

      await expect(p1).rejects.toThrow('wasm sign error')
      await vi.advanceTimersByTimeAsync(0)

      expect(sent).toHaveLength(1)
      expect((sent[0] as SendWsTransactionMessage).data.tx_info).toBe(JSON.stringify({ Order: 2 }))

      const tx2 = makeTx({ hash: '0xok' })
      emitAccountTx(tx2)
      await expect(p2).resolves.toEqual(tx2)
    })

    it('serializes single orders and batch orders on the same account without blocking other accounts', async () => {
      const { ws, sent } = createMockWs()
      useWsSubStore.setState({ ws })

      let resolveAcct1Sign!: (value: { txHash: string; txInfo: string }) => void
      const acct1Sign = vi.fn(
        () =>
          new Promise<{ txHash: string; txInfo: string }>((resolve) => {
            resolveAcct1Sign = resolve
          }),
      )
      const acct2Sign = vi.fn(() => Promise.resolve({ txHash: '0xacct2', txInfo: '{"Acct":2}' }))

      const pAcct1Single = sendWithNonceRetry(TxTypes.TxTypeL2CreateOrder, 1, acct1Sign)
      const pAcct1Batch = createOrderBatch(1, [makeCreateOrderParam(1)])
      const pAcct2Single = sendWithNonceRetry(TxTypes.TxTypeL2CreateOrder, 2, acct2Sign)
      await vi.advanceTimersByTimeAsync(0)

      // Account 2 is not blocked by account 1; account 1's batch waits for account 1's single
      expect(sent).toHaveLength(1)
      expect((sent[0] as SendWsTransactionMessage).data.tx_info).toBe(JSON.stringify({ Acct: 2 }))

      resolveAcct1Sign({ txHash: '0xacct1', txInfo: '{"Acct":1}' })
      await vi.advanceTimersByTimeAsync(0)

      expect(sent).toHaveLength(3)
      expect((sent[1] as SendWsTransactionMessage).type).toBe('jsonapi/sendtx')
      expect((sent[2] as SendWsBatchTransactionMessage).type).toBe('jsonapi/sendtxbatch')

      const txAcct1 = makeTx({ hash: '0xacct1' })
      const txAcct1Leg = makeTx({ hash: '0xleg1' })
      const txAcct2 = makeTx({ hash: '0xacct2' })
      emitAccountTx(txAcct1)
      emitAccountTx(txAcct1Leg)
      emitAccountTx(txAcct2)

      await expect(pAcct1Single).resolves.toEqual(txAcct1)
      await expect(pAcct1Batch).resolves.toEqual([txAcct1Leg])
      await expect(pAcct2Single).resolves.toEqual(txAcct2)
    })
  })
})
