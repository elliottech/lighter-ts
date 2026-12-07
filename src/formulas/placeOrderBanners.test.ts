import { describe, expect, it } from 'vitest'

import { computePlaceOrderBanners, type PlaceOrderBannerConditions } from './placeOrderBanners'

const none: PlaceOrderBannerConditions = {
  isReduceOnlyInvalid: false,
  isSizeInvalid: false,
  notEnoughMargin: false,
  notEnoughMarginFromRestingOrders: false,
  isStopLossInvalid: false,
  isTakeProfitInvalid: false,
  shouldShowLimitPriceWarning: false,
  showLimitPriceProtectionWarning: false,
  isSLTriggerPriceBeyondLiquidation: false,
  notEnoughLiquidity: false,
  tooMuchSlippage: false,
}

const every: PlaceOrderBannerConditions = {
  isReduceOnlyInvalid: true,
  isSizeInvalid: true,
  notEnoughMargin: true,
  notEnoughMarginFromRestingOrders: true,
  isStopLossInvalid: true,
  isTakeProfitInvalid: true,
  shouldShowLimitPriceWarning: true,
  showLimitPriceProtectionWarning: false,
  isSLTriggerPriceBeyondLiquidation: true,
  notEnoughLiquidity: true,
  tooMuchSlippage: true,
}

const banners = (conditions: Partial<PlaceOrderBannerConditions>) =>
  computePlaceOrderBanners({ ...none, ...conditions })

describe('computePlaceOrderBanners', () => {
  it('shows nothing for a clean order, with a stable empty list', () => {
    expect(banners({})).toEqual([])
    expect(banners({})).toBe(banners({}))
  })

  it.each([
    ['reduceOnly', { isReduceOnlyInvalid: true }],
    ['size', { isSizeInvalid: true }],
    ['restingOrdersMargin', { notEnoughMargin: true, notEnoughMarginFromRestingOrders: true }],
    ['notEnoughMargin', { notEnoughMargin: true }],
    ['invalidStopLoss', { isStopLossInvalid: true }],
    ['invalidTakeProfit', { isTakeProfitInvalid: true }],
    ['immediateFill', { shouldShowLimitPriceWarning: true }],
    ['slBeyondLiquidation', { isSLTriggerPriceBeyondLiquidation: true }],
    ['notEnoughLiquidity', { notEnoughLiquidity: true }],
    ['tooMuchSlippage', { tooMuchSlippage: true }],
  ] as const)('shows %s on its own', (banner, conditions) => {
    expect(banners(conditions)).toEqual([banner])
  })

  it.each([
    ['reduceOnly', {}],
    ['size', { isReduceOnlyInvalid: false }],
    ['restingOrdersMargin', { isReduceOnlyInvalid: false, isSizeInvalid: false }],
    [
      'notEnoughMargin',
      { isReduceOnlyInvalid: false, isSizeInvalid: false, notEnoughMarginFromRestingOrders: false },
    ],
    [
      'invalidStopLoss',
      {
        isReduceOnlyInvalid: false,
        isSizeInvalid: false,
        notEnoughMargin: false,
        notEnoughMarginFromRestingOrders: false,
      },
    ],
    [
      'invalidTakeProfit',
      {
        isReduceOnlyInvalid: false,
        isSizeInvalid: false,
        notEnoughMargin: false,
        notEnoughMarginFromRestingOrders: false,
        isStopLossInvalid: false,
      },
    ],
  ] as const)('shows only %s when it is the first blocking error', (banner, conditions) => {
    expect(computePlaceOrderBanners({ ...every, ...conditions })).toEqual([banner])
  })

  it('hides the immediate fill warning when the order cannot be placed', () => {
    expect(banners({ notEnoughMargin: true, shouldShowLimitPriceWarning: true })).toEqual([
      'notEnoughMargin',
    ])
  })

  it('hides the immediate fill warning when the confirmation will warn about the mark price', () => {
    expect(
      banners({ shouldShowLimitPriceWarning: true, showLimitPriceProtectionWarning: true }),
    ).toEqual([])
  })

  it('shows liquidity instead of slippage when both apply', () => {
    expect(banners({ notEnoughLiquidity: true, tooMuchSlippage: true })).toEqual([
      'notEnoughLiquidity',
    ])
  })

  it('keeps every warning that does not overlap', () => {
    expect(computePlaceOrderBanners({ ...none, ...pickWarnings(every) })).toEqual([
      'immediateFill',
      'slBeyondLiquidation',
      'notEnoughLiquidity',
    ])
  })
})

const pickWarnings = ({
  shouldShowLimitPriceWarning,
  showLimitPriceProtectionWarning,
  isSLTriggerPriceBeyondLiquidation,
  notEnoughLiquidity,
  tooMuchSlippage,
}: PlaceOrderBannerConditions) => ({
  shouldShowLimitPriceWarning,
  showLimitPriceProtectionWarning,
  isSLTriggerPriceBeyondLiquidation,
  notEnoughLiquidity,
  tooMuchSlippage,
})
