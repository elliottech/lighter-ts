import { describe, expect, it } from 'vitest'
import { compareVersions, isPrereleaseVersion } from './compareVersions'

describe('compareVersions', () => {
  it.each([
    ['1.1.0', '1.1.1', -1],
    ['1.1.1', '1.1.0', 1],
    ['1.1.1', '1.1.1', 0],
    ['1.2.0', '1.10.0', -8],
    ['2.0.0', '1.9.9', 1],
    ['1.1', '1.1.0', 0],
    ['1.1.0-pr.abc', '1.1.0', 0],
    ['1.0.9-pr.abc', '1.1.0', -1],
  ])('compares %s to %s', (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b))).toBe(Math.sign(sign))
  })

  it('is NaN for a version that is not numeric', () => {
    expect(compareVersions('dev', '1.0.0')).toBeNaN()
  })
})

describe('isPrereleaseVersion', () => {
  it('detects a pre-release suffix', () => {
    expect(isPrereleaseVersion('0.12.0-alice.abc.branch')).toBe(true)
    expect(isPrereleaseVersion('1.1.0')).toBe(false)
  })
})
