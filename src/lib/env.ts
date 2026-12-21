import { ApiKeyKeyTypeEnum } from 'zklighter-perps'

export interface EnvRegistry {
  local: true
  staging: true
  testnet: true
  devnet: true
  mainnet: true
  'robinhood-testnet': true
  'robinhood-mainnet': true
}

export type Env = keyof EnvRegistry

export const currentEnv: { env: Env } = { env: null! }

const defaultApiKeyTypeByEnv: Partial<Record<Env, ApiKeyKeyTypeEnum>> = {
  local: ApiKeyKeyTypeEnum.ECDSA,
  staging: ApiKeyKeyTypeEnum.ECDSA,
  testnet: ApiKeyKeyTypeEnum.ECDSA,
  devnet: ApiKeyKeyTypeEnum.ECDSA,
  mainnet: ApiKeyKeyTypeEnum.ECDSA,
  'robinhood-testnet': ApiKeyKeyTypeEnum.Schnorr,
  'robinhood-mainnet': ApiKeyKeyTypeEnum.Schnorr,
}

export let DEFAULT_API_KEY_TYPE: ApiKeyKeyTypeEnum = ApiKeyKeyTypeEnum.Schnorr

export const initEnv = (env: Env) => {
  currentEnv.env = env
  DEFAULT_API_KEY_TYPE = defaultApiKeyTypeByEnv[env] ?? ApiKeyKeyTypeEnum.Schnorr
}

const isRobinhoodEnvValue = (env: Env) => env === 'robinhood-testnet' || env === 'robinhood-mainnet'

const isMainnetEnvValue = (env: Env) => env === 'mainnet' || env?.endsWith('-mainnet') === true

export const isRobinhoodEnv = () => isRobinhoodEnvValue(currentEnv.env)

export const isMainnetEnv = () => isMainnetEnvValue(currentEnv.env)

export const isStagingEnv = () => currentEnv.env === 'staging'

export const isRobinhoodLimits = () => isRobinhoodEnv()

export const isRobinhoodFeeTiers = () => isRobinhoodEnv()

export const isLivePointsEnabled = () => isRobinhoodEnv()

export const isRobinhoodCopy = () => isRobinhoodEnv()

export const isECDSAApiKeyEnabled = () =>
  !isRobinhoodEnv() &&
  (!isMainnetEnv() || defaultApiKeyTypeByEnv[currentEnv.env] === ApiKeyKeyTypeEnum.ECDSA)

export const isExcludedAssetsFilterEnabled = () => !isRobinhoodEnv()

export const isGeoBlockEnabled = () => isMainnetEnv()

export const isTokenListFallbackMerged = () => !isMainnetEnv()

export const getRelayDepository = () =>
  isRobinhoodEnv()
    ? ({ chainId: 'robinhood-lighter', accountIndex: 33627 } as const)
    : ({ chainId: 'lighter', accountIndex: 731033 } as const)
