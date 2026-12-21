import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useLighterStore } from '../store/useLighterStore'
import { useInitAccountLimits } from './useAccountLimitsQuery'

const useQuery = vi.hoisted(() => vi.fn())

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery,
}))

vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useEffect: (effect: () => void) => effect(),
}))

vi.mock('../store/useLighterStore', async (importOriginal) => {
  const { useLighterStore } = await importOriginal<typeof import('../store/useLighterStore')>()
  return {
    useLighterStore: Object.assign(
      (selector: (state: ReturnType<typeof useLighterStore.getState>) => unknown) =>
        selector(useLighterStore.getState()),
      useLighterStore,
    ),
  }
})

vi.mock('./useIsPoolAccount', () => ({ useIsPoolAccount: () => false }))

describe('useInitAccountLimits', () => {
  beforeEach(() => {
    useLighterStore.setState(useLighterStore.getInitialState(), true)
  })

  it.each([
    ['standard', 'standard', 'standard', 'standard'],
    ['plus', 'plus', 'plus', 'plus'],
    ['advanced', 'advanced_4', 'premium', 'premium_4'],
    ['rh-wallet', 'rh-wallet', 'rh-wallet', 'rh-wallet'],
    ['special', 'special_2', 'special', 'special_2'],
  ])('keeps the tier identity for %s / %s', (apiTier, apiTierName, tier, tierName) => {
    useQuery.mockReturnValue({
      data: { user_tier: apiTier, user_tier_name: apiTierName },
    })
    useInitAccountLimits()
    expect(useLighterStore.getState()).toMatchObject({
      userTier: tier,
      userTierName: tierName,
    })
  })
})
