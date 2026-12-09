import { afterEach, describe, expect, it, vi } from 'vitest'

import { fallbackData } from '../fallbacks'
import localFallbacks from '../fallbacks/local'
import mainnetFallbacks from '../fallbacks/mainnet'
import type { Env } from '../lib/env'
import { useLighterStore } from '../store/useLighterStore'
import { initCommonPackage } from './initCommonPackage'

const initialState = useLighterStore.getState()

const isSettled = async (promise: Promise<void>) => {
  let settled = false
  void promise.then(() => {
    settled = true
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  return settled
}

const init = (
  env: Env,
  fallbacks: Parameters<typeof initCommonPackage>[0]['fallbacks'] = mainnetFallbacks,
) =>
  initCommonPackage({
    env,
    sha256: { digest: vi.fn() },
    websocketConfigParam: {},
    fallbacks,
  } as unknown as Parameters<typeof initCommonPackage>[0])

describe('initCommonPackage', () => {
  afterEach(() => {
    fallbackData.current = null
    fallbackData.tokens = null
    fallbackData.ready = Promise.resolve()
    useLighterStore.setState(initialState, true)
  })

  it('seeds the tokens of a tokens-only fallback and still waits for the API metas', async () => {
    init('local', localFallbacks)

    expect(fallbackData.current).toBeNull()
    expect(fallbackData.tokens).toBe(localFallbacks.tokens)
    expect(useLighterStore.getState().tokens?.length).toBeGreaterThan(0)
    expect(useLighterStore.getState().perpsOrderBookMetas).toEqual({})
    expect(await isSettled(fallbackData.ready)).toBe(false)
  })
})
