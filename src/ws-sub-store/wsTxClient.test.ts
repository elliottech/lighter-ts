import { afterEach, describe, expect, it, vi } from 'vitest'

import { TX_TIMEOUT } from '../constants/order'
import type { LighterWsInterface } from '../lighter-ws/types/LighterWs'
import type {
  SendWsBatchTransactionMessage,
  SendWsMessage,
  SendWsTransactionMessage,
} from '../lighter-ws/types/SendWsMessage'
import { ApiError } from '../types/ApiError'
import {
  WsTxDisconnectedError,
  WsTxNotSentError,
  failInFlightWsTxRequests,
  handleWsTxError,
  handleWsTxResponse,
  sendTxBatchViaWs,
  sendTxViaWs,
} from './wsTxClient'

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

describe('wsTxClient', () => {
  afterEach(() => {
    failInFlightWsTxRequests()
  })

  it('sends jsonapi/sendtx with verbatim tx_info and correlates concurrent responses by id', async () => {
    const { ws, sent } = createMockWs()
    const firstTxInfo = '{"Nonce":1,"OrderIndex":576742227508925044,"Sig":"a"}'
    const secondTxInfo = '{"Nonce":2,"Sig":"b"}'

    const firstPromise = sendTxViaWs(ws, 14, firstTxInfo)
    const secondPromise = sendTxViaWs(ws, 15, secondTxInfo)

    expect(sent).toHaveLength(2)
    const firstMsg = sent[0] as SendWsTransactionMessage
    const secondMsg = sent[1] as SendWsTransactionMessage
    expect(firstMsg.type).toBe('jsonapi/sendtx')
    expect(firstMsg.data.tx_type).toBe(14)
    expect(firstMsg.data.tx_info).toBe(firstTxInfo)
    expect(secondMsg.data.tx_type).toBe(15)
    expect(secondMsg.data.tx_info).toBe(secondTxInfo)
    expect(firstMsg.data.id).not.toBe(secondMsg.data.id)

    // Respond out of order
    handleWsTxResponse({
      type: 'jsonapi/sendtx',
      id: secondMsg.data.id,
      code: 200,
      tx_hash: '0xsecond',
    })
    handleWsTxResponse({
      type: 'jsonapi/sendtx',
      id: firstMsg.data.id,
      code: 200,
      tx_hash: '0xfirst',
    })

    await expect(firstPromise).resolves.toMatchObject({ code: 200, tx_hash: '0xfirst' })
    await expect(secondPromise).resolves.toMatchObject({ code: 200, tx_hash: '0xsecond' })
  })

  it('sends jsonapi/sendtxbatch and correlates response by id', async () => {
    const { ws, sent } = createMockWs()

    const promise = sendTxBatchViaWs(ws, '[14,15]', '[{"Nonce":1},{"Nonce":2}]')

    expect(sent).toHaveLength(1)
    const msg = sent[0] as SendWsBatchTransactionMessage
    expect(msg.type).toBe('jsonapi/sendtxbatch')
    expect(msg.data.tx_types).toBe('[14,15]')
    expect(msg.data.tx_infos).toBe('[{"Nonce":1},{"Nonce":2}]')

    handleWsTxResponse({
      type: 'jsonapi/sendtxbatch',
      id: msg.data.id,
      code: 200,
      tx_hash: ['0x1', '0x2'],
    })

    await expect(promise).resolves.toMatchObject({ code: 200, tx_hash: ['0x1', '0x2'] })
  })

  it('rejects matching single and batch requests with ApiError on WS error', async () => {
    const { ws, sent } = createMockWs()

    const singlePromise = sendTxViaWs(ws, 14, '{"Nonce":1}')
    const batchPromise = sendTxBatchViaWs(ws, '[14]', '[{"Nonce":2}]')

    const singleId = (sent[0] as SendWsTransactionMessage).data.id
    const batchId = (sent[1] as SendWsBatchTransactionMessage).data.id

    expect(
      handleWsTxError({
        type: undefined,
        id: singleId,
        error: { code: 21104, message: 'invalid nonce' },
      }),
    ).toBe(true)
    expect(
      handleWsTxError({
        type: undefined,
        id: batchId,
        error: { code: 21108, message: 'invalid public key' },
      }),
    ).toBe(true)
    expect(
      handleWsTxError({ type: undefined, error: { code: 30000, message: 'uncorrelated' } }),
    ).toBe(false)
    expect(
      handleWsTxError({
        type: undefined,
        id: 'unknown-id',
        error: { code: 30000, message: 'unknown' },
      }),
    ).toBe(false)

    await expect(singlePromise).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiError && err.code === 21104 && err.message === 'invalid nonce',
    )
    await expect(batchPromise).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiError && err.code === 21108 && err.message === 'invalid public key',
    )
  })

  it('rejects all in-flight requests with WsTxDisconnectedError on disconnect', async () => {
    const { ws } = createMockWs()

    const singlePromise = sendTxViaWs(ws, 14, '{"Nonce":1}')
    const batchPromise = sendTxBatchViaWs(ws, '[14]', '[{"Nonce":2}]')

    failInFlightWsTxRequests()

    await expect(singlePromise).rejects.toBeInstanceOf(WsTxDisconnectedError)
    await expect(batchPromise).rejects.toBeInstanceOf(WsTxDisconnectedError)
  })

  it('rejects with WsTxNotSentError when socket is not open, send throws, or tx_info is invalid', async () => {
    const closed = createMockWs({ isOpen: () => false })
    await expect(sendTxViaWs(closed.ws, 14, '{"Nonce":1}')).rejects.toBeInstanceOf(WsTxNotSentError)
    await expect(sendTxBatchViaWs(closed.ws, '[14]', '[{"Nonce":1}]')).rejects.toBeInstanceOf(
      WsTxNotSentError,
    )
    expect(closed.sent).toHaveLength(0)

    const throwing = createMockWs({
      sendMessage: vi.fn(() => {
        throw new Error('socket closed')
      }),
    })
    await expect(sendTxViaWs(throwing.ws, 14, '{"Nonce":1}')).rejects.toBeInstanceOf(
      WsTxNotSentError,
    )
    await expect(sendTxBatchViaWs(throwing.ws, '[14]', '[{"Nonce":1}]')).rejects.toBeInstanceOf(
      WsTxNotSentError,
    )

    const open = createMockWs()
    await expect(sendTxViaWs(open.ws, 14, 'not-json')).rejects.toBeInstanceOf(WsTxNotSentError)
    await expect(sendTxViaWs(open.ws, 14, '[1,2]')).rejects.toBeInstanceOf(WsTxNotSentError)
  })

  it('rejects with WsTxDisconnectedError and cleans up if no ack arrives within TX_TIMEOUT', async () => {
    vi.useFakeTimers()
    try {
      const { ws } = createMockWs()
      const singlePromise = sendTxViaWs(ws, 14, '{"Nonce":1}')
      const batchPromise = sendTxBatchViaWs(ws, '[14]', '[{"Nonce":2}]')

      const singleCheck = expect(singlePromise).rejects.toBeInstanceOf(WsTxDisconnectedError)
      const batchCheck = expect(batchPromise).rejects.toBeInstanceOf(WsTxDisconnectedError)

      await vi.advanceTimersByTimeAsync(TX_TIMEOUT)
      await singleCheck
      await batchCheck
    } finally {
      vi.useRealTimers()
    }
  })
})
