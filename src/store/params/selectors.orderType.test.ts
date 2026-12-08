import { describe, expect, it } from 'vitest'

import { OrderType } from '../../types/order'
import { selectOrderType } from './selectors'

type State = Parameters<typeof selectOrderType>[0]

const makeState = (orderType: OrderType = OrderType.Conditional, currentMarketId = 1) =>
  ({
    preferences: { orderType, closePositionOrderType: OrderType.Limit },
    displayedForm: { type: 'placeOrder' },
    currentMarketId,
    spotOrderBookMetas: { 2: { market_type: 'spot' } },
    perpsOrderBookMetas: {},
    tokens: [],
    urlEnabledMarketIds: new Set<number>(),
  }) as unknown as State

describe('effective order type', () => {
  it('derives Market on spot and Conditional on perps without changing the saved choice', () => {
    const state = makeState()
    const preferences = Object.freeze(state.preferences)
    expect(selectOrderType(state)).toBe(OrderType.Conditional)
    state.currentMarketId = 2
    expect(selectOrderType(state)).toBe(OrderType.Market)
    expect(state.preferences).toBe(preferences)
    expect(state.preferences.orderType).toBe(OrderType.Conditional)
    state.currentMarketId = 1
    expect(selectOrderType(state)).toBe(OrderType.Conditional)
  })

  it.each([OrderType.Market, OrderType.Limit, OrderType.Scale, OrderType.Twap])(
    'keeps supported %s on both market types',
    (type) => {
      expect(selectOrderType(makeState(type, 1))).toBe(type)
      expect(selectOrderType(makeState(type, 2))).toBe(type)
    },
  )

  it('keeps close-position type independent of the entry-order preference', () => {
    const state = makeState(OrderType.Conditional, 2)
    state.displayedForm = { type: 'closePosition' }
    expect(selectOrderType(state)).toBe(OrderType.Limit)
    expect(selectOrderType(state, { displayedForm: { type: 'placeOrder' } })).toBe(OrderType.Market)
  })
})
