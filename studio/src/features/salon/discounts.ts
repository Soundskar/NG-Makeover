/** Why a discount was given. The bill keeps these words; the database turns them into the code, for counting. */
export const DISCOUNT_NOTES = { regular: 'Regular client', offer: 'Offer', family: 'Friend or family', asked: 'Asked for less' } as const;
export type DiscountReason = keyof typeof DISCOUNT_NOTES | 'other';
export const DISCOUNT_REASONS = [...Object.keys(DISCOUNT_NOTES), 'other'] as DiscountReason[];
/** A reason from the list, or none if it was written in her own words. */
export const reasonOf = (note: string) => (Object.keys(DISCOUNT_NOTES) as (keyof typeof DISCOUNT_NOTES)[]).find((k) => DISCOUNT_NOTES[k] === note) ?? null;
