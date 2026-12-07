import { describe, expect, it } from 'vitest'

import { withoutMultiplier } from './multiplier'

const rhSpy = {
  multiplier: '1.001717991187472003',
  price_decimals: 2,
  size_decimals: 4,
  display_price_decimals: 3,
  display_size_decimals: 4,
}

describe('withoutMultiplier', () => {
  it('keeps the meta when the preference is off', () => {
    expect(withoutMultiplier(rhSpy, false)).toBe(rhSpy)
  })

  it('sets the multiplier to 1 and recomputes the display decimals when on', () => {
    expect(withoutMultiplier(rhSpy, true)).toEqual({
      multiplier: '1',
      price_decimals: 2,
      size_decimals: 4,
      display_price_decimals: 2,
      display_size_decimals: 4,
    })
  })

  it('drops the extra size decimal of a multiplier below 1', () => {
    const meta = {
      ...rhSpy,
      multiplier: '0.5',
      display_price_decimals: 2,
      display_size_decimals: 5,
    }
    expect(withoutMultiplier(meta, true)).toMatchObject({
      multiplier: '1',
      display_price_decimals: 2,
      display_size_decimals: 4,
    })
  })

  it('keeps a market whose multiplier is already 1', () => {
    const meta = { ...rhSpy, multiplier: '1', display_price_decimals: 2 }
    expect(withoutMultiplier(meta, true)).toBe(meta)
  })
})
