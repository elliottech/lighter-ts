export type PlaceOrderBanner =
  | 'reduceOnly'
  | 'size'
  | 'restingOrdersMargin'
  | 'notEnoughMargin'
  | 'invalidStopLoss'
  | 'invalidTakeProfit'
  | 'immediateFill'
  | 'slBeyondLiquidation'
  | 'notEnoughLiquidity'
  | 'tooMuchSlippage'

export type PlaceOrderBannerConditions = {
  isReduceOnlyInvalid: boolean
  isSizeInvalid: boolean
  notEnoughMargin: boolean
  notEnoughMarginFromRestingOrders: boolean
  isStopLossInvalid: boolean
  isTakeProfitInvalid: boolean
  shouldShowLimitPriceWarning: boolean
  showLimitPriceProtectionWarning: boolean
  isSLTriggerPriceBeyondLiquidation: boolean
  notEnoughLiquidity: boolean
  tooMuchSlippage: boolean
}

const NO_BANNERS: PlaceOrderBanner[] = []

export const computePlaceOrderBanners = ({
  isReduceOnlyInvalid,
  isSizeInvalid,
  notEnoughMargin,
  notEnoughMarginFromRestingOrders,
  isStopLossInvalid,
  isTakeProfitInvalid,
  shouldShowLimitPriceWarning,
  showLimitPriceProtectionWarning,
  isSLTriggerPriceBeyondLiquidation,
  notEnoughLiquidity,
  tooMuchSlippage,
}: PlaceOrderBannerConditions): PlaceOrderBanner[] => {
  if (isReduceOnlyInvalid) return ['reduceOnly']
  if (isSizeInvalid) return ['size']
  if (notEnoughMarginFromRestingOrders) return ['restingOrdersMargin']
  if (notEnoughMargin) return ['notEnoughMargin']
  if (isStopLossInvalid) return ['invalidStopLoss']
  if (isTakeProfitInvalid) return ['invalidTakeProfit']

  const banners: PlaceOrderBanner[] = []
  if (shouldShowLimitPriceWarning && !showLimitPriceProtectionWarning) {
    banners.push('immediateFill')
  }
  if (isSLTriggerPriceBeyondLiquidation) banners.push('slBeyondLiquidation')
  if (notEnoughLiquidity) banners.push('notEnoughLiquidity')
  else if (tooMuchSlippage) banners.push('tooMuchSlippage')
  return banners.length === 0 ? NO_BANNERS : banners
}
