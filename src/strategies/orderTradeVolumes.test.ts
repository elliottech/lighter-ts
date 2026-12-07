import { type AggregatedTrade, AggregatedTradeRoleEnum } from 'zklighter-perps'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Order } from '..'
import type { MarketMeta } from './engine/types'
import { fetchOrderTradeVolumes, sumAggregatedOrderTradeVolumes } from './orderTradeVolumes'

const aggregatedTradesMock = vi.hoisted(() => vi.fn())

vi.mock('../lib/apis', () => ({
  apis: {
    orderApi: {
      aggregatedTrades: aggregatedTradesMock,
    },
  },
}))

const aggTrade = (
  overrides: Partial<AggregatedTrade> & {
    size: string
    role: AggregatedTrade['role']
  },
): AggregatedTrade =>
  ({
    market_id: 1,
    order_id: '100',
    last_timestamp: 1_700_000_000_000,
    ...overrides,
  }) as AggregatedTrade

const makeOrder = (overrides: Partial<Order> = {}): Order =>
  ({
    market_index: 1,
    order_id: '100',
    filled_base_amount: 1,
    updated_at: 1_700_000_000_000,
    is_ask: false,
    ...overrides,
  }) as Order

const market = { size_decimals: 4 } as MarketMeta

describe('sumAggregatedOrderTradeVolumes', () => {
  it('splits maker and taker volumes by role', () => {
    expect(
      sumAggregatedOrderTradeVolumes(
        [
          aggTrade({ size: '1.25', role: AggregatedTradeRoleEnum.Maker }),
          aggTrade({ size: '2.5', role: AggregatedTradeRoleEnum.Taker }),
        ],
        market,
      ),
    ).toEqual({
      makerBaseAmount: 1.25,
      takerBaseAmount: 2.5,
    })
  })

  it('rounds accumulated sizes to the market size decimals', () => {
    expect(
      sumAggregatedOrderTradeVolumes(
        [
          aggTrade({ size: '0.1', role: AggregatedTradeRoleEnum.Maker }),
          aggTrade({ size: '0.2', role: AggregatedTradeRoleEnum.Maker }),
        ],
        market,
      ),
    ).toEqual({
      makerBaseAmount: 0.3,
      takerBaseAmount: 0,
    })
  })

  it('returns zero volumes for no trades', () => {
    expect(sumAggregatedOrderTradeVolumes([], market)).toEqual({
      makerBaseAmount: 0,
      takerBaseAmount: 0,
    })
  })
})

describe('fetchOrderTradeVolumes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    aggregatedTradesMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('batches concurrent orders across markets into one aggregatedTrades call using string ids', async () => {
    const bigId1 = '9007199254740993'
    const bigId2 = '9007199254740994'

    aggregatedTradesMock.mockResolvedValueOnce({
      trades: [
        aggTrade({
          market_id: 116,
          order_id: bigId1,
          size: '0.4',
          role: AggregatedTradeRoleEnum.Taker,
        }),
        aggTrade({
          market_id: 116,
          order_id: bigId1,
          size: '0.6',
          role: AggregatedTradeRoleEnum.Maker,
        }),
        aggTrade({
          market_id: 1,
          order_id: bigId2,
          size: '2',
          role: AggregatedTradeRoleEnum.Maker,
        }),
      ],
    })

    const p1 = fetchOrderTradeVolumes({
      accountIndex: 242,
      order: makeOrder({ market_index: 116, order_id: bigId1, filled_base_amount: 1 }),
      market,
    })
    const p2 = fetchOrderTradeVolumes({
      accountIndex: 242,
      order: makeOrder({ market_index: 1, order_id: bigId2, filled_base_amount: 2 }),
      market,
    })

    await vi.advanceTimersByTimeAsync(2000)

    await expect(p1).resolves.toEqual({ makerBaseAmount: 0.6, takerBaseAmount: 0.4 })
    await expect(p2).resolves.toEqual({ makerBaseAmount: 2, takerBaseAmount: 0 })
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(1)
    expect(aggregatedTradesMock.mock.calls[0]?.[0]).toEqual({
      account_index: 242,
      limit: 100,
      cursor: undefined,
    })
    expect(
      (aggregatedTradesMock.mock.calls[0]?.[1] as { signal?: unknown } | undefined)?.signal,
    ).toBeInstanceOf(AbortSignal)
  })

  it('retries lagging orders in the next batched round instead of per-order calls', async () => {
    aggregatedTradesMock
      .mockResolvedValueOnce({
        trades: [
          aggTrade({
            market_id: 1,
            order_id: 'o1',
            size: '0.5',
            role: AggregatedTradeRoleEnum.Maker,
          }),
        ],
      })
      .mockResolvedValueOnce({
        trades: [
          aggTrade({
            market_id: 1,
            order_id: 'o1',
            size: '1',
            role: AggregatedTradeRoleEnum.Maker,
          }),
          aggTrade({
            market_id: 1,
            order_id: 'o2',
            size: '3',
            role: AggregatedTradeRoleEnum.Taker,
          }),
        ],
      })

    const p1 = fetchOrderTradeVolumes({
      accountIndex: 10,
      order: makeOrder({ order_id: 'o1', filled_base_amount: 1 }),
      market,
    })

    await vi.advanceTimersByTimeAsync(2000)
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(1)

    const p2 = fetchOrderTradeVolumes({
      accountIndex: 10,
      order: makeOrder({ order_id: 'o2', filled_base_amount: 3 }),
      market,
    })

    await vi.advanceTimersByTimeAsync(2000)

    await expect(p1).resolves.toEqual({ makerBaseAmount: 1, takerBaseAmount: 0 })
    await expect(p2).resolves.toEqual({ makerBaseAmount: 0, takerBaseAmount: 3 })
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(2)
  })

  it('keeps retrying indexer lag past 6s and settles once full volume appears within 20s', async () => {
    aggregatedTradesMock
      .mockResolvedValueOnce({ trades: [] })
      .mockResolvedValueOnce({ trades: [] })
      .mockResolvedValueOnce({ trades: [] })
      .mockResolvedValueOnce({
        trades: [
          aggTrade({
            market_id: 1,
            order_id: 'lagging',
            size: '0.0097',
            role: AggregatedTradeRoleEnum.Maker,
          }),
        ],
      })

    const p = fetchOrderTradeVolumes({
      accountIndex: 15,
      order: makeOrder({ order_id: 'lagging', filled_base_amount: 0.0097 }),
      market,
    })

    await vi.advanceTimersByTimeAsync(8000)

    await expect(p).resolves.toEqual({ makerBaseAmount: 0.0097, takerBaseAmount: 0 })
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(4)
  })

  it('settles with partial volume after the 20s indexer settle timeout', async () => {
    aggregatedTradesMock.mockResolvedValue({
      trades: [
        aggTrade({
          market_id: 1,
          order_id: 'slow',
          size: '0.25',
          role: AggregatedTradeRoleEnum.Maker,
        }),
      ],
    })

    const p = fetchOrderTradeVolumes({
      accountIndex: 11,
      order: makeOrder({ order_id: 'slow', filled_base_amount: 1 }),
      market,
    })

    await vi.advanceTimersByTimeAsync(20_000)

    await expect(p).resolves.toEqual({ makerBaseAmount: 0.25, takerBaseAmount: 0 })
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(10)
  })

  it('paginates with cursor when an unsatisfied order is older than the first page', async () => {
    aggregatedTradesMock
      .mockResolvedValueOnce({
        next_cursor: 'page-2',
        trades: [
          aggTrade({
            market_id: 1,
            order_id: 'newer',
            size: '1',
            role: AggregatedTradeRoleEnum.Taker,
            last_timestamp: 1_700_000_010_000,
          }),
        ],
      })
      .mockResolvedValueOnce({
        trades: [
          aggTrade({
            market_id: 1,
            order_id: 'older',
            size: '2',
            role: AggregatedTradeRoleEnum.Maker,
            last_timestamp: 1_700_000_005_000,
          }),
        ],
      })

    const p = fetchOrderTradeVolumes({
      accountIndex: 12,
      order: makeOrder({
        order_id: 'older',
        filled_base_amount: 2,
        updated_at: 1_700_000_005_000,
      }),
      market,
    })

    await vi.advanceTimersByTimeAsync(2000)

    await expect(p).resolves.toEqual({ makerBaseAmount: 2, takerBaseAmount: 0 })
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(2)
    expect(aggregatedTradesMock.mock.calls[1]?.[0]).toEqual({
      account_index: 12,
      limit: 100,
      cursor: 'page-2',
    })
    expect(
      (aggregatedTradesMock.mock.calls[1]?.[1] as { signal?: unknown } | undefined)?.signal,
    ).toBeInstanceOf(AbortSignal)
  })

  it('retries request errors in the next round and rejects after 3 failures without wedging the queue', async () => {
    const boom = new Error('temporary 503')
    aggregatedTradesMock
      .mockRejectedValueOnce(boom)
      .mockRejectedValueOnce(boom)
      .mockRejectedValueOnce(boom)
      .mockResolvedValueOnce({
        trades: [
          aggTrade({
            market_id: 1,
            order_id: 'recovered',
            size: '1',
            role: AggregatedTradeRoleEnum.Maker,
          }),
        ],
      })

    const failing = fetchOrderTradeVolumes({
      accountIndex: 13,
      order: makeOrder({ order_id: 'failing', filled_base_amount: 1 }),
      market,
    })
    const failingExpect = expect(failing).rejects.toThrow('temporary 503')

    await vi.advanceTimersByTimeAsync(6000)
    await failingExpect
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(3)

    const recovered = fetchOrderTradeVolumes({
      accountIndex: 13,
      order: makeOrder({ order_id: 'recovered', filled_base_amount: 1 }),
      market,
    })

    await vi.advanceTimersByTimeAsync(2000)
    await expect(recovered).resolves.toEqual({ makerBaseAmount: 1, takerBaseAmount: 0 })
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(4)
  })

  it('aborts a hung request after 15s and recovers on the next round', async () => {
    let capturedSignal: AbortSignal | undefined
    aggregatedTradesMock
      .mockImplementationOnce(
        (_params: unknown, init?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            capturedSignal = init?.signal
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'))
            })
          }),
      )
      .mockResolvedValueOnce({
        trades: [
          aggTrade({
            market_id: 1,
            order_id: 'after-abort',
            size: '1',
            role: AggregatedTradeRoleEnum.Taker,
          }),
        ],
      })

    const p = fetchOrderTradeVolumes({
      accountIndex: 14,
      order: makeOrder({ order_id: 'after-abort', filled_base_amount: 1 }),
      market,
    })

    await vi.advanceTimersByTimeAsync(2000)
    expect(capturedSignal?.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(15_000)
    expect(capturedSignal?.aborted).toBe(true)

    await vi.advanceTimersByTimeAsync(2000)
    await expect(p).resolves.toEqual({ makerBaseAmount: 0, takerBaseAmount: 1 })
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(2)
  })

  it('paginates past page 1 for a canceled order whose earlier fill precedes updated_at', async () => {
    aggregatedTradesMock
      .mockResolvedValueOnce({
        next_cursor: 'page-2',
        trades: [
          aggTrade({
            market_id: 1,
            order_id: 'other-recent',
            size: '1',
            role: AggregatedTradeRoleEnum.Taker,
            last_timestamp: 1_700_000_180_000, // 12:03
          }),
        ],
      })
      .mockResolvedValueOnce({
        trades: [
          aggTrade({
            market_id: 1,
            order_id: 'canceled-partial',
            size: '0.25',
            role: AggregatedTradeRoleEnum.Maker,
            last_timestamp: 1_700_000_000_000, // 12:00
          }),
        ],
      })

    const p = fetchOrderTradeVolumes({
      accountIndex: 16,
      order: makeOrder({
        order_id: 'canceled-partial',
        filled_base_amount: 0.25,
        created_at: 1_700_000_000_000, // 12:00
        updated_at: 1_700_000_300_000, // 12:05 (canceled later without a new fill)
      }),
      market,
    })

    await vi.advanceTimersByTimeAsync(2000)

    await expect(p).resolves.toEqual({ makerBaseAmount: 0.25, takerBaseAmount: 0 })
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(2)
  })

  it('queues two deep orders past the 3-page cap without re-scanning pages or dropping volume', async () => {
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z'))
    const truncatedPage = (cursor: string, ts: number) => ({
      next_cursor: cursor,
      trades: [
        aggTrade({
          market_id: 1,
          order_id: `unrelated-${cursor}`,
          size: '1',
          role: AggregatedTradeRoleEnum.Taker,
          last_timestamp: ts,
        }),
      ],
    })

    aggregatedTradesMock
      .mockResolvedValueOnce(truncatedPage('c2', 1_700_000_240_000))
      .mockResolvedValueOnce(truncatedPage('c3', 1_700_000_210_000))
      .mockResolvedValueOnce(truncatedPage('c4', 1_700_000_180_000))
      .mockResolvedValueOnce({
        trades: [
          aggTrade({
            market_id: 1,
            order_id: '501',
            size: '0.005',
            role: AggregatedTradeRoleEnum.Maker,
            last_timestamp: 1_700_000_000_000,
          }),
        ],
      })
      .mockResolvedValueOnce({
        trades: [
          aggTrade({
            market_id: 1,
            order_id: '502',
            size: '0.005',
            role: AggregatedTradeRoleEnum.Maker,
            last_timestamp: 1_700_000_000_000,
          }),
        ],
      })

    const p1 = fetchOrderTradeVolumes({
      accountIndex: 17,
      order: makeOrder({
        order_id: '501',
        filled_base_amount: 0.005,
        created_at: 1_700_000_000_000,
        updated_at: 1_700_000_300_000,
      }),
      market,
    })
    const p2 = fetchOrderTradeVolumes({
      accountIndex: 17,
      order: makeOrder({
        order_id: '502',
        filled_base_amount: 0.005,
        created_at: 1_700_000_000_000,
        updated_at: 1_700_000_300_000,
      }),
      market,
    })

    // First batch flush: 3 truncated pages + immediate fallback for 501
    await vi.advanceTimersByTimeAsync(2000)
    await expect(p1).resolves.toEqual({ makerBaseAmount: 0.005, takerBaseAmount: 0 })
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(4)

    // 19s later: no repeated 3-page batch scans and 502 has not fired yet
    await vi.advanceTimersByTimeAsync(19_000)
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(4)

    // At +20s: 502 fires its single-order fallback and resolves
    await vi.advanceTimersByTimeAsync(1000)
    await expect(p2).resolves.toEqual({ makerBaseAmount: 0.005, takerBaseAmount: 0 })
    expect(aggregatedTradesMock).toHaveBeenCalledTimes(5)

    const fallbackCalls = aggregatedTradesMock.mock.calls.filter(
      (call) => (call[0] as { order_index_str?: string })?.order_index_str !== undefined,
    )
    expect(fallbackCalls).toHaveLength(2)
    expect(fallbackCalls[0]?.[0]).toEqual({
      account_index: 17,
      market_id: 1,
      order_index_str: '501',
      limit: 100,
    })
    expect(fallbackCalls[1]?.[0]).toEqual({
      account_index: 17,
      market_id: 1,
      order_index_str: '502',
      limit: 100,
    })
  })

  it('drains 6 simultaneous deep orders FIFO at 1 fetch every 20s (0s through 100s)', async () => {
    vi.setSystemTime(new Date('2026-12-03T12:05:00Z'))
    const truncatedPage = (cursor: string, ts: number) => ({
      next_cursor: cursor,
      trades: [
        aggTrade({
          market_id: 1,
          order_id: `unrelated-${cursor}`,
          size: '1',
          role: AggregatedTradeRoleEnum.Taker,
          last_timestamp: ts,
        }),
      ],
    })

    const fallbackTimestamps: Array<{ orderId: string; at: number }> = []
    let pageCalls = 0
    aggregatedTradesMock.mockImplementation((params: { order_index_str?: string }) => {
      if (params.order_index_str) {
        fallbackTimestamps.push({ orderId: params.order_index_str, at: Date.now() })
        return Promise.resolve({
          trades: [
            aggTrade({
              market_id: 1,
              order_id: params.order_index_str,
              size: '0.1',
              role: AggregatedTradeRoleEnum.Maker,
              last_timestamp: 1_700_000_000_000,
            }),
          ],
        })
      }
      pageCalls++
      return Promise.resolve(
        truncatedPage(`c${pageCalls + 1}`, 1_700_000_240_000 - pageCalls * 1000),
      )
    })

    const ids = ['601', '602', '603', '604', '605', '606']
    const promises = ids.map((id) =>
      fetchOrderTradeVolumes({
        accountIndex: 18,
        order: makeOrder({
          order_id: id,
          filled_base_amount: 0.1,
          created_at: 1_700_000_000_000,
          updated_at: 1_700_000_300_000,
        }),
        market,
      }),
    )

    // Batch flushes at +2s -> 601 fetches immediately at T0
    await vi.advanceTimersByTimeAsync(2000)
    const t0 = Date.now()
    await expect(promises[0]).resolves.toEqual({ makerBaseAmount: 0.1, takerBaseAmount: 0 })
    expect(fallbackTimestamps).toEqual([{ orderId: '601', at: t0 }])

    // Remaining 5 drain every 20s: +20s, +40s, +60s, +80s, +100s
    for (let i = 1; i < ids.length; i++) {
      await vi.advanceTimersByTimeAsync(20_000)
      await expect(promises[i]).resolves.toEqual({ makerBaseAmount: 0.1, takerBaseAmount: 0 })
    }

    expect(pageCalls).toBe(3)
    expect(fallbackTimestamps.map((f) => [f.orderId, f.at - t0])).toEqual([
      ['601', 0],
      ['602', 20_000],
      ['603', 40_000],
      ['604', 60_000],
      ['605', 80_000],
      ['606', 100_000],
    ])
  })

  it('re-queues a partial targeted fallback response until filled_base_amount is indexed', async () => {
    vi.setSystemTime(new Date('2026-12-03T12:10:00Z'))
    const truncatedPage = (cursor: string, ts: number) => ({
      next_cursor: cursor,
      trades: [
        aggTrade({
          market_id: 1,
          order_id: `unrelated-${cursor}`,
          size: '1',
          role: AggregatedTradeRoleEnum.Taker,
          last_timestamp: ts,
        }),
      ],
    })

    let fallbackAttempts = 0
    aggregatedTradesMock
      .mockResolvedValueOnce(truncatedPage('c2', 1_700_000_240_000))
      .mockResolvedValueOnce(truncatedPage('c3', 1_700_000_210_000))
      .mockResolvedValueOnce(truncatedPage('c4', 1_700_000_180_000))
      .mockImplementation(() => {
        fallbackAttempts++
        if (fallbackAttempts === 1) {
          return Promise.resolve({
            trades: [
              aggTrade({
                market_id: 1,
                order_id: '700',
                size: '0.4',
                role: AggregatedTradeRoleEnum.Maker,
                last_timestamp: 1_700_000_000_000,
              }),
            ],
          })
        }
        return Promise.resolve({
          trades: [
            aggTrade({
              market_id: 1,
              order_id: '700',
              size: '0.4',
              role: AggregatedTradeRoleEnum.Maker,
              last_timestamp: 1_700_000_000_000,
            }),
            aggTrade({
              market_id: 1,
              order_id: '700',
              size: '0.6',
              role: AggregatedTradeRoleEnum.Taker,
              last_timestamp: 1_700_000_300_000,
            }),
          ],
        })
      })

    let settled = false
    const p = fetchOrderTradeVolumes({
      accountIndex: 19,
      order: makeOrder({
        order_id: '700',
        filled_base_amount: 1,
        created_at: 1_700_000_000_000,
        updated_at: 1_700_000_300_000,
      }),
      market,
    }).then((v) => {
      settled = true
      return v
    })

    // First batch flush + first targeted fallback returns partial 0.4 -> must NOT settle yet
    await vi.advanceTimersByTimeAsync(2000)
    expect(fallbackAttempts).toBe(1)
    expect(settled).toBe(false)

    // Still throttled at +19s
    await vi.advanceTimersByTimeAsync(19_000)
    expect(fallbackAttempts).toBe(1)
    expect(settled).toBe(false)

    // At +20s after first fallback: second targeted lookup returns 0.4 maker + 0.6 taker -> settles
    await vi.advanceTimersByTimeAsync(1000)
    expect(fallbackAttempts).toBe(2)
    await expect(p).resolves.toEqual({ makerBaseAmount: 0.4, takerBaseAmount: 0.6 })
  })
})
