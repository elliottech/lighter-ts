import { describe, expect, it } from 'vitest'

import { normalizeApiTierName } from './tierNaming'

describe('normalizeApiTierName', () => {
  it.each([
    ['advanced', 'premium'],
    ['advanced_1', 'premium_1'],
    ['advanced_7', 'premium_7'],
    ['premium', 'premium'],
    ['premium_1', 'premium_1'],
    ['standard', 'standard'],
    ['plus', 'plus'],
    ['advancedplus', 'advancedplus'],
    ['', ''],
  ])('maps %s to %s', (input, expected) => {
    expect(normalizeApiTierName(input)).toBe(expected)
  })
})
