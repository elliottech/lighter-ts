import { afterEach, expect, it, vi } from 'vitest'
import { ApiKeyKeyTypeEnum } from 'zklighter-perps'

import { initEnv } from '../lib/env'
import { transactionConfig } from '../lib/transactionConfig'
import { changePubKey, getChangePubKeyTxType, revokePubKey } from './auth'

const mocks = vi.hoisted(() => ({
  sendTx: vi.fn<(body: { tx_type: number }) => Promise<{ code: number }>>(),
  tx: vi.fn(),
}))

vi.mock('../lib/apis', () => ({
  apis: { transactionApi: { sendTx: mocks.sendTx, tx: mocks.tx } },
}))

const SCHNORR_TX_TYPE = 8
const ECDSA_TX_TYPE = 54

const originalSigners = transactionConfig.signers

const signed = { txInfo: 'body', txHash: 'hash' }
const request = { accountIndex: 7, nonce: 3, apiKeyIndex: 4, signature: 'sig', expiredAt: 600_000 }

const sentTxTypes = () => mocks.sendTx.mock.calls.map(([body]) => body.tx_type)

const useSigner = () => {
  mocks.sendTx.mockResolvedValue({ code: 200 })
  transactionConfig.signers = {
    ...originalSigners,
    signChangePubKey: () => Promise.resolve(signed),
    signRevokePubKey: () => Promise.resolve(signed),
  }
}

afterEach(() => {
  initEnv('local')
  transactionConfig.signers = originalSigners
  vi.clearAllMocks()
})

it.each([
  { env: 'staging', byDefault: ECDSA_TX_TYPE },
  { env: 'mainnet', byDefault: ECDSA_TX_TYPE },
  { env: 'robinhood-mainnet', byDefault: SCHNORR_TX_TYPE },
] as const)('a key change on $env uses tx type $byDefault by default', ({ env, byDefault }) => {
  initEnv(env)

  expect(getChangePubKeyTxType()).toBe(byDefault)
  expect(getChangePubKeyTxType(ApiKeyKeyTypeEnum.Schnorr)).toBe(SCHNORR_TX_TYPE)
  expect(getChangePubKeyTxType(ApiKeyKeyTypeEnum.ECDSA)).toBe(ECDSA_TX_TYPE)
})

it.each([
  { name: 'an ECDSA', keyType: ApiKeyKeyTypeEnum.ECDSA, txType: ECDSA_TX_TYPE },
  { name: 'a Schnorr', keyType: ApiKeyKeyTypeEnum.Schnorr, txType: SCHNORR_TX_TYPE },
])('changing or revoking $name key sends tx type $txType', async ({ keyType, txType }) => {
  useSigner()

  await changePubKey({ ...request, keyType, skipConfirmation: true })
  void revokePubKey({ ...request, keyType }).catch(() => {})
  await vi.waitFor(() => expect(mocks.sendTx).toHaveBeenCalledTimes(2))

  expect(sentTxTypes()).toEqual([txType, txType])
})

it('a key change without a key type sends the type of the environment', async () => {
  useSigner()
  initEnv('staging')

  await changePubKey({ ...request, skipConfirmation: true })

  expect(sentTxTypes()).toEqual([ECDSA_TX_TYPE])
})
