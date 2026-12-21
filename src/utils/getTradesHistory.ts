import type { AggregatedTradesRequest, TradesRequest } from 'zklighter-perps/apis/OrderApi'

import { apis } from '../lib/apis'
import { convertAggregatedTrade, convertTrade } from './restApiConversion'

export type PageParam = { cursor: string | undefined } | undefined

export const getTradesHistory = async (params: TradesRequest, pageParam?: PageParam) => {
  return apis.orderApi
    .trades({ ...params, cursor: pageParam?.cursor })
    .then(({ trades, ...rest }) => ({
      ...rest,
      trades: trades.map(convertTrade),
    }))
}

export const getAggregatedTradesHistory = async (
  params: AggregatedTradesRequest,
  pageParam?: PageParam,
) =>
  apis.orderApi
    .aggregatedTrades({ ...params, cursor: pageParam?.cursor })
    .then(({ trades, ...rest }) => ({
      ...rest,
      trades: trades.map(convertAggregatedTrade),
    }))

export const getTradesHistoryNextPageParam = (lastPage: { next_cursor?: string }): PageParam =>
  lastPage.next_cursor ? { cursor: lastPage.next_cursor } : undefined
