import type { Order } from '../store/types'
import type { IntegratorFees } from '../types/order'

const toFeeTicks = (value: string | undefined): number => {
  const ticks = Number(value ?? 0)
  return Number.isSafeInteger(ticks) && ticks > 0 ? ticks : 0
}

export const getOrderIntegratorFees = (
  order: Pick<
    Order,
    'integrator_fee_collector_index' | 'integrator_taker_fee' | 'integrator_maker_fee'
  >,
): IntegratorFees | undefined => {
  const accountIndex = Number(order.integrator_fee_collector_index ?? 0)
  if (!Number.isSafeInteger(accountIndex) || accountIndex <= 0) return undefined
  return {
    accountIndex,
    takerFee: toFeeTicks(order.integrator_taker_fee),
    makerFee: toFeeTicks(order.integrator_maker_fee),
  }
}
