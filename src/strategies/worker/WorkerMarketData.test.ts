import type { PerpsOrderBookDetail, SpotOrderBookDetail } from '../../types/compatibility'
import type { PriceSnapshot } from './protocol'
import { useLighterStore } from '../..'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeClock } from '../engine/testUtils'
import { WorkerMarketData } from './WorkerMarketData'

const orderBookDetails = vi.hoisted(() => vi.fn())

vi.mock('../..', async (original) => ({
  ...(await original<typeof import('../..')>()),
  apis: { orderApi: { orderBookDetails } },
}))

const snapshot = (marketId: number, overrides: Partial<PriceSnapshot> = {}): PriceSnapshot => ({
  marketId,
  indexPrice: null,
  markPrice: 100,
  midPrice: 100,
  bestAskPrice: null,
  bestBidPrice: null,
  ...overrides,
})

describe('WorkerMarketData', () => {
  beforeEach(() => {
    useLighterStore.setState(useLighterStore.getInitialState(), true)
    orderBookDetails.mockReset()
  })

  it('seeds spot and perps market metas into the store and market map without REST', () => {
    const md = new WorkerMarketData(new FakeClock())
    const perpsMeta = {
      market_id: 1,
      symbol: 'BTC',
      supported_size_decimals: 4,
      supported_price_decimals: 1,
      supported_quote_decimals: 6,
      min_base_amount: '0.001',
      min_quote_amount: '10',
    } as PerpsOrderBookDetail
    const spotMeta = {
      market_id: 2048,
      symbol: 'ETH/USDC',
      supported_size_decimals: 4,
      supported_price_decimals: 2,
      supported_quote_decimals: 6,
      min_base_amount: '0.01',
      min_quote_amount: '10',
    } as SpotOrderBookDetail

    md.seedMarketMetas({ '2048': spotMeta }, { '1': perpsMeta })

    expect(orderBookDetails).not.toHaveBeenCalled()
    expect(md.hasMarket(1)).toBe(true)
    expect(md.hasMarket(2048)).toBe(true)
    expect(md.hasMarket(999)).toBe(false)
    const state = useLighterStore.getState()
    expect(state.perpsOrderBookMetas['1']).toBe(perpsMeta)
    expect(state.spotOrderBookMetas['2048']).toBe(spotMeta)
    expect(state.orderBookMetasLoaded).toBe(true)
    expect(state.assetMetasLoaded).toBe(true)
  })

  it('treats a zero or non-finite price, as an empty book side sends, as missing', () => {
    const md = new WorkerMarketData(new FakeClock())
    md.applyPrice(
      snapshot(1, {
        indexPrice: 0,
        markPrice: 0,
        midPrice: 0,
        bestAskPrice: 0,
        bestBidPrice: Number.NaN,
      }),
    )
    expect(md.getIndexPrice(1)).toBeNull()
    expect(md.getMarkPrice(1)).toBeNull()
    expect(md.getMidPrice(1)).toBeNull()
    expect(md.getBestAskPrice(1)).toBeNull()
    expect(md.getBestBidPrice(1)).toBeNull()
    expect(md.hasPrice(1)).toBe(false)
  })

  it('treats a snapshot without mark or mid price as missing', () => {
    const md = new WorkerMarketData(new FakeClock())
    expect(md.hasPrice(1)).toBe(false)
    md.applyPrice(snapshot(1, { markPrice: null, midPrice: null }))
    expect(md.hasPrice(1)).toBe(false)
    md.applyPrice(snapshot(1, { markPrice: null, midPrice: 10 }))
    expect(md.hasPrice(1)).toBe(true)
  })

  it('waits until a price for the market arrives', async () => {
    const md = new WorkerMarketData(new FakeClock())
    let resolved = false
    const wait = md.waitForPrice(1, new AbortController().signal).then(() => (resolved = true))
    md.applyPrice(snapshot(2))
    await Promise.resolve()
    expect(resolved).toBe(false)
    md.applyPrice(snapshot(1))
    await wait
    expect(resolved).toBe(true)
  })
})
