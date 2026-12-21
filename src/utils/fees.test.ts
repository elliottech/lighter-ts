import { afterEach, describe, expect, it } from 'vitest'

import type { BackendFeeTiers } from '../types/user-tiers'

import { currentEnv } from '../lib/env'
import { getPlanFees, getTierConfig, resolveFeeTiers, toFeeTierConfigs } from './fees'
import { normalizeApiTierName } from './tierNaming'

const original = currentEnv.env

afterEach(() => {
  currentEnv.env = original
})

describe('toFeeTierConfigs', () => {
  it('derives the Robinhood discounts from the maker fee', () => {
    currentEnv.env = 'robinhood-mainnet'
    const configs = toFeeTierConfigs(resolveFeeTiers(null))

    expect(configs.premium.map(({ discountPercent }) => discountPercent)).toEqual([
      '-',
      '2.5%',
      '5%',
      '10%',
      '15%',
      '20%',
      '30%',
    ])
    expect(configs.premium[6]?.minVolume).toBe(500_000_000)
  })

  it('normalizes advanced and advanced_N tier names from the API', () => {
    const base = resolveFeeTiers(null)
    const asPremium: BackendFeeTiers = {
      ...base,
      user_tiers: base.user_tiers.map((tier) => ({
        ...tier,
        name: normalizeApiTierName(tier.name),
      })),
    }
    const asAdvanced: BackendFeeTiers = {
      ...base,
      user_tiers: asPremium.user_tiers.map((tier) => ({
        ...tier,
        name: tier.name === 'premium' ? 'advanced' : tier.name.replace(/^premium_/, 'advanced_'),
      })),
    }

    expect(toFeeTierConfigs(asAdvanced)).toEqual(toFeeTierConfigs(asPremium))
  })
})

describe('backend tier limits', () => {
  const withLimits = (
    feeTiers: BackendFeeTiers,
    limits: Record<string, { twap: number; latency: number; rate: number }>,
  ): BackendFeeTiers => ({
    ...feeTiers,
    user_tiers: feeTiers.user_tiers.map((tier) => {
      const tierLimits = limits[normalizeApiTierName(tier.name)]
      return tierLimits
        ? {
            ...tier,
            twap_fee_ticks: tierLimits.twap,
            taker_latency_ms: tierLimits.latency,
            send_tx_rate_limit: tierLimits.rate,
          }
        : tier
    }),
  })

  it('reads rate limit, TWAP fee and latency from the backend', () => {
    currentEnv.env = 'mainnet'
    const configs = toFeeTierConfigs(
      withLimits(resolveFeeTiers(null), {
        standard: { twap: 200, latency: 250, rate: 60 },
        premium: { twap: 0, latency: 120, rate: 4500 },
      }),
    )

    expect(configs.standard).toMatchObject({ twap: 0.0002, takerLatency: '250ms', rateLimit: 60 })
    expect(configs.premium[0]).toMatchObject({ twap: 0, takerLatency: '120ms', rateLimit: 4500 })
    expect(configs.premium[1]).toMatchObject({ takerLatency: '140ms', rateLimit: 5000 })
  })

  it('reads max sub-accounts from the backend and keeps the bundled limit otherwise', () => {
    currentEnv.env = 'mainnet'
    const fallback = toFeeTierConfigs(resolveFeeTiers(null))
    const feeTiers = resolveFeeTiers(null)
    const configs = toFeeTierConfigs({
      ...feeTiers,
      user_tiers: feeTiers.user_tiers.map((tier) =>
        tier.name === 'plus' ? { ...tier, max_sub_accounts: 20 } : tier,
      ),
    })

    expect(fallback.standard.maxSubAccounts).toBe(4)
    expect(fallback.premium[0]?.maxSubAccounts).toBe(64)
    expect(configs.plus.maxSubAccounts).toBe(20)
    expect(configs.standard.maxSubAccounts).toBe(4)
  })

  it('gives each Robinhood tier the max sub-accounts the backend sends', () => {
    currentEnv.env = 'robinhood-mainnet'
    const feeTiers = resolveFeeTiers(null)
    const backendLimits: Record<string, number> = { standard: 4, plus: 16 }
    const configs = toFeeTierConfigs({
      ...feeTiers,
      user_tiers: feeTiers.user_tiers.map((tier) => ({
        ...tier,
        max_sub_accounts: backendLimits[tier.name] ?? 64,
      })),
    })

    expect(getTierConfig(configs, null).maxSubAccounts).toBe(4)
    expect(getTierConfig(configs, 'plus').maxSubAccounts).toBe(16)
    expect(getTierConfig(configs, 'premium').maxSubAccounts).toBe(64)
    expect(getTierConfig(configs, 'premium_3').maxSubAccounts).toBe(64)
  })

  it('uses the tier limit, not a flat Robinhood cap, when the backend sends none', () => {
    currentEnv.env = 'robinhood-mainnet'
    const feeTiers = resolveFeeTiers(null)
    const configs = toFeeTierConfigs({
      ...feeTiers,
      user_tiers: feeTiers.user_tiers.map(({ max_sub_accounts: _, ...tier }) => tier),
    })

    expect(getTierConfig(configs, 'standard').maxSubAccounts).toBe(4)
    expect(getTierConfig(configs, 'plus').maxSubAccounts).toBe(16)
    expect(getTierConfig(configs, 'premium').maxSubAccounts).toBe(64)
  })

  it('gives a tier the backend does not list the top premium tier', () => {
    currentEnv.env = 'robinhood-mainnet'
    const configs = toFeeTierConfigs(resolveFeeTiers(null))

    expect(getTierConfig(configs, 'premium_7')).toBe(configs.premium[configs.premium.length - 1])
  })

  it('derives the latency improvement from the base premium latency', () => {
    currentEnv.env = 'robinhood-mainnet'
    const configs = toFeeTierConfigs(
      withLimits(resolveFeeTiers(null), {
        standard: { twap: 100, latency: 300, rate: 40 },
        premium: { twap: 0, latency: 200, rate: 4000 },
        premium_1: { twap: 0, latency: 195, rate: 5000 },
        premium_2: { twap: 0, latency: 190, rate: 6000 },
        premium_6: { twap: 0, latency: 150, rate: 24000 },
      }),
    )

    expect(configs.standard.latencyImprovement).toBe('-')
    expect(configs.premium[0]?.latencyImprovement).toBe('-')
    expect(configs.premium[1]?.latencyImprovement).toBe('2.5%')
    expect(configs.premium[6]?.latencyImprovement).toBe('25%')
    expect(configs.premium[2]?.latencyImprovement).toBe('5%')
  })
})

describe('getPlanFees', () => {
  it('charges a tier the backend does not list at the top premium rate', () => {
    currentEnv.env = 'robinhood-mainnet'
    const configs = toFeeTierConfigs(resolveFeeTiers(null))

    expect(getPlanFees(configs, 'premium_7')).toEqual(getPlanFees(configs, 'premium_6'))
    expect(getPlanFees(configs, null).twap).toBe(0.0001)
  })
})
