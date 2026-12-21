import { useLighterStore } from '../..'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ACCOUNT_LIMITS_REFRESH_MS,
  getStrategyIntegratorFees,
  initWorkerAccountFees,
  refreshStrategyUserTier,
} from './workerAccountFees'

const systemConfig = vi.hoisted(() => vi.fn())
const accountLimits = vi.hoisted(() => vi.fn())

vi.mock('../..', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../..')>()),
  apis: {
    infoApi: { systemConfig },
    accountApi: { accountLimits },
  },
}))

const venueConfig = {
  ...useLighterStore.getInitialState().systemConfig,
  fee_collector_account_index: 77,
  max_integrator_perps_taker_fee: 1000,
  max_integrator_perps_maker_fee: 50,
}

describe('initWorkerAccountFees', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useLighterStore.setState(useLighterStore.getInitialState(), true)
    systemConfig.mockReset().mockResolvedValue(venueConfig)
    accountLimits.mockReset().mockResolvedValue({ user_tier: 'plus' })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('loads the account tier and the venue system config', async () => {
    await initWorkerAccountFees(42, false)
    expect(accountLimits).toHaveBeenCalledWith({ account_index: 42 })
    expect(useLighterStore.getState().userTier).toBe('plus')
    expect(useLighterStore.getState().systemConfig).toBe(venueConfig)
  })

  it('keeps the newest tier when an older reload answers last', async () => {
    await initWorkerAccountFees(42, false)
    let answerOlder = (_limits: { user_tier: string }) => {}
    accountLimits.mockReturnValueOnce(
      new Promise((resolve) => {
        answerOlder = resolve
      }),
    )
    const older = refreshStrategyUserTier()
    accountLimits.mockResolvedValueOnce({ user_tier: 'standard' })
    await refreshStrategyUserTier()
    answerOlder({ user_tier: 'premium' })
    await older
    expect(useLighterStore.getState().userTier).toBe('standard')
  })

  it('uses seeded systemConfig and userTier without fetching REST', async () => {
    await initWorkerAccountFees(42, false, { systemConfig: venueConfig, userTier: 'standard' })
    expect(systemConfig).not.toHaveBeenCalled()
    expect(accountLimits).not.toHaveBeenCalled()
    expect(useLighterStore.getState().systemConfig).toBe(venueConfig)
    expect(useLighterStore.getState().userTier).toBe('standard')
  })

  it('falls back to REST only for fields missing from seed', async () => {
    await initWorkerAccountFees(42, false, { systemConfig: venueConfig })
    expect(systemConfig).not.toHaveBeenCalled()
    expect(accountLimits).toHaveBeenCalledWith({ account_index: 42 })
    expect(useLighterStore.getState().systemConfig).toBe(venueConfig)
    expect(useLighterStore.getState().userTier).toBe('plus')
  })

  it('uses a seeded Robinhood Wallet tier without applying Standard fees', async () => {
    await initWorkerAccountFees(42, false, { systemConfig: venueConfig, userTier: 'rh-wallet' })
    expect(accountLimits).not.toHaveBeenCalled()
    expect(useLighterStore.getState().userTier).toBe('rh-wallet')
    expect(getStrategyIntegratorFees()).toBeUndefined()
  })

  it('bills a pool account as premium even when a non-premium userTier is seeded', async () => {
    await initWorkerAccountFees(42, true, { systemConfig: venueConfig, userTier: 'standard' })
    expect(systemConfig).not.toHaveBeenCalled()
    expect(accountLimits).not.toHaveBeenCalled()
    expect(useLighterStore.getState().userTier).toBe('premium')
  })

  it('bills a pool account as premium, like main', async () => {
    await initWorkerAccountFees(42, true)
    expect(accountLimits).not.toHaveBeenCalled()
    expect(useLighterStore.getState().userTier).toBe('premium')
    await vi.advanceTimersByTimeAsync(ACCOUNT_LIMITS_REFRESH_MS)
    expect(accountLimits).not.toHaveBeenCalled()
  })

  it.each([
    ['premium', 'premium'],
    ['advanced', 'premium'],
    ['standard', 'standard'],
    ['unknown', 'unknown'],
    ['rh-wallet', 'rh-wallet'],
  ])('maps %s to %s', async (apiTier, userTier) => {
    accountLimits.mockResolvedValue({ user_tier: apiTier })
    await initWorkerAccountFees(42, false)
    expect(useLighterStore.getState().userTier).toBe(userTier)
  })

  it('drops the Standard-only integrator fee after a refresh to Robinhood Wallet', async () => {
    accountLimits.mockResolvedValueOnce({ user_tier: 'standard' })
    await initWorkerAccountFees(42, false)
    expect(getStrategyIntegratorFees()).toBeDefined()

    accountLimits.mockResolvedValueOnce({ user_tier: 'rh-wallet' })
    await refreshStrategyUserTier()
    expect(getStrategyIntegratorFees()).toBeUndefined()
  })
})

describe('getStrategyIntegratorFees', () => {
  beforeEach(() => {
    useLighterStore.setState(useLighterStore.getInitialState(), true)
    useLighterStore.setState({ systemConfig: venueConfig })
  })

  it('refuses to price an order before the tier is loaded', () => {
    expect(() => getStrategyIntegratorFees()).toThrow('Account tier is not loaded')
  })

  it('attaches the capped integrator fee for standard', () => {
    useLighterStore.setState({ userTier: 'standard' })
    expect(getStrategyIntegratorFees()).toEqual({
      accountIndex: 77,
      takerFee: 100,
      makerFee: 50,
    })
  })

  it.each(['plus', 'premium'] as const)('leaves %s on its tier fees', (userTier) => {
    useLighterStore.setState({ userTier })
    expect(getStrategyIntegratorFees()).toBeUndefined()
  })
})
