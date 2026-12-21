import type { Platform } from '../types/Platform'
import type { Signers } from '../types/signers'
import type { StrategyOrderKind } from '../types/StrategyOrderKind'

export type GenerateClientOrderIndex = (kind?: StrategyOrderKind) => Promise<number>
export type SendTxTransport = 'rest' | 'ws'

export const transactionConfig: {
  signers: Signers
  getApiKeyIndex: () => number
  getPlatform: () => Platform
  generateClientOrderIndex: GenerateClientOrderIndex
  isRegistered: (accountIndex: number) => boolean
  skipNonce: boolean
  sendTxTransport: SendTxTransport
  // Invoked only when sendTxTransport === 'ws' and the server rejects a WS tx
  // (REST rejections go through HTTP middleware instead).
  onWsTxRejected?: (code: number) => void
} = {
  signers: null!,
  getApiKeyIndex: null!,
  getPlatform: null!,
  generateClientOrderIndex: null!,
  isRegistered: null!,
  skipNonce: false,
  sendTxTransport: 'rest',
}
