import { OrderPriceGuardError } from '../engine/errors'
import { assertOrderPriceNearIndex } from '../engine/planner'
import { WorkerMarketData } from './WorkerMarketData'
import { useWsSubStore } from '../..'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeClock } from '../engine/testUtils'
import type { StrategyWorkerConfig } from './strategyWorkerConfig'
import { WorkerWebsocket, makeIsWorkerPriceFeedLive } from './WorkerWebsocket'

const getOrCreateAuthToken = vi.hoisted(() => vi.fn())
const resetAuthToken = vi.hoisted(() => vi.fn())

vi.mock('../../transactions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../transactions')>()),
  getOrCreateAuthToken,
  resetAuthToken,
}))
vi.mock('./captureWorkerException', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./captureWorkerException')>()),
  captureWorkerException: vi.fn(),
}))

const config: StrategyWorkerConfig = {
  customServer: null,
  encoding: 'msgpack',
  env: 'local',
  restApiBase: 'https://example.test',
  wsApiBase: 'wss://example.test/stream',
  wsPingIntervalMs: 2500,
  wsPongTimeoutMs: 12000,
}

const fakeWs = {} as NonNullable<ReturnType<typeof useWsSubStore.getState>['ws']>

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

const fireUntil = (clock: FakeClock, at: number) => {
  for (let due = clock.nextDueAt(); due !== null && due <= at; ) {
    clock.fireNext()
    due = clock.nextDueAt()
  }
}

describe('WorkerWebsocket', () => {
  let clock: FakeClock
  let running: boolean
  let marketData: WorkerMarketData
  let websocket: WorkerWebsocket
  let onOpenFailed: ReturnType<typeof vi.fn<() => void>>
  const { actions } = useWsSubStore.getState()

  beforeEach(() => {
    vi.spyOn(actions, 'init').mockResolvedValue(undefined)
    vi.spyOn(actions, 'ping').mockImplementation(() => {})
    vi.spyOn(actions, 'forceClose').mockImplementation(() => useWsSubStore.setState({ ws: null }))
    useWsSubStore.setState({ ws: null, wsLoading: false, lastPingTime: null, lastPongTime: null })
    resetAuthToken.mockReset()
    onOpenFailed = vi.fn<() => void>()
    clock = new FakeClock()
    running = true
    marketData = new WorkerMarketData(clock)
    websocket = new WorkerWebsocket(
      marketData,
      clock,
      () => running,
      Promise.resolve(42),
      () => {},
      () => new Map(),
      config,
      onOpenFailed,
    )
    websocket.start()
  })

  afterEach(() => {
    websocket.stop()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('reconnects after an unexpected close while strategies run', async () => {
    websocket.connect()
    await settle()
    useWsSubStore.setState({ ws: fakeWs })
    fireUntil(clock, config.wsPingIntervalMs)
    expect(actions.init).toHaveBeenCalledTimes(1)
    marketData.applyPrice({
      marketId: 1,
      indexPrice: null,
      markPrice: 10,
      midPrice: 10,
      bestAskPrice: null,
      bestBidPrice: null,
    })
    useWsSubStore.setState({ ws: null })
    fireUntil(clock, 2 * config.wsPingIntervalMs)
    await settle()
    expect(actions.init).toHaveBeenCalledTimes(2)
    expect(marketData.hasPrice(1)).toBe(true)
  })

  it('authenticates the socket with the auth token of the authenticated account', async () => {
    getOrCreateAuthToken.mockResolvedValue({ token: 'token-42' })
    websocket.connect()
    await settle()
    const getAuthToken = vi.mocked(actions.init).mock.calls[0]?.[2]
    await expect(getAuthToken?.()).resolves.toEqual({ token: 'token-42' })
    expect(getOrCreateAuthToken).toHaveBeenCalledWith(42)
  })
})

describe('worker prices while the socket is down', () => {
  const ETH = {
    market_id: 0,
    size_decimals: 4,
    price_decimals: 2,
    min_base_amount: '0',
    min_quote_amount: '0',
    multiplier: '1',
    display_price_decimals: 2,
  }
  const price = {
    marketId: 0,
    indexPrice: 2_400,
    markPrice: 2_400,
    midPrice: 2_400,
    bestAskPrice: 2_401,
    bestBidPrice: 2_399,
  }
  let marketData: WorkerMarketData

  beforeEach(() => {
    marketData = new WorkerMarketData(new FakeClock(), makeIsWorkerPriceFeedLive(config))
    marketData.setMarket(ETH)
    useWsSubStore.setState({ ws: fakeWs, lastPingTime: 1, lastPongTime: 1 })
    marketData.applyPrice(price)
  })

  afterEach(() => {
    useWsSubStore.setState({ ws: null, lastPingTime: null, lastPongTime: null })
  })

  it('serves no price once the socket closed, so nothing is priced off the frozen index', () => {
    useWsSubStore.setState({ ws: null, lastPingTime: null, lastPongTime: null })

    expect(marketData.getIndexPrice(0)).toBeNull()
    expect(marketData.getMarkPrice(0)).toBeNull()
    expect(marketData.getBestAskPrice(0)).toBeNull()
    expect(marketData.hasPrice(0)).toBe(false)
    expect(() => assertOrderPriceNearIndex(marketData, 0, 264_000, 0)).toThrow(OrderPriceGuardError)
  })

  it('serves no price while the open socket has missed its pong', () => {
    useWsSubStore.setState({
      lastPingTime: config.wsPongTimeoutMs + 2,
      lastPongTime: 1,
    })

    expect(marketData.getIndexPrice(0)).toBeNull()
  })

  it('resolves a pending price wait once the socket is back, without a new price', async () => {
    const websocket = new WorkerWebsocket(
      marketData,
      new FakeClock(),
      () => true,
      new Promise<number>(() => {}),
      () => {},
      () => new Map(),
      config,
    )
    websocket.start()
    try {
      useWsSubStore.setState({
        ws: null,
        lastPingTime: null,
        lastPongTime: null,
      })
      let resolved = false
      void marketData.waitForPrice(0, new AbortController().signal).then(() => (resolved = true))
      useWsSubStore.setState({ ws: fakeWs, lastPingTime: 5, lastPongTime: 5 })
      await settle()

      expect(resolved).toBe(true)
    } finally {
      useWsSubStore.setState({ ws: null })
      websocket.stop()
    }
  })

  it('resolves a pending price wait once a late pong arrives, without a new price', async () => {
    const websocket = new WorkerWebsocket(
      marketData,
      new FakeClock(),
      () => true,
      new Promise<number>(() => {}),
      () => {},
      () => new Map(),
      config,
    )
    websocket.start()
    try {
      useWsSubStore.setState({
        lastPingTime: config.wsPongTimeoutMs + 2,
        lastPongTime: 1,
      })
      let resolved = false
      void marketData.waitForPrice(0, new AbortController().signal).then(() => (resolved = true))
      await settle()
      expect(resolved).toBe(false)

      useWsSubStore.setState({ lastPongTime: config.wsPongTimeoutMs + 3 })
      await settle()

      expect(resolved).toBe(true)
    } finally {
      useWsSubStore.setState({ ws: null })
      websocket.stop()
    }
  })
})
