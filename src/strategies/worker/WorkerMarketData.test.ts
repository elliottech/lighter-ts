import type { PriceSnapshot } from './protocol'
import { describe, expect, it, vi } from 'vitest'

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
