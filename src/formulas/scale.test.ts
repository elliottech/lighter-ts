import { describe, expect, it } from 'vitest'

import { computeLimitOrdersInBase, computeScaleOrderPrices, computeSizeDistribution } from './scale'

describe('computeScaleOrderPrices', () => {
  it('rounds ascending and descending middle legs to the nearest tick', () => {
    expect(computeScaleOrderPrices(100, 105, 4, 2)).toEqual([10000, 10167, 10333, 10500])
    expect(computeScaleOrderPrices(105, 100, 4, 2)).toEqual([10500, 10333, 10167, 10000])
  })

  it('rounds a half tick up', () => {
    expect(computeScaleOrderPrices(100, 100.01, 3, 2)).toEqual([10000, 10001, 10001])
  })
})

describe('computeLimitOrdersInBase', () => {
  it('allocates integer leg sizes that sum to the total base amount', () => {
    const orders = computeLimitOrdersInBase(
      500.28,
      computeScaleOrderPrices(100, 105, 3, 2),
      computeSizeDistribution(3, 0.1),
      false,
      { price_decimals: 2, size_decimals: 2 },
    )

    expect(orders).toEqual([
      { price: 10500, baseAmount: 3032 },
      { price: 10250, baseAmount: 16676 },
      { price: 10000, baseAmount: 30320 },
    ])
    expect(orders.reduce((sum, order) => sum + order.baseAmount, 0)).toBe(50028)
  })

  it('allocates the remainder to legs 1 through r', () => {
    expect(
      computeLimitOrdersInBase(7, [10, 11, 12, 13, 14], computeSizeDistribution(5, 1), false, {
        price_decimals: 0,
        size_decimals: 0,
      }),
    ).toEqual([
      { price: 14, baseAmount: 1 },
      { price: 13, baseAmount: 2 },
      { price: 12, baseAmount: 2 },
      { price: 11, baseAmount: 1 },
      { price: 10, baseAmount: 1 },
    ])
  })
})
