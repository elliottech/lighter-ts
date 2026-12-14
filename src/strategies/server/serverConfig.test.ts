import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkRegisteredAccountIndex, readAllowedAccountIndex } from './serverConfig'

const NAME = 'STRATEGIES_WS_ALLOWED_ACCOUNT_INDEX'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('readAllowedAccountIndex', () => {
  it('reads the account index', () => {
    vi.stubEnv(NAME, '12345')
    expect(readAllowedAccountIndex()).toBe(12345)
  })

  it('refuses to start when unset', () => {
    vi.stubEnv(NAME, '')
    expect(() => readAllowedAccountIndex()).toThrow(`${NAME} is required`)
  })

  it.each(['any', '-1', 'all', '1.5'])('refuses %s', (value) => {
    vi.stubEnv(NAME, value)
    expect(() => readAllowedAccountIndex()).toThrow(`${NAME} must be an integer`)
  })
})

describe('checkRegisteredAccountIndex', () => {
  it('refuses a store registered to another account', () => {
    expect(() => checkRegisteredAccountIndex(12345, 678)).toThrow(
      `${NAME}=12345 but the store is registered to account 678: set it to 678`,
    )
  })
})
