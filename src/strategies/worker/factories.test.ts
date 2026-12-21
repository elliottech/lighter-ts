import { expect, it, vi } from 'vitest'
import type { AdvancedTwapConfig } from '../engine/types'
import { AdvancedTwapEngine, type EngineDeps } from '../engine/AdvancedTwapEngine'
import { createEngine } from './factories'
import { freshStrategyRecord } from './freshStrategyRecord'

// Invalid on purpose, so the engine aborts in its constructor and needs no deps.
const config = {
  accountIndex: 5,
  marketId: 1,
  totalSize: 100,
  sliceCount: 4,
  baseIntervalMs: 250,
  nonBlocking: true,
  scheduleTolerance: 0.01,
} as AdvancedTwapConfig

it('runs a burst on the Advanced TWAP engine', () => {
  const engine = createEngine('burst', config, {} as EngineDeps, vi.fn())

  expect(engine).toBeInstanceOf(AdvancedTwapEngine)
})

it('starts a burst record with the Advanced TWAP progress fields', () => {
  const record = freshStrategyRecord({
    kind: 'start',
    id: 'burst-1',
    strategyKind: 'burst',
    config,
    createdAt: 0,
  })

  expect(record.kind).toBe('burst')
  expect(record.progress).toMatchObject({ failedBaseAmount: 0, consumedSlices: 0 })
})
