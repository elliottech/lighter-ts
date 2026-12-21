import { type Env, currentEnv } from './env'

const INSTANCE_KEY_ALIASES: Record<string, string> = { robinhood: 'rh' }

const instanceKeyPrefixOf = (env: Env) => {
  const instance = /^(.+)-(mainnet|testnet)$/.exec(env ?? '')?.[1]
  return instance ? `${INSTANCE_KEY_ALIASES[instance] ?? instance}_` : ''
}

const envKeyPrefixOf = (env: Env) => {
  const network = /(mainnet|testnet)$/.exec(env ?? '')?.[1] ?? env
  return `${instanceKeyPrefixOf(env)}${network}_`
}

const ANNOUNCEMENT_BANNER_KEYS = ['announcement', 'announcement_2', 'announcement_3'] as const

export type AnnouncementBannerKey = (typeof ANNOUNCEMENT_BANNER_KEYS)[number]

export type EnvFlowFlag =
  | 'deposit_flow_fun'
  | 'deposit_flow_fun_mobile'
  | 'deposit_flow_switch'
  | 'gasless_deposit_enabled'
  | 'withdraw_flow_fun'
  | 'withdraw_flow_fun_mobile'
  | 'withdraw_flow_switch'

export const getMaintenanceKeys = (env: Env = currentEnv.env) => {
  const prefix = envKeyPrefixOf(env)
  return {
    timer: `${prefix}maintenance_timer` as 'mainnet_maintenance_timer',
    body: `${prefix}maintenance_scheduled_body` as 'mainnet_maintenance_scheduled_body',
    publicPoolBody:
      `${prefix}public_pool_maintenance_body` as 'mainnet_public_pool_maintenance_body',
  }
}

export const getAnnouncementBannerKeys = (env: Env = currentEnv.env) => {
  const prefix = envKeyPrefixOf(env)
  return ANNOUNCEMENT_BANNER_KEYS.map(
    (key) => `${prefix}${key}` as `mainnet_${AnnouncementBannerKey}`,
  )
}

export const getGlobalAnnouncementIdsKeys = (env: Env = currentEnv.env) => {
  const prefix = envKeyPrefixOf(env)
  return {
    idsKey: `${prefix}global_announcement_ids`,
    targetedIdsKey: `${prefix}targeted_global_announcement_ids`,
  }
}

export const getGlobalAnnouncementItemKeys = (id: string, env: Env = currentEnv.env) => {
  const prefix = `${envKeyPrefixOf(env)}global_announcement_${id}`
  return {
    titleKey: `${prefix}_title`,
    bodyKey: `${prefix}_body`,
    imageKey: `${prefix}_image`,
    ctaKey: `${prefix}_cta`,
  }
}

export const getFlowFlagKey = <F extends EnvFlowFlag>(flag: F, env: Env = currentEnv.env) =>
  `${envKeyPrefixOf(env)}${flag}` as `mainnet_${F}`

export const getMarketAnnouncementKeys = (
  symbol: string | undefined,
  env: Env = currentEnv.env,
) => {
  const prefix = envKeyPrefixOf(env)
  const normalized = symbol?.toLowerCase()
  return {
    legacyKey: `${prefix}market_announcement_${normalized}`,
    openInterestKey: `${prefix}market_announcement_v2_${normalized}`,
  }
}

export const getMarketBannerKey = (symbol: string | undefined, env: Env = currentEnv.env) =>
  `${envKeyPrefixOf(env)}market_banner_${symbol?.toLowerCase()}`
