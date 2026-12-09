import { useCallback } from 'react'
import { isRegistered } from '../utils/isRegistered'
import {
  API_KEY_INDEXES,
  convertApiKey,
  createClient,
  getECDSAPubKeyExpiredAt,
  isListedApiKey,
} from 'lighter-ts'
import { readLSAccountSignature } from '../utils/auth-storage'
import { apis } from '../lib/apis'
import { initWASM } from '../lib'
import { LIGHTER_CHAIN_ID } from '../const/LIGHTER_CHAIN_ID'

export const useVerifyAccount = () => {
  return useCallback(async (accountIndex: number, forceRefresh?: boolean) => {
    try {
      if (isRegistered(accountIndex) && !forceRefresh) {
        return true
      }

      const apiKeyIndex = API_KEY_INDEXES.DESKTOP

      const storageAccount = readLSAccountSignature(accountIndex, apiKeyIndex)

      if (!storageAccount) {
        return false
      }

      const apiKey = await apis.accountApi
        .apikeys({ api_key_index: apiKeyIndex, account_index: accountIndex })
        .then(({ api_keys }) => api_keys[0])
        .catch(() => undefined)

      if (!apiKey || !isListedApiKey(apiKey.public_key, storageAccount.pk)) {
        return false
      }

      await initWASM()
      await createClient({
        expiredAt: getECDSAPubKeyExpiredAt(),
        seed: storageAccount.seed,
        chainId: LIGHTER_CHAIN_ID,
        accountIndex,
        nonce: 0, // nonce is not used only used when initializing
        apiKeyIndex,
        keyType: convertApiKey(apiKey).key_type,
      })

      return true
    } catch (error) {
      console.error(error)
      return false
    }
  }, [])
}
