import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { apis } from '../lib/apis'
import { keepRefreshingAccounts } from './keepRefreshingAccounts'

const mocks = vi.hoisted(() => ({
  waits: [] as number[],
  account: vi.fn<() => Promise<{ accounts: { index: number }[] }>>(),
}))

vi.mock('../hooks/useAccountsQuery', () => ({
  computeAccountsQueryData: (data: unknown) => ({ computed: data }),
}))
vi.mock('./common', () => ({
  wait: (duration: number) => {
    mocks.waits.push(duration)
    return Promise.resolve()
  },
}))

const hasNewAccount = ({ accounts }: { accounts: { index: number }[] }) =>
  accounts.some(({ index }) => index === 2)

let client: QueryClient

beforeEach(() => {
  vi.clearAllMocks()
  mocks.waits = []
  apis.accountApi = { account: mocks.account } as never
  client = new QueryClient()
  client.setQueryData(['account', 'address'], 'stale')
})

afterEach(() => {
  apis.accountApi = null!
})

test('stops once the accounts are removed, e.g. on logout', async () => {
  mocks.account.mockImplementationOnce(() => {
    client.removeQueries({ queryKey: ['account'], exact: false })
    return Promise.resolve({ accounts: [{ index: 1 }, { index: 2 }] })
  })

  await keepRefreshingAccounts(client, 'address', hasNewAccount)

  expect(mocks.account).toHaveBeenCalledTimes(1)
  expect(client.getQueryData(['account', 'address'])).toBeUndefined()
})
