import { describe, expect, it } from 'vitest'

import { getUpDownCandleRange } from './upDownCandleRange'

describe('getUpDownCandleRange', () => {
  const event = { start_at: 900_000, end_at: 1_800_000 }

  it('ends with the event once it has started, in five-minute candles', () => {
    expect(getUpDownCandleRange(event, true, 3)).toEqual({
      startAt: 900_000,
      endAt: 1_800_000,
      domain: { from: 900, to: 1_500, step: 300 },
    })
  })

  it('ends with the window before an upcoming event', () => {
    expect(getUpDownCandleRange(event, false, 3)).toEqual({
      startAt: 0,
      endAt: 900_000,
      domain: { from: 0, to: 600, step: 300 },
    })
  })

  it('uses one candle per window of an event shorter than five minutes', () => {
    expect(getUpDownCandleRange({ start_at: 60_000, end_at: 120_000 }, true, 2)).toEqual({
      startAt: 0,
      endAt: 120_000,
      domain: { from: 0, to: 60, step: 60 },
    })
  })
})
