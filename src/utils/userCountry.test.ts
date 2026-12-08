import { afterEach, describe, expect, it, vi } from 'vitest'

import { restApiConfig } from '../lib/restApiConfig'
import { fetchUserCountry } from './userCountry'

const respond = (status: number, body: unknown) =>
  vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })))

describe('fetchUserCountry', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    restApiConfig.base = null
  })

  it('reads the country from the REST base /location', async () => {
    restApiConfig.base = 'https://api.example'
    const fetchMock = respond(200, { country: 'kr' })
    vi.stubGlobal('fetch', fetchMock)
    expect(await fetchUserCountry()).toBe('KR')
    expect(fetchMock).toHaveBeenCalledWith('https://api.example/location')
  })
})
