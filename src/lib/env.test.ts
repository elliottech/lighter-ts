import { afterEach, describe, expect, it } from 'vitest'
import { ApiKeyKeyTypeEnum } from 'zklighter-perps'

import {
  DEFAULT_API_KEY_TYPE,
  type Env,
  currentEnv,
  initEnv,
  isECDSAApiKeyEnabled,
  isGeoBlockEnabled,
  isLivePointsEnabled,
  isMainnetEnv,
  isRobinhoodCopy,
  isRobinhoodEnv,
} from './env'
import { getMaintenanceKeys } from './translationKeys'

const ENVS: Env[] = ['robinhood-mainnet', 'robinhood-testnet', 'mainnet', 'testnet', 'staging']

const across = (predicate: () => boolean | string) =>
  ENVS.map((env) => {
    currentEnv.env = env
    return predicate()
  })

afterEach(() => {
  initEnv('local')
  currentEnv.env = null!
})

describe('env predicates', () => {
  it.each<Env>(['robinhood-mainnet', 'robinhood-testnet'])('defaults to Schnorr on %s', (env) => {
    initEnv(env)
    expect(DEFAULT_API_KEY_TYPE).toBe(ApiKeyKeyTypeEnum.Schnorr)
  })

  it.each<Env>(['local', 'staging', 'testnet', 'devnet', 'mainnet'])(
    'defaults to ECDSA on %s',
    (env) => {
      initEnv(env)
      expect(DEFAULT_API_KEY_TYPE).toBe(ApiKeyKeyTypeEnum.ECDSA)
    },
  )

  it('offers ECDSA API keys everywhere except Robinhood', () => {
    expect(across(isECDSAApiKeyEnabled)).toEqual([false, false, true, true, true])
  })

  it('treats robinhood-mainnet and robinhood-testnet as Robinhood', () => {
    expect(across(isRobinhoodEnv)).toEqual([true, true, false, false, false])
  })

  it('treats robinhood-mainnet and mainnet as mainnet', () => {
    expect(across(isMainnetEnv)).toEqual([true, false, true, false, false])
  })

  it('is not mainnet before initCommonPackage sets the env', () => {
    expect(isMainnetEnv()).toBe(false)
    expect(isGeoBlockEnabled()).toBe(false)
  })
})

describe('behavior predicates', () => {
  it('keeps Robinhood-only behavior on Robinhood', () => {
    expect(across(isRobinhoodCopy)).toEqual([true, true, false, false, false])
    expect(across(isLivePointsEnabled)).toEqual([true, true, false, false, false])
  })

  it('geo-blocks on mainnets', () => {
    expect(across(isGeoBlockEnabled)).toEqual([true, false, true, false, false])
  })

  it('reads the instance keys for the maintenance timer', () => {
    expect(ENVS.map((env) => getMaintenanceKeys(env).timer)).toEqual([
      'rh_mainnet_maintenance_timer',
      'rh_testnet_maintenance_timer',
      'mainnet_maintenance_timer',
      'testnet_maintenance_timer',
      'staging_maintenance_timer',
    ])
  })

  it('derives the keys of any other instance from its env name, never Lighter ones', () => {
    expect(getMaintenanceKeys('acme-mainnet' as Env)).toEqual({
      timer: 'acme_mainnet_maintenance_timer',
      body: 'acme_mainnet_maintenance_scheduled_body',
      publicPoolBody: 'acme_mainnet_public_pool_maintenance_body',
    })
    expect(getMaintenanceKeys('acme-testnet' as Env)).toEqual({
      timer: 'acme_testnet_maintenance_timer',
      body: 'acme_testnet_maintenance_scheduled_body',
      publicPoolBody: 'acme_testnet_public_pool_maintenance_body',
    })
  })
})
