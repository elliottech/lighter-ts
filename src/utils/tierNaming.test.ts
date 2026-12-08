import { describe, expect, it } from 'vitest'

import { getTierNamingArm } from './tierNaming'

const address = (i: number) => `0x${i.toString(16).padStart(40, '0')}`

describe('getTierNamingArm', () => {
  it('keeps known wallets in their assigned arm', () => {
    expect(getTierNamingArm(address(1))).toBe('premium')
    expect(getTierNamingArm(address(2))).toBe('advanced')
    expect(getTierNamingArm(address(3))).toBe('advanced')
    expect(getTierNamingArm(address(4))).toBe('premium')
  })
})
