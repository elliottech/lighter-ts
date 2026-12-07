// V2 maker/taker volume tracking: recomputes finished orders' maker/taker
// split from the venue's REST aggregatedTrades endpoint instead of trusting
// ws fill deltas. Batches lookups per account so concurrent strategies share
// one request per round.

import { type AggregatedTrade, AggregatedTradeRoleEnum } from 'zklighter-perps'

import { type MarketMeta } from './engine/types'
import { type Order, roundNumber } from '..'
import { apis } from '../lib/apis'

/** The venue's trade aggregation processor can lag the ws fill stream slightly,
 *  so pending orders wait for a short batch window and retry in subsequent
 *  batched rounds until indexed or the settle timeout is reached. */
const BATCH_WINDOW_MS = 2000
const INDEXER_SETTLE_TIMEOUT_MS = 20_000
const MAX_ERROR_ATTEMPTS = 3
const REQUEST_TIMEOUT_MS = 15_000
const PAGINATION_CLOCK_SKEW_MS = 5000
const ORDER_FALLBACK_INTERVAL_MS = 20_000
const AGGREGATED_TRADES_PAGE_SIZE = 100
const MAX_PAGES_PER_ROUND = 3

interface OrderTradeVolumes {
  makerBaseAmount: number
  takerBaseAmount: number
}

interface PendingVolumeLookup {
  marketIndex: number
  orderId: string
  filledBaseAmount: number
  minFillTimestampMs: number
  sizeDecimals: number
  enqueuedAt: number
  errorAttempts: number
  resolve: (volumes: OrderTradeVolumes) => void
  reject: (err: unknown) => void
}

interface AccountVolumeBatch {
  pending: PendingVolumeLookup[]
  timer: ReturnType<typeof setTimeout> | null
  inFlight: boolean
}

interface BatchFetchResult {
  tradesByOrder: Map<string, AggregatedTrade[]>
  oldestFetchedTimestampMs: number | null
  truncated: boolean
}

interface FallbackVolumeLookup {
  accountIndex: number
  marketIndex: number
  orderId: string
  filledBaseAmount: number
  sizeDecimals: number
  enqueuedAt: number
  errorAttempts: number
  resolve: (volumes: OrderTradeVolumes) => void
  reject: (err: unknown) => void
}

const batchesByAccount = new Map<number, AccountVolumeBatch>()
const fallbackQueue: FallbackVolumeLookup[] = []
let fallbackTimer: ReturnType<typeof setTimeout> | null = null
let fallbackInFlight = false
let lastOrderFallbackAt = -Infinity

const orderKey = (marketId: number, orderId: string): string => `${marketId}:${orderId}`

const toTimestampMs = (ts: number): number => (ts > 0 && ts < 1e12 ? ts * 1000 : ts)

const sumAggregatedTradesByDecimals = (
  trades: readonly AggregatedTrade[],
  sizeDecimals: number,
): OrderTradeVolumes => {
  let makerBaseAmount = 0
  let takerBaseAmount = 0
  for (const trade of trades) {
    const size = Number(trade.size)
    if (!Number.isFinite(size) || size <= 0) continue
    if (trade.role === AggregatedTradeRoleEnum.Maker) {
      makerBaseAmount = roundNumber(makerBaseAmount + size, sizeDecimals)
    } else if (trade.role === AggregatedTradeRoleEnum.Taker) {
      takerBaseAmount = roundNumber(takerBaseAmount + size, sizeDecimals)
    }
  }
  return { makerBaseAmount, takerBaseAmount }
}

export const sumAggregatedOrderTradeVolumes = (
  trades: readonly AggregatedTrade[],
  market: MarketMeta,
): OrderTradeVolumes => sumAggregatedTradesByDecimals(trades, market.size_decimals)

const isEntrySatisfied = (
  entry: PendingVolumeLookup,
  tradesByOrder: Map<string, AggregatedTrade[]>,
): boolean => {
  const trades = tradesByOrder.get(orderKey(entry.marketIndex, entry.orderId))
  if (!trades?.length) return false
  const { makerBaseAmount, takerBaseAmount } = sumAggregatedTradesByDecimals(
    trades,
    entry.sizeDecimals,
  )
  return (
    roundNumber(makerBaseAmount + takerBaseAmount, entry.sizeDecimals) >= entry.filledBaseAmount
  )
}

const oldestUnsatisfiedMinTimestampMs = (
  snapshot: readonly PendingVolumeLookup[],
  tradesByOrder: Map<string, AggregatedTrade[]>,
): number => {
  let oldest = Infinity
  for (const entry of snapshot) {
    if (isEntrySatisfied(entry, tradesByOrder)) continue
    if (entry.minFillTimestampMs > 0 && entry.minFillTimestampMs < oldest) {
      oldest = entry.minFillTimestampMs
    }
  }
  return oldest === Infinity ? 0 : oldest
}

const fetchAggregatedTradesWithTimeout = async (
  params: Parameters<typeof apis.orderApi.aggregatedTrades>[0],
) => {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    return await apis.orderApi.aggregatedTrades(params, { signal: controller.signal })
  } finally {
    clearTimeout(timeoutId)
  }
}

const fetchAggregatedTradesForBatch = async (
  accountIndex: number,
  snapshot: readonly PendingVolumeLookup[],
): Promise<BatchFetchResult> => {
  const tradesByOrder = new Map<string, AggregatedTrade[]>()
  let cursor: string | undefined
  let oldestFetchedTimestampMs: number | null = null
  let truncated = false

  for (let page = 0; page < MAX_PAGES_PER_ROUND; page++) {
    const response = await fetchAggregatedTradesWithTimeout({
      account_index: accountIndex,
      limit: AGGREGATED_TRADES_PAGE_SIZE,
      cursor,
    })

    for (const trade of response.trades) {
      const key = orderKey(trade.market_id, trade.order_id)
      const list = tradesByOrder.get(key)
      if (list) {
        list.push(trade)
      } else {
        tradesByOrder.set(key, [trade])
      }
    }

    const lastTrade = response.trades[response.trades.length - 1]
    if (lastTrade) {
      oldestFetchedTimestampMs = lastTrade.last_timestamp
    }

    if (!response.next_cursor || response.trades.length === 0) break

    const minFillTimestampMs = oldestUnsatisfiedMinTimestampMs(snapshot, tradesByOrder)
    if (minFillTimestampMs === 0) break

    if (!lastTrade || lastTrade.last_timestamp < minFillTimestampMs - PAGINATION_CLOCK_SKEW_MS) {
      break
    }

    if (page === MAX_PAGES_PER_ROUND - 1) {
      truncated = true
      break
    }

    cursor = response.next_cursor
  }

  return { tradesByOrder, oldestFetchedTimestampMs, truncated }
}

const scheduleFallback = (): void => {
  if (fallbackInFlight || fallbackTimer !== null || fallbackQueue.length === 0) return
  const elapsed = Date.now() - lastOrderFallbackAt
  const delay =
    elapsed < 0 || elapsed >= ORDER_FALLBACK_INTERVAL_MS ? 0 : ORDER_FALLBACK_INTERVAL_MS - elapsed
  if (delay === 0) {
    void processFallbackQueue()
    return
  }
  fallbackTimer = setTimeout(() => {
    fallbackTimer = null
    void processFallbackQueue()
  }, delay)
}

const processFallbackQueue = async (): Promise<void> => {
  if (fallbackInFlight) return
  const entry = fallbackQueue.shift()
  if (!entry) return

  fallbackInFlight = true
  lastOrderFallbackAt = Date.now()
  try {
    const response = await fetchAggregatedTradesWithTimeout({
      account_index: entry.accountIndex,
      market_id: entry.marketIndex,
      order_index_str: entry.orderId,
      limit: AGGREGATED_TRADES_PAGE_SIZE,
    })
    const volumes = sumAggregatedTradesByDecimals(response.trades, entry.sizeDecimals)
    const total = roundNumber(volumes.makerBaseAmount + volumes.takerBaseAmount, entry.sizeDecimals)
    if (
      total >= entry.filledBaseAmount ||
      Date.now() - entry.enqueuedAt >= INDEXER_SETTLE_TIMEOUT_MS
    ) {
      entry.resolve(volumes)
    } else {
      fallbackQueue.push(entry)
    }
  } catch (err) {
    entry.errorAttempts++
    if (entry.errorAttempts >= MAX_ERROR_ATTEMPTS) {
      entry.reject(err)
    } else {
      fallbackQueue.push(entry)
    }
  } finally {
    fallbackInFlight = false
    if (fallbackQueue.length > 0) {
      scheduleFallback()
    }
  }
}

const enqueueOrderFallback = (accountIndex: number, entry: PendingVolumeLookup): void => {
  fallbackQueue.push({
    accountIndex,
    marketIndex: entry.marketIndex,
    orderId: entry.orderId,
    filledBaseAmount: entry.filledBaseAmount,
    sizeDecimals: entry.sizeDecimals,
    enqueuedAt: entry.enqueuedAt,
    errorAttempts: entry.errorAttempts,
    resolve: entry.resolve,
    reject: entry.reject,
  })
  scheduleFallback()
}

const scheduleFlush = (accountIndex: number, batch: AccountVolumeBatch): void => {
  if (batch.inFlight || batch.timer !== null || batch.pending.length === 0) return
  batch.timer = setTimeout(() => {
    batch.timer = null
    void flushAccountBatch(accountIndex)
  }, BATCH_WINDOW_MS)
}

const flushAccountBatch = async (accountIndex: number): Promise<void> => {
  const batch = batchesByAccount.get(accountIndex)
  if (!batch || batch.inFlight || batch.pending.length === 0) return

  batch.inFlight = true
  const snapshot = [...batch.pending]

  try {
    const result = await fetchAggregatedTradesForBatch(accountIndex, snapshot)
    const { tradesByOrder } = result
    const now = Date.now()
    const settled = new Set<PendingVolumeLookup>()

    for (const entry of snapshot) {
      const trades = tradesByOrder.get(orderKey(entry.marketIndex, entry.orderId)) ?? []
      const volumes = sumAggregatedTradesByDecimals(trades, entry.sizeDecimals)
      const total = roundNumber(
        volumes.makerBaseAmount + volumes.takerBaseAmount,
        entry.sizeDecimals,
      )
      if (total >= entry.filledBaseAmount) {
        settled.add(entry)
        entry.resolve(volumes)
      } else if (
        result.truncated &&
        result.oldestFetchedTimestampMs !== null &&
        entry.minFillTimestampMs > 0 &&
        result.oldestFetchedTimestampMs >= entry.minFillTimestampMs - PAGINATION_CLOCK_SKEW_MS
      ) {
        settled.add(entry)
        enqueueOrderFallback(accountIndex, entry)
      } else if (now - entry.enqueuedAt >= INDEXER_SETTLE_TIMEOUT_MS) {
        settled.add(entry)
        entry.resolve(volumes)
      }
    }

    batch.pending = batch.pending.filter((entry) => !settled.has(entry))
  } catch (err) {
    const rejected = new Set<PendingVolumeLookup>()
    for (const entry of snapshot) {
      entry.errorAttempts++
      if (entry.errorAttempts >= MAX_ERROR_ATTEMPTS) {
        rejected.add(entry)
        entry.reject(err)
      }
    }
    batch.pending = batch.pending.filter((entry) => !rejected.has(entry))
  } finally {
    batch.inFlight = false
    if (batch.pending.length > 0) {
      scheduleFlush(accountIndex, batch)
    } else if (batch.timer === null) {
      batchesByAccount.delete(accountIndex)
    }
  }
}

export function fetchOrderTradeVolumes(params: {
  accountIndex: number
  order: Order
  market: MarketMeta
}): Promise<OrderTradeVolumes> {
  const { accountIndex, order, market } = params
  return new Promise<OrderTradeVolumes>((resolve, reject) => {
    let batch = batchesByAccount.get(accountIndex)
    if (!batch) {
      batch = { pending: [], timer: null, inFlight: false }
      batchesByAccount.set(accountIndex, batch)
    }
    batch.pending.push({
      marketIndex: order.market_index,
      orderId: order.order_id,
      filledBaseAmount: order.filled_base_amount,
      minFillTimestampMs: toTimestampMs(order.created_at) || toTimestampMs(order.updated_at),
      sizeDecimals: market.size_decimals,
      enqueuedAt: Date.now(),
      errorAttempts: 0,
      resolve,
      reject,
    })
    scheduleFlush(accountIndex, batch)
  })
}
