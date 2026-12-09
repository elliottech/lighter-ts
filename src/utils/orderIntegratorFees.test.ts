import { describe, expect, it } from 'vitest'

import { getOrderIntegratorFees } from './orderIntegratorFees'

describe('getOrderIntegratorFees', () => {
  it('reads the fee the order was placed with', () => {
    expect(
      getOrderIntegratorFees({
        integrator_fee_collector_index: '9',
        integrator_taker_fee: '100',
        integrator_maker_fee: '50',
      }),
    ).toEqual({ accountIndex: 9, takerFee: 100, makerFee: 50 })
  })

  it.each([
    ['no integrator', { integrator_fee_collector_index: '0' }],
    ['missing fields', {}],
    ['a malformed index', { integrator_fee_collector_index: 'x' }],
  ])('returns nothing for %s', (_name, order) => {
    expect(getOrderIntegratorFees(order)).toBeUndefined()
  })

  it('signs a malformed fee as zero', () => {
    expect(
      getOrderIntegratorFees({
        integrator_fee_collector_index: '9',
        integrator_taker_fee: '1.5',
        integrator_maker_fee: undefined,
      }),
    ).toEqual({ accountIndex: 9, takerFee: 0, makerFee: 0 })
  })
})
