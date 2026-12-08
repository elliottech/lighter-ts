import { describe, expect, it } from 'vitest'
import { parseMaintenanceSchedule } from './maintenanceSchedule'

describe('parseMaintenanceSchedule', () => {
  it('reads the mainnet timer and page body', () => {
    expect(
      parseMaintenanceSchedule(
        {
          mainnet_maintenance_timer: '2026-11-06T10:00:00Z',
          mainnet_maintenance_scheduled_body: ' ',
          staging_maintenance_scheduled_body: 'on',
        },
        'mainnet',
      ),
    ).toEqual({ startsAt: Date.parse('2026-11-06T10:00:00Z'), inProgress: false })
  })

  it('reads the keys of the other environments', () => {
    const settings = {
      rh_mainnet_maintenance_timer: '2026-11-06T10:00:00Z',
      rh_mainnet_maintenance_scheduled_body: 'Down',
      testnet_maintenance_timer: '2026-11-07T10:00:00Z',
      testnet_maintenance_scheduled_body: '',
    }
    expect(parseMaintenanceSchedule(settings, 'robinhood-mainnet')).toEqual({
      startsAt: Date.parse('2026-11-06T10:00:00Z'),
      inProgress: true,
    })
    expect(parseMaintenanceSchedule(settings, 'testnet')).toEqual({
      startsAt: Date.parse('2026-11-07T10:00:00Z'),
      inProgress: false,
    })
  })
})
