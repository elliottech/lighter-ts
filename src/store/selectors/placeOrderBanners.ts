import { computePlaceOrderBanners, type PlaceOrderBanner } from '../../formulas/placeOrderBanners'
import type { AccountsSlice } from '../accounts/createAccountsSlice'
import type { OrderBookSlice } from '../orderbook/createOrderBookSlice'
import { selectCurrentMarketId } from '../orderbook/selectors'
import type { OptionalDirection, OptionalIsAdvancedTWAP } from '../params/selectors'
import type { PreferencesSlice } from '../preferences/createPreferencesSlice'
import type { PlaceOrderSlice } from '../place-order/createPlaceOrderSlice'
import type { TokensSlice } from '../tokens/createTokensSlice'
import type { UserSlice } from '../user/createUserSlice'
import { createSelector } from '../utils/createSelector'
import { createTracking } from '../utils/tracking'
import { selectNotEnoughLiquidity } from './common'
import { selectShowLimitPriceProtectionWarning } from './placeOrder'
import { selectInvalidStopLossPriceText, selectInvalidTakeProfitPriceText } from './sltp'
import {
  selectIsReduceOnlyInvalid,
  selectIsSLTriggerPriceBeyondLiquidation,
  selectNotEnoughMargin,
  selectNotEnoughMarginFromRestingOrders,
  selectPlaceOrderSizeErrorText,
  selectShouldShowLimitPriceWarning,
  selectTooMuchSlippage,
} from './validation'

type PlaceOrderBannersParams = OptionalDirection &
  OptionalIsAdvancedTWAP & {
    sizeInvalid?: boolean
  }

const selectSizeInvalidOverride = <T>(_state: T, params?: PlaceOrderBannersParams) =>
  params?.sizeInvalid

const selectCurrentMarketSLTriggerPriceBeyondLiquidation = (
  state: AccountsSlice &
    OrderBookSlice &
    PlaceOrderSlice &
    PreferencesSlice &
    TokensSlice &
    UserSlice,
) => selectIsSLTriggerPriceBeyondLiquidation(state, { marketId: selectCurrentMarketId(state) })

export const selectPlaceOrderBanners = createSelector(
  [
    selectIsReduceOnlyInvalid,
    selectPlaceOrderSizeErrorText,
    selectSizeInvalidOverride,
    selectNotEnoughMargin,
    selectNotEnoughMarginFromRestingOrders,
    selectInvalidStopLossPriceText,
    selectInvalidTakeProfitPriceText,
    selectShouldShowLimitPriceWarning,
    selectShowLimitPriceProtectionWarning,
    selectCurrentMarketSLTriggerPriceBeyondLiquidation,
    selectNotEnoughLiquidity,
    selectTooMuchSlippage,
  ],
  createTracking(
    'selectPlaceOrderBanners',
    (
      isReduceOnlyInvalid,
      sizeErrorText,
      sizeInvalidOverride,
      notEnoughMargin,
      notEnoughMarginFromRestingOrders,
      invalidStopLossPriceText,
      invalidTakeProfitPriceText,
      shouldShowLimitPriceWarning,
      showLimitPriceProtectionWarning,
      isSLTriggerPriceBeyondLiquidation,
      notEnoughLiquidity,
      tooMuchSlippage,
    ): PlaceOrderBanner[] =>
      computePlaceOrderBanners({
        isReduceOnlyInvalid,
        isSizeInvalid: sizeInvalidOverride ?? sizeErrorText !== null,
        notEnoughMargin,
        notEnoughMarginFromRestingOrders,
        isStopLossInvalid: !!invalidStopLossPriceText,
        isTakeProfitInvalid: !!invalidTakeProfitPriceText,
        shouldShowLimitPriceWarning,
        showLimitPriceProtectionWarning,
        isSLTriggerPriceBeyondLiquidation,
        notEnoughLiquidity,
        tooMuchSlippage,
      }),
  ),
)
