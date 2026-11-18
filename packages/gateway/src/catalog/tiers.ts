export const TIERS = ['free', 'cheapest', 'fast-cheap', 'fast-smart', 'smartest'] as const
export type Tier = (typeof TIERS)[number]
