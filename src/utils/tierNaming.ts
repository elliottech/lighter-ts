export type TierNaming = 'premium' | 'advanced'

export const getTierNamingArm = (_l1Address: string): TierNaming => 'advanced'

export const normalizeApiTierName = (name: string): string => {
  if (name === 'advanced') return 'premium'
  if (name.startsWith('advanced_')) return `premium_${name.slice('advanced_'.length)}`
  return name
}
