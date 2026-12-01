import type { ChaseLimitStrategyRecord, Clock } from '../engine/types'
import type { MainToWorker, WorkerToMain } from './protocol'
import type { StrategyWorkerConfig } from './strategyWorkerConfig'
import { beforeEach, expect, it, vi } from 'vitest'
import { freshStrategyRecord } from './freshStrategyRecord'
import { StrategyWorker } from './StrategyWorker'
import { useLighterStore } from '../..'
import { useStrategyStore } from '../store/strategyStore'

const mocks = vi.hoisted(() => ({
  createEngine: vi.fn(),
  refreshStrategyUserTier: vi.fn(() => Promise.resolve()),
}))

vi.mock('../store/strategyStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/strategyStore')>()
  Object.assign(actual.useStrategyStore, {
    persist: { rehydrate: () => Promise.resolve(), hasHydrated: () => true },
  })
  return actual
})
vi.mock('./captureWorkerException', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./captureWorkerException')>()),
  captureWorkerException: vi.fn(),
  configureWorkerExceptions: vi.fn(),
}))
vi.mock('./factories', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./factories')>()),
  createEngine: mocks.createEngine,
}))
vi.mock('./WorkerMarketData', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./WorkerMarketData')>()),
  WorkerMarketData: class {
    hasMarket = () => true
    hasPrice = () => true
    initializeMarketMetas = () => Promise.resolve()
    getMarkPrice = () => 100
    getMidPrice = () => 100
    getBestBidPrice = () => 99
    getBestAskPrice = () => 101
  },
}))
vi.mock('./workerAuth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./workerAuth')>()),
  assertWorkerAccount: () => {},
  authenticateWorker: () => Promise.resolve(5),
  isWorkerRegistered: () => true,
}))
vi.mock('./makeEventListener', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./makeEventListener')>()),
  makeEventListener: () => () => {},
}))
vi.mock('./workerIdle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./workerIdle')>()),
  configureWorkerIdle: () => {},
  markWorkerBusy: () => {},
  scheduleWorkerIdleCheck: () => {},
  trackWorkerTask: <T>(task: Promise<T>) => task,
}))
vi.mock('./makeOrderClient', () => ({ makeOrderClient: () => ({}) }))
vi.mock('./WorkerWebsocket', () => ({
  WorkerWebsocket: class {
    start() {}
    connect() {}
  },
  makeIsWorkerPriceFeedLive: () => () => true,
}))
vi.mock('./workerAccountFees', () => ({
  initWorkerAccountFees: () => Promise.resolve(),
  refreshStrategyUserTier: mocks.refreshStrategyUserTier,
}))

const clock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
  clearTimeout: (handle) => clearTimeout(handle),
}

const strategyWorkerConfig: StrategyWorkerConfig = {
  customServer: null,
  encoding: 'msgpack',
  env: 'staging',
  restApiBase: 'https://api.test',
  wsApiBase: 'wss://api.test/stream',
  wsPingIntervalMs: 2500,
  wsPongTimeoutMs: 12000,
}

const config: ChaseLimitStrategyRecord['config'] = {
  accountIndex: 5,
  marketId: 1,
  isAsk: 0,
  totalSize: 10,
  reduceOnly: false,
  maxDistancePercent: 0,
  restingChunkBaseAmount: 1,
  repriceIntervalMs: 1000,
}

const startMessage = (
  overrides: Partial<Extract<MainToWorker, { kind: 'start' }>> = {},
): Extract<MainToWorker, { kind: 'start' }> => ({
  kind: 'start',
  id: 'chase-1',
  strategyKind: 'chase-limit',
  config,
  createdAt: 0,
  ...overrides,
})

const newWorker = (limitRunningStrategies: boolean) => {
  const post = vi.fn<(message: WorkerToMain) => void>()
  const worker = new StrategyWorker({
    clock,
    post,
    strategyWorkerConfig,
    signersReady: Promise.resolve(),
    limitRunningStrategies,
  })
  worker.authenticate({
    kind: 'authenticate',
    signer: { seed: 'seed', accountIndex: 5, apiKeyIndex: 4, chainId: 300 },
    isPoolAccount: false,
  })
  mocks.createEngine.mockImplementation(() => ({
    getProgress: () => ({ status: 'running' }),
    getWorkingOrders: () => ({}),
    onFillUpdate: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  }))
  return { worker, post }
}

const abortedEvents = (post: ReturnType<typeof vi.fn<(message: WorkerToMain) => void>>) =>
  post.mock.calls.flatMap(([message]) =>
    message.kind === 'event' &&
    message.event.type === 'status' &&
    message.event.status === 'aborted'
      ? [message.event.reason]
      : [],
  )

const startMany = (worker: StrategyWorker, count: number) =>
  Promise.all(
    Array.from({ length: count }, (_, i) => worker.start(startMessage({ id: `chase-${i}` }))),
  )

const runningIds = () =>
  Object.values(useStrategyStore.getState().strategies)
    .filter((record) => record.progress.status === 'running')
    .map((record) => record.id)

beforeEach(() => {
  mocks.createEngine.mockReset()
  mocks.refreshStrategyUserTier.mockImplementation(() => Promise.resolve())
  useStrategyStore.setState({ strategies: {} })
})

it("aborts a Standard account's fourth concurrent start", async () => {
  useLighterStore.setState({ userTier: 'standard' })
  const { worker, post } = newWorker(true)

  await startMany(worker, 4)

  expect(runningIds()).toEqual(['chase-0', 'chase-1', 'chase-2'])
  expect(abortedEvents(post)).toEqual(['You can run at most 3 strategies on Standard Account.'])
})

it("aborts a Plus account's eleventh concurrent start", async () => {
  useLighterStore.setState({ userTier: 'plus' })
  const { worker, post } = newWorker(true)

  await startMany(worker, 11)

  expect(runningIds()).toHaveLength(10)
  expect(abortedEvents(post)).toEqual([
    'You can run at most 10 strategies at once. Stop one before starting another.',
  ])
})

it('resumes stored strategies above the limit', async () => {
  useLighterStore.setState({ userTier: 'standard' })
  for (let i = 0; i < 4; i++) {
    useStrategyStore.getState().upsert(freshStrategyRecord(startMessage({ id: `chase-${i}` })))
  }
  const { worker, post } = newWorker(true)

  await worker.resumeRunningStrategies()

  expect(mocks.createEngine).toHaveBeenCalledTimes(4)
  expect(runningIds()).toHaveLength(4)
  expect(abortedEvents(post)).toEqual([])
})

it('starts any number without the limit', async () => {
  useLighterStore.setState({ userTier: 'standard' })
  const { worker, post } = newWorker(false)

  await startMany(worker, 4)

  expect(runningIds()).toHaveLength(4)
  expect(abortedEvents(post)).toEqual([])
})

it('aborts a new start once resumed strategies fill the limit', async () => {
  useLighterStore.setState({ userTier: 'standard' })
  for (let i = 0; i < 3; i++) {
    useStrategyStore.getState().upsert(freshStrategyRecord(startMessage({ id: `chase-${i}` })))
  }
  const { worker, post } = newWorker(true)
  await worker.resumeRunningStrategies()

  await worker.start(startMessage({ id: 'chase-new' }))

  expect(runningIds()).toEqual(['chase-0', 'chase-1', 'chase-2'])
  expect(abortedEvents(post)).toEqual(['You can run at most 3 strategies on Standard Account.'])
})

it('starts again once a running strategy stops', async () => {
  useLighterStore.setState({ userTier: 'standard' })
  const { worker, post } = newWorker(true)
  await startMany(worker, 3)
  useStrategyStore
    .getState()
    .patchProgress('chase-1', { status: 'aborted', reason: 'Stopped by user' })

  await worker.start(startMessage({ id: 'chase-new' }))

  expect(runningIds()).toEqual(['chase-0', 'chase-2', 'chase-new'])
  expect(abortedEvents(post)).toEqual([])
})

it("does not count another account's running strategies", async () => {
  useLighterStore.setState({ userTier: 'standard' })
  for (let i = 0; i < 3; i++) {
    useStrategyStore
      .getState()
      .upsert(
        freshStrategyRecord(
          startMessage({ id: `other-${i}`, config: { ...config, accountIndex: 6 } }),
        ),
      )
  }
  const { worker, post } = newWorker(true)

  await worker.start(startMessage({ id: 'chase-new' }))

  expect(runningIds()).toContain('chase-new')
  expect(abortedEvents(post)).toEqual([])
})
