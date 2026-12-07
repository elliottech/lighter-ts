import { describe, expect, it } from 'vitest'

import type { InvalidSLTPPriceText } from '../../formulas/sltpTriggerValidation'

import { selectPlaceOrderBanners } from './placeOrderBanners'

const sizeError = { key: 'order_size_zero_warning' } as const

const getBanners = ({
  sizeErrorText = null as typeof sizeError | null,
  sizeInvalid = undefined as boolean | undefined,
  invalidStopLossPriceText = null as InvalidSLTPPriceText,
  invalidTakeProfitPriceText = null as InvalidSLTPPriceText,
  tooMuchSlippage = false,
}) =>
  selectPlaceOrderBanners.resultFunc(
    false,
    sizeErrorText,
    sizeInvalid,
    false,
    false,
    invalidStopLossPriceText,
    invalidTakeProfitPriceText,
    false,
    false,
    false,
    false,
    tooMuchSlippage,
  )

describe('selectPlaceOrderBanners', () => {
  it('shows the size error', () => {
    expect(getBanners({ sizeErrorText: sizeError, tooMuchSlippage: true })).toEqual(['size'])
  })

  it("uses the form's own size check instead of the store's", () => {
    expect(
      getBanners({ sizeErrorText: sizeError, sizeInvalid: false, tooMuchSlippage: true }),
    ).toEqual(['tooMuchSlippage'])
    expect(getBanners({ sizeInvalid: true, tooMuchSlippage: true })).toEqual(['size'])
  })

  it("lets the form's own size error block TP/SL errors and advice", () => {
    expect(
      getBanners({
        sizeInvalid: true,
        invalidStopLossPriceText: 'sl_price_too_high',
        tooMuchSlippage: true,
      }),
    ).toEqual(['size'])
  })

  it('treats a TP/SL error text as a blocking error', () => {
    expect(getBanners({ invalidStopLossPriceText: 'sl_price_too_high' })).toEqual([
      'invalidStopLoss',
    ])
    expect(getBanners({ invalidTakeProfitPriceText: 'tp_price_too_high' })).toEqual([
      'invalidTakeProfit',
    ])
  })
})
