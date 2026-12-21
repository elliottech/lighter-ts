import type { Clock, StrategyKind, StrategyRecord } from '../engine/types'
import { ApiError, apis } from '../..'
import type { MaintenanceSchedule } from '../maintenanceSchedule'
import { useStrategyStore } from '../store/strategyStore'

export const HEARTBEAT_CLOSED_CODE = 68001
const DEFAULT_PING_INTERVAL_MS = 60_000
const NETWORK_ATTEMPTS = 3
const NETWORK_RETRY_MS = 5_000
const SCHEDULE_REFRESH_MS = 5 * 60_000
/** Pings this long before an announced downtime start already suppress the push. */
export const SUPPRESS_LEAD_MS = 10 * 60_000
/** How long after a downtime starts a silent worker is still not reported. */
export const SUPPRESS_WINDOW_MS = 60 * 60_000
/** How long past its announced start a downtime may begin before it counts as cancelled. */
export const DOWNTIME_START_GRACE_MS = 5 * 60_000

const STRATEGY_PUSH_LABELS: Record<StrategyKind, string> = {
  'advanced-twap': 'TWAP',
  burst: 'Burst',
  'chase-limit': 'Chase Limit',
  iceberg: 'Iceberg',
}

const hasResponse = (error: unknown): boolean =>
  error instanceof ApiError ||
  (error as { response?: unknown } | null)?.response instanceof Response

const isHeartbeatClosed = async (error: unknown): Promise<boolean> => {
  if (error instanceof ApiError) return error.code === HEARTBEAT_CLOSED_CODE
  const response = (error as { response?: unknown } | null)?.response
  if (!(response instanceof Response)) return false
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { code?: number } | null
  return body?.code === HEARTBEAT_CLOSED_CODE
}

const runningRecordsOf = (accountIndex: number, exceptId?: string): StrategyRecord[] =>
  Object.values(useStrategyStore.getState().strategies).filter(
    (record) =>
      record.id !== exceptId &&
      record.config.accountIndex === accountIndex &&
      record.progress.status === 'running',
  )

/**
 * Keeps one backend heartbeat session alive per account while any of its
 * strategies runs in this worker, so a dead worker sends one "Strategy
 * Interrupted" push. Every running record of the account stores the id, so a
 * reload keeps pinging the same session. Failures never affect a strategy.
 */
export class StrategyHeartbeats {
  /** accountIndex -> ids of the strategies running in this worker. */
  private readonly accounts = new Map<number, Set<string>>()
  private readonly heartbeatIds = new Map<number, string>()
  private readonly inFlight = new Map<number, Promise<void>>()
  /** Accounts whose session holds a `suppress_until` this worker sent and has not cleared. */
  private readonly unclearedSuppress = new Set<number>()
  private pingIntervalMs = DEFAULT_PING_INTERVAL_MS
  private timer: number | null = null
  private schedule_: MaintenanceSchedule | null = null
  private scheduleFetchedAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly clock: Clock,
    private readonly fetchSchedule?: () => Promise<MaintenanceSchedule>,
  ) {}

  start(id: string, accountIndex: number): void {
    const strategyIds = this.accounts.get(accountIndex)
    if (strategyIds) {
      strategyIds.add(id)
      const heartbeatId = this.heartbeatIds.get(accountIndex)
      if (heartbeatId) useStrategyStore.getState().setHeartbeatId(id, heartbeatId)
      return
    }
    this.accounts.set(accountIndex, new Set([id]))
    void this.beat(accountIndex)
    this.schedule()
  }

  /** Closes the account's session once its last running strategy has ended. */
  async finish(id: string, accountIndex: number): Promise<void> {
    const store = useStrategyStore.getState()
    const heartbeatId = this.heartbeatIds.get(accountIndex) ?? store.strategies[id]?.heartbeatId
    store.setHeartbeatId(id, undefined)
    const strategyIds = this.accounts.get(accountIndex)
    strategyIds?.delete(id)
    if (strategyIds?.size || runningRecordsOf(accountIndex, id).length > 0) return
    this.accounts.delete(accountIndex)
    this.unclearedSuppress.delete(accountIndex)
    if (this.accounts.size === 0) this.clearTimer()
    await this.inFlight.get(accountIndex)
    const latestId = this.heartbeatIds.get(accountIndex) ?? heartbeatId
    this.heartbeatIds.delete(accountIndex)
    if (latestId) await this.finishQuietly(accountIndex, latestId)
  }

  /** Sends the strategy's own completed or aborted push. Never throws. */
  notifyFinished(record: StrategyRecord, aborted: boolean): Promise<void> {
    return this.retryingNetworkErrors(() =>
      apis.strategyApi.strategyFinished({
        account_index: record.config.accountIndex,
        strategy_id: record.id,
        strategy_type: STRATEGY_PUSH_LABELS[record.kind],
        aborted,
      }),
    )
  }

  /** Never throws. */
  private async retryingNetworkErrors(request: () => Promise<unknown>): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await request()
        return
      } catch (error) {
        if (attempt >= NETWORK_ATTEMPTS || hasResponse(error)) return
        await new Promise<void>((resolve) => this.clock.setTimeout(resolve, NETWORK_RETRY_MS))
      }
    }
  }

  private finishQuietly(accountIndex: number, heartbeatId: string): Promise<void> {
    return this.retryingNetworkErrors(() =>
      apis.strategyApi.strategyHeartbeatFinish({
        account_index: accountIndex,
        heartbeat_id: heartbeatId,
      }),
    )
  }

  private async refreshSchedule(): Promise<void> {
    const now = this.clock.now()
    if (!this.fetchSchedule || now - this.scheduleFetchedAt < SCHEDULE_REFRESH_MS) return
    this.scheduleFetchedAt = now
    this.schedule_ = await this.fetchSchedule().catch(() => this.schedule_)
  }

  /** The end of the push suppression for a planned downtime, null when none is due. */
  private downtimeSuppressUntil(now: number): number | null {
    const schedule = this.schedule_
    if (!schedule) return null
    if (schedule.inProgress) return now + SUPPRESS_WINDOW_MS
    const { startsAt } = schedule
    if (
      startsAt === null ||
      now < startsAt - SUPPRESS_LEAD_MS ||
      now >= startsAt + DOWNTIME_START_GRACE_MS
    ) {
      return null
    }
    return startsAt + SUPPRESS_WINDOW_MS
  }

  private schedule(): void {
    if (this.timer !== null || this.accounts.size === 0) return
    this.timer = this.clock.setTimeout(() => {
      this.timer = null
      for (const accountIndex of this.accounts.keys()) void this.beat(accountIndex)
      this.schedule()
    }, this.pingIntervalMs)
  }

  private clearTimer(): void {
    if (this.timer === null) return
    this.clock.clearTimeout(this.timer)
    this.timer = null
  }

  private beat(accountIndex: number): Promise<void> {
    const pending = this.inFlight.get(accountIndex)
    if (pending) return pending
    const beat = this.pingOrCreate(accountIndex)
      .catch(() => {})
      .finally(() => this.inFlight.delete(accountIndex))
    this.inFlight.set(accountIndex, beat)
    return beat
  }

  /** Adopts the id a previous worker stored and closes any other open one. */
  private adoptStoredHeartbeat(accountIndex: number): string | undefined {
    const stored = new Set(
      runningRecordsOf(accountIndex).flatMap((record) =>
        record.heartbeatId ? [record.heartbeatId] : [],
      ),
    )
    const [adopted, ...strays] = stored
    for (const stray of strays) void this.finishQuietly(accountIndex, stray)
    if (adopted) {
      this.setHeartbeatId(accountIndex, adopted)
      // The previous worker may have left a suppression on it.
      this.unclearedSuppress.add(accountIndex)
    }
    return adopted
  }

  private setHeartbeatId(accountIndex: number, heartbeatId: string): void {
    this.heartbeatIds.set(accountIndex, heartbeatId)
    const store = useStrategyStore.getState()
    for (const id of this.accounts.get(accountIndex) ?? []) store.setHeartbeatId(id, heartbeatId)
  }

  private async ping(accountIndex: number, heartbeatId: string): Promise<void> {
    const now = this.clock.now()
    const suppressUntil =
      this.downtimeSuppressUntil(now) ??
      (this.unclearedSuppress.has(accountIndex) && this.schedule_ !== null ? now : null)
    await apis.strategyApi.strategyHeartbeatPing({
      account_index: accountIndex,
      heartbeat_id: heartbeatId,
      ...(suppressUntil === null ? {} : { suppress_until: suppressUntil }),
    })
    if (suppressUntil === now) this.unclearedSuppress.delete(accountIndex)
    else if (suppressUntil !== null) this.unclearedSuppress.add(accountIndex)
  }

  private async pingOrCreate(accountIndex: number): Promise<void> {
    if (!this.accounts.has(accountIndex)) return
    await this.refreshSchedule()
    if (!this.accounts.has(accountIndex)) return
    const heartbeatId =
      this.heartbeatIds.get(accountIndex) ?? this.adoptStoredHeartbeat(accountIndex)
    if (heartbeatId) {
      try {
        await this.ping(accountIndex, heartbeatId)
        return
      } catch (error) {
        if (!(await isHeartbeatClosed(error))) throw error
      }
    }
    const created = await apis.strategyApi.strategyHeartbeat({ account_index: accountIndex })
    if (!this.accounts.has(accountIndex)) {
      await this.finishQuietly(accountIndex, created.heartbeat_id)
      return
    }
    this.setHeartbeatId(accountIndex, created.heartbeat_id)
    this.unclearedSuppress.delete(accountIndex)
    if (created.ping_interval_sec > 0) this.pingIntervalMs = created.ping_interval_sec * 1000
    if (this.downtimeSuppressUntil(this.clock.now()) !== null) {
      await this.ping(accountIndex, created.heartbeat_id)
    }
  }
}
