import type { Account, AggregatedTrade } from '../store/types'
import { upsertAggregatedTrades } from '../utils/restApiConversion'

const MAX_WS_AGGREGATED_TRADES = 200

export const reduceAccountAggregatedTrades = (
  account: Account | undefined,
  trades: AggregatedTrade[],
): Account => {
  const aggregatedTrades = upsertAggregatedTrades(account?.aggregatedTrades ?? {}, trades)

  const keys = Object.keys(aggregatedTrades)
  if (keys.length > MAX_WS_AGGREGATED_TRADES) {
    keys
      .sort(
        (a, b) =>
          Number(aggregatedTrades[b]!.last_trade_id) - Number(aggregatedTrades[a]!.last_trade_id),
      )
      .slice(MAX_WS_AGGREGATED_TRADES)
      .forEach((key) => delete aggregatedTrades[key])
  }

  return { ...account, aggregatedTrades }
}
