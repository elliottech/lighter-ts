import { afterEach, expect, it, vi } from 'vitest'
import { fetchCandlePage } from './fetchCandlePage'

afterEach(() => vi.useRealTimers())

it('settles the timeout even when a transport ignores its signal', async () => {
  vi.useFakeTimers()
  let settled = false
  let transportSignal: AbortSignal | undefined
  const result = fetchCandlePage(undefined, (signal) => {
    transportSignal = signal
    return new Promise(() => {})
  }).catch((error: Error) => {
    settled = true
    return error.name
  })
  await vi.advanceTimersByTimeAsync(15_000)
  expect(transportSignal?.aborted).toBe(true)
  expect(settled).toBe(true)
  expect(await result).toBe('TimeoutError')
  expect(vi.getTimerCount()).toBe(0)
})
