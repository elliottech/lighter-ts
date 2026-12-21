import { beforeEach, expect, it, vi } from 'vitest'

import type { Clock, StrategyRecord } from '../engine/types'
import { ApiError, apis } from '../..'
import type { MaintenanceSchedule } from '../maintenanceSchedule'
import {
  DOWNTIME_START_GRACE_MS,
  HEARTBEAT_CLOSED_CODE,
  SUPPRESS_LEAD_MS,
  SUPPRESS_WINDOW_MS,
  StrategyHeartbeats,
} from './strategyHeartbeats'
import { useStrategyStore } from '../store/strategyStore'

const strategyApi = {
  strategyHeartbeat: vi.fn(),
  strategyHeartbeatPing: vi.fn(),
  strategyHeartbeatFinish: vi.fn(),
  strategyFinished: vi.fn(),
}

const timers: { fn: () => void; ms: number }[] = []
let now = 0
const clock: Clock = {
  now: () => now,
  setTimeout: (fn, ms) => timers.push({ fn, ms }),
  clearTimeout: (handle) => {
    timers[handle - 1] = { fn: () => {}, ms: -1 }
  },
}
const fireTimer = () => {
  const timer = timers.at(-1)
  timers.push({ fn: () => {}, ms: -1 })
  timer?.fn()
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const record = (id: string, heartbeatId?: string, accountIndex = 5) =>
  ({
    id,
    kind: 'advanced-twap',
    config: { accountIndex },
    progress: { status: 'running' },
    workingOrders: {},
    createdAt: 0,
    ...(heartbeatId ? { heartbeatId } : {}),
  }) as unknown as StrategyRecord

const heartbeatIdOf = (id: string) => useStrategyStore.getState().strategies[id]?.heartbeatId

beforeEach(() => {
  timers.length = 0
  now = 0
  vi.resetAllMocks()
  ;(apis as { strategyApi: unknown }).strategyApi = strategyApi
  strategyApi.strategyHeartbeat.mockResolvedValue({ heartbeat_id: 'hb-new', ping_interval_sec: 60 })
  strategyApi.strategyHeartbeatPing.mockResolvedValue({ code: 200 })
  strategyApi.strategyHeartbeatFinish.mockResolvedValue({ code: 200 })
  strategyApi.strategyFinished.mockResolvedValue({ code: 200 })
  useStrategyStore.setState({ strategies: {} })
})

it('creates one heartbeat per account and pings it every interval', async () => {
  useStrategyStore.setState({ strategies: { a: record('a'), b: record('b') } })
  const heartbeats = new StrategyHeartbeats(clock)

  heartbeats.start('a', 5)
  heartbeats.start('b', 5)
  await flush()

  expect(strategyApi.strategyHeartbeat).toHaveBeenCalledTimes(1)
  expect(strategyApi.strategyHeartbeat).toHaveBeenCalledWith({ account_index: 5 })
  expect(heartbeatIdOf('a')).toBe('hb-new')
  expect(heartbeatIdOf('b')).toBe('hb-new')
  expect(timers[0]?.ms).toBe(60_000)

  fireTimer()
  await flush()

  expect(strategyApi.strategyHeartbeatPing).toHaveBeenCalledTimes(1)
  expect(strategyApi.strategyHeartbeatPing).toHaveBeenCalledWith({
    account_index: 5,
    heartbeat_id: 'hb-new',
  })
  expect(strategyApi.strategyHeartbeat).toHaveBeenCalledTimes(1)
})

it('gives a strategy started later the running heartbeat', async () => {
  useStrategyStore.setState({ strategies: { a: record('a'), b: record('b') } })
  const heartbeats = new StrategyHeartbeats(clock)

  heartbeats.start('a', 5)
  await flush()
  heartbeats.start('b', 5)
  await flush()

  expect(strategyApi.strategyHeartbeat).toHaveBeenCalledTimes(1)
  expect(heartbeatIdOf('b')).toBe('hb-new')
})

it('keeps separate heartbeats for separate accounts', async () => {
  useStrategyStore.setState({ strategies: { a: record('a'), b: record('b', undefined, 6) } })
  const heartbeats = new StrategyHeartbeats(clock)

  heartbeats.start('a', 5)
  heartbeats.start('b', 6)
  await flush()

  expect(strategyApi.strategyHeartbeat).toHaveBeenCalledWith({ account_index: 5 })
  expect(strategyApi.strategyHeartbeat).toHaveBeenCalledWith({ account_index: 6 })
})

it('keeps the heartbeat stored by a previous worker and clears its suppression', async () => {
  now = 1_000_000_000
  useStrategyStore.setState({ strategies: { a: record('a', 'hb-old'), b: record('b', 'hb-old') } })
  const heartbeats = new StrategyHeartbeats(
    clock,
    vi.fn().mockResolvedValue({ startsAt: null, inProgress: false }),
  )

  heartbeats.start('a', 5)
  heartbeats.start('b', 5)
  await flush()

  expect(strategyApi.strategyHeartbeatPing).toHaveBeenCalledWith({
    account_index: 5,
    heartbeat_id: 'hb-old',
    suppress_until: now,
  })
  expect(strategyApi.strategyHeartbeat).not.toHaveBeenCalled()
  expect(strategyApi.strategyHeartbeatFinish).not.toHaveBeenCalled()
})

it("keeps a previous worker's suppression while the schedule is unknown", async () => {
  now = 1_000_000_000
  useStrategyStore.setState({ strategies: { a: record('a', 'hb-old') } })
  const heartbeats = new StrategyHeartbeats(clock, vi.fn().mockRejectedValue(new Error('network')))

  heartbeats.start('a', 5)
  await flush()

  expect(strategyApi.strategyHeartbeatPing).toHaveBeenCalledWith({
    account_index: 5,
    heartbeat_id: 'hb-old',
  })
})

it('closes the extra stored heartbeats of an account and keeps one', async () => {
  useStrategyStore.setState({ strategies: { a: record('a', 'hb-1'), b: record('b', 'hb-2') } })
  const heartbeats = new StrategyHeartbeats(clock)

  heartbeats.start('a', 5)
  heartbeats.start('b', 5)
  await flush()

  expect(strategyApi.strategyHeartbeatPing).toHaveBeenCalledWith({
    account_index: 5,
    heartbeat_id: 'hb-1',
  })
  expect(strategyApi.strategyHeartbeatFinish).toHaveBeenCalledWith({
    account_index: 5,
    heartbeat_id: 'hb-2',
  })
  expect(heartbeatIdOf('b')).toBe('hb-1')
})

it('opens a new heartbeat when the backend has closed the old one', async () => {
  useStrategyStore.setState({ strategies: { a: record('a', 'hb-old'), b: record('b', 'hb-old') } })
  strategyApi.strategyHeartbeatPing.mockRejectedValueOnce(
    new ApiError('heartbeat session is closed', HEARTBEAT_CLOSED_CODE),
  )

  const heartbeats = new StrategyHeartbeats(clock)
  heartbeats.start('a', 5)
  heartbeats.start('b', 5)
  await flush()

  expect(strategyApi.strategyHeartbeat).toHaveBeenCalledTimes(1)
  expect(heartbeatIdOf('a')).toBe('hb-new')
  expect(heartbeatIdOf('b')).toBe('hb-new')
})

it('keeps the old heartbeat on any other ping error', async () => {
  useStrategyStore.setState({ strategies: { a: record('a', 'hb-old') } })
  strategyApi.strategyHeartbeatPing.mockRejectedValueOnce(new Error('network'))

  new StrategyHeartbeats(clock).start('a', 5)
  await flush()

  expect(strategyApi.strategyHeartbeat).not.toHaveBeenCalled()
  expect(heartbeatIdOf('a')).toBe('hb-old')
})

it('retries a failed create on the next interval', async () => {
  useStrategyStore.setState({ strategies: { a: record('a') } })
  strategyApi.strategyHeartbeat.mockRejectedValueOnce(new Error('network'))

  new StrategyHeartbeats(clock).start('a', 5)
  await flush()
  expect(heartbeatIdOf('a')).toBeUndefined()

  fireTimer()
  await flush()
  expect(heartbeatIdOf('a')).toBe('hb-new')
})

it('closes the heartbeat only once the last strategy of the account ends', async () => {
  useStrategyStore.setState({ strategies: { a: record('a'), b: record('b') } })
  const heartbeats = new StrategyHeartbeats(clock)
  heartbeats.start('a', 5)
  heartbeats.start('b', 5)
  await flush()

  await heartbeats.finish('a', 5)
  expect(strategyApi.strategyHeartbeatFinish).not.toHaveBeenCalled()
  expect(heartbeatIdOf('a')).toBeUndefined()
  expect(heartbeatIdOf('b')).toBe('hb-new')

  useStrategyStore.setState((state) => ({
    strategies: {
      ...state.strategies,
      a: { ...state.strategies.a!, progress: { status: 'completed' } } as StrategyRecord,
    },
  }))
  await heartbeats.finish('b', 5)
  expect(strategyApi.strategyHeartbeatFinish).toHaveBeenCalledWith({
    account_index: 5,
    heartbeat_id: 'hb-new',
  })
  expect(heartbeatIdOf('b')).toBeUndefined()

  const pingsBefore = strategyApi.strategyHeartbeatPing.mock.calls.length
  fireTimer()
  await flush()
  expect(strategyApi.strategyHeartbeatPing).toHaveBeenCalledTimes(pingsBefore)
})

it('closes a heartbeat a previous worker left when its last strategy is stopped', async () => {
  useStrategyStore.setState({ strategies: { a: record('a', 'hb-old') } })

  await new StrategyHeartbeats(clock).finish('a', 5)

  expect(strategyApi.strategyHeartbeatFinish).toHaveBeenCalledWith({
    account_index: 5,
    heartbeat_id: 'hb-old',
  })
  expect(heartbeatIdOf('a')).toBeUndefined()
})

it('leaves a stored heartbeat open while another strategy of the account still runs', async () => {
  useStrategyStore.setState({ strategies: { a: record('a', 'hb-old'), b: record('b', 'hb-old') } })

  await new StrategyHeartbeats(clock).finish('a', 5)

  expect(strategyApi.strategyHeartbeatFinish).not.toHaveBeenCalled()
  expect(heartbeatIdOf('b')).toBe('hb-old')
})

it('closes a heartbeat created after its last strategy ended', async () => {
  useStrategyStore.setState({ strategies: { a: record('a') } })
  let resolveCreate: (value: unknown) => void = () => {}
  strategyApi.strategyHeartbeat.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveCreate = resolve
    }),
  )
  const heartbeats = new StrategyHeartbeats(clock)
  heartbeats.start('a', 5)
  await flush()

  const finished = heartbeats.finish('a', 5)
  resolveCreate({ heartbeat_id: 'hb-late', ping_interval_sec: 60 })
  await finished

  expect(strategyApi.strategyHeartbeatFinish).toHaveBeenCalledWith({
    account_index: 5,
    heartbeat_id: 'hb-late',
  })
})

it('sends the finished push with the strategy label and outcome', async () => {
  const heartbeats = new StrategyHeartbeats(clock)

  await heartbeats.notifyFinished(record('a'), false)
  await heartbeats.notifyFinished({ ...record('b'), kind: 'chase-limit' }, true)
  await heartbeats.notifyFinished({ ...record('c'), kind: 'burst' }, false)

  expect(strategyApi.strategyFinished).toHaveBeenNthCalledWith(1, {
    account_index: 5,
    strategy_id: 'a',
    strategy_type: 'TWAP',
    aborted: false,
  })
  expect(strategyApi.strategyFinished).toHaveBeenNthCalledWith(2, {
    account_index: 5,
    strategy_id: 'b',
    strategy_type: 'Chase Limit',
    aborted: true,
  })
  expect(strategyApi.strategyFinished).toHaveBeenNthCalledWith(3, {
    account_index: 5,
    strategy_id: 'c',
    strategy_type: 'Burst',
    aborted: false,
  })
})

it('retries the finished push only after a network error', async () => {
  strategyApi.strategyFinished.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  const heartbeats = new StrategyHeartbeats(clock)

  const notified = heartbeats.notifyFinished(record('a'), false)
  await flush()
  expect(timers.at(-1)?.ms).toBe(5_000)
  fireTimer()
  await notified
  expect(strategyApi.strategyFinished).toHaveBeenCalledTimes(2)

  strategyApi.strategyFinished.mockRejectedValueOnce(new ApiError('rate limited', 68003))
  await heartbeats.notifyFinished(record('b'), false)
  expect(strategyApi.strategyFinished).toHaveBeenCalledTimes(3)
})

it('retries closing the heartbeat after a network error, so no Interrupted push follows', async () => {
  useStrategyStore.setState({ strategies: { a: record('a', 'hb-1') } })
  const heartbeats = new StrategyHeartbeats(clock)
  heartbeats.start('a', 5)
  await flush()
  strategyApi.strategyHeartbeatFinish.mockRejectedValueOnce(new TypeError('Failed to fetch'))

  const finished = heartbeats.finish('a', 5)
  await flush()
  fireTimer()
  await finished

  expect(strategyApi.strategyHeartbeatFinish).toHaveBeenCalledTimes(2)
  expect(strategyApi.strategyHeartbeatFinish).toHaveBeenLastCalledWith({
    account_index: 5,
    heartbeat_id: 'hb-1',
  })
})

const startWithSchedule = async (schedule: MaintenanceSchedule) => {
  useStrategyStore.setState({ strategies: { a: record('a', 'hb-1') } })
  const fetchSchedule = vi.fn().mockResolvedValue(schedule)
  const heartbeats = new StrategyHeartbeats(clock, fetchSchedule)
  heartbeats.start('a', 5)
  await flush()
  return { heartbeats, fetchSchedule }
}

const lastPing = () =>
  strategyApi.strategyHeartbeatPing.mock.calls.at(-1)?.[0] as Record<string, unknown> | undefined

it('pings without suppression while no downtime is near', async () => {
  now = 1_000_000_000
  await startWithSchedule({ startsAt: now + SUPPRESS_LEAD_MS + 1, inProgress: false })
  fireTimer()
  await flush()

  expect(lastPing()).toEqual({ account_index: 5, heartbeat_id: 'hb-1' })
})

it('suppresses the push from shortly before an announced downtime', async () => {
  now = 1_000_000_000
  const startsAt = now + SUPPRESS_LEAD_MS
  await startWithSchedule({ startsAt, inProgress: false })

  expect(lastPing()).toEqual({
    account_index: 5,
    heartbeat_id: 'hb-1',
    suppress_until: startsAt + SUPPRESS_WINDOW_MS,
  })
})

it('suppresses the push of a heartbeat opened shortly before an announced downtime', async () => {
  now = 1_000_000_000
  const startsAt = now + 60_000
  useStrategyStore.setState({ strategies: { a: record('a') } })
  const heartbeats = new StrategyHeartbeats(
    clock,
    vi.fn().mockResolvedValue({ startsAt, inProgress: false }),
  )

  heartbeats.start('a', 5)
  await flush()

  expect(lastPing()).toEqual({
    account_index: 5,
    heartbeat_id: 'hb-new',
    suppress_until: startsAt + SUPPRESS_WINDOW_MS,
  })
})

it('keeps suppressing when the maintenance page comes on after the announced start', async () => {
  now = 1_000_000_000
  await startWithSchedule({ startsAt: now - DOWNTIME_START_GRACE_MS + 1, inProgress: false })

  expect(lastPing()?.suppress_until).toBe(now - DOWNTIME_START_GRACE_MS + 1 + SUPPRESS_WINDOW_MS)
})

it('suppresses the push while the maintenance page is on', async () => {
  now = 1_000_000_000
  await startWithSchedule({ startsAt: now - 60_000, inProgress: true })

  expect(lastPing()?.suppress_until).toBe(now + SUPPRESS_WINDOW_MS)
})

it('clears its suppression once the downtime is over', async () => {
  now = 1_000_000_000
  const startsAt = now + 60_000
  const { fetchSchedule } = await startWithSchedule({ startsAt, inProgress: false })
  fetchSchedule.mockResolvedValue({ startsAt, inProgress: false })

  now = startsAt + 6 * 60_000
  fireTimer()
  await flush()
  expect(fetchSchedule).toHaveBeenCalledTimes(2)
  expect(lastPing()?.suppress_until).toBe(now)

  fireTimer()
  await flush()
  expect(lastPing()).toEqual({ account_index: 5, heartbeat_id: 'hb-1' })
})
