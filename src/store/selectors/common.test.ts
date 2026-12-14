import { describe, expect, it } from 'vitest'

import { AccountPositionMarginModeEnum } from 'zklighter-perps'

import { selectMaxLeverageMarketUpdates, selectTWAPOrderPrice } from './common'

const getUpdates = selectMaxLeverageMarketUpdates.resultFunc
type SelectorInputs = Parameters<typeof getUpdates>

const rawPositions = {} as SelectorInputs[0]
const activeOrders = { 1: [{}] } as unknown as SelectorInputs[2]
const markets = {
  1: {
    market_id: 1,
    symbol: 'ETH',
    market_flags: 0,
    default_initial_margin_fraction: 1_000,
    min_initial_margin_fraction: 500,
  },
} as unknown as SelectorInputs[4]

describe('selectMaxLeverageMarketUpdates', () => {
  it('returns order-only markets after every source is hydrated', () => {
    expect(getUpdates(rawPositions, false, activeOrders, false, markets, true)).toEqual([
      {
        market: markets[1],
        from: 10,
        to: 20,
        marginMode: AccountPositionMarginModeEnum.Cross,
        initialMarginFraction: 500,
      },
    ])
  })
})

describe('selectTWAPOrderPrice', () => {
  it('bounds a perps TWAP sell at half the mark price and buy at twice the mark price', () => {
    expect(selectTWAPOrderPrice.resultFunc(true, false, 100, 50)).toBe(50)
    expect(selectTWAPOrderPrice.resultFunc(false, false, 100, 50)).toBe(200)
    expect(selectTWAPOrderPrice.resultFunc(false, false, 100, null)).toBe(200)
    expect(selectTWAPOrderPrice.resultFunc(false, false, null, 50)).toBe(0)
    expect(selectTWAPOrderPrice.resultFunc(true, false, null, 50)).toBe(0)
  })

  it('bounds a spot TWAP sell to 10% below the index price', () => {
    expect(selectTWAPOrderPrice.resultFunc(true, true, null, 50)).toBeCloseTo(45)
  })

  it('bounds a spot TWAP buy to 10% above the index price', () => {
    expect(selectTWAPOrderPrice.resultFunc(false, true, null, 50)).toBeCloseTo(55)
  })

  it('gives a spot TWAP no price while the index price is missing', () => {
    expect(selectTWAPOrderPrice.resultFunc(true, true, null, null)).toBe(0)
    expect(selectTWAPOrderPrice.resultFunc(false, true, null, null)).toBe(0)
    expect(selectTWAPOrderPrice.resultFunc(false, true, null, 0)).toBe(0)
  })
})
