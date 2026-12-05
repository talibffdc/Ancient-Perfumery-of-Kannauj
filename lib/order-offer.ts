import { getDiwaliPrice } from './diwali-offer'

export const ONLINE_PAYMENT_SAVING = 49
export const FREE_GIFT_THRESHOLD = 3149
export const FREE_GIFT_NAME = '2 ml Natural Pure Zafrani Rose Oudh'
export const COUPON_CODE = 'KANNAUJATTAR10'
export const COUPON_DISCOUNT_PERCENT = 10
export const MULTI_PRODUCT_COUPON_CODE = 'KANNAUJATTARHOUSE'
export const MULTI_PRODUCT_DISCOUNT_PERCENT = 20
export const MULTI_PRODUCT_MINIMUM_QUANTITY = 2
export const PREPAID_TESTER_NAME = 'Complimentary fragrance tester'

export type CouponOrderItem = {
  unitPrice: number
  quantity: number
  eligibleForMultiProductOffer: boolean
}

export type CouponApplication =
  | { status: 'none'; discount: 0 }
  | { status: 'invalid'; code: string; discount: 0; message: string }
  | {
      status: 'ineligible'
      code: string
      discount: 0
      eligibleQuantity: number
      message: string
    }
  | { status: 'applied'; code: string; discount: number; percent: number }

type CartPriceItem = {
  variant: { price: number }
  quantity: number
  customBrief?: unknown
}

export function getCartUnitPrice(item: CartPriceItem) {
  return item.customBrief ? item.variant.price : getDiwaliPrice(item.variant.price)
}

export function getCartSubtotal(items: readonly CartPriceItem[]) {
  return items.reduce((total, item) => total + getCartUnitPrice(item) * item.quantity, 0)
}

export function qualifiesForFreeGift(subtotal: number) {
  return subtotal >= FREE_GIFT_THRESHOLD
}

export function getCouponApplication(
  items: readonly CouponOrderItem[],
  couponCode?: string
): CouponApplication {
  const code = couponCode?.trim().toUpperCase() ?? ''
  if (!code) return { status: 'none', discount: 0 }

  const subtotal = items.reduce((total, item) => total + item.unitPrice * item.quantity, 0)
  if (code === COUPON_CODE) {
    return {
      status: 'applied',
      code: COUPON_CODE,
      discount: Math.round(subtotal * COUPON_DISCOUNT_PERCENT / 100),
      percent: COUPON_DISCOUNT_PERCENT,
    }
  }

  if (code !== MULTI_PRODUCT_COUPON_CODE) {
    return { status: 'invalid', code, discount: 0, message: 'That coupon code is not valid.' }
  }

  const eligibleItems = items.filter((item) => item.eligibleForMultiProductOffer)
  const eligibleQuantity = eligibleItems.reduce((total, item) => total + item.quantity, 0)
  if (eligibleQuantity < MULTI_PRODUCT_MINIMUM_QUANTITY) {
    const additionalQuantity = MULTI_PRODUCT_MINIMUM_QUANTITY - eligibleQuantity
    const requirement = additionalQuantity === 1
      ? 'Add one more eligible product'
      : `Add ${additionalQuantity} eligible products`
    return {
      status: 'ineligible',
      code: MULTI_PRODUCT_COUPON_CODE,
      discount: 0,
      eligibleQuantity,
      message: `${requirement} to use ${MULTI_PRODUCT_COUPON_CODE}. Custom-made fragrances are excluded.`,
    }
  }

  const eligibleSubtotal = eligibleItems.reduce(
    (total, item) => total + item.unitPrice * item.quantity,
    0
  )
  return {
    status: 'applied',
    code: MULTI_PRODUCT_COUPON_CODE,
    discount: Math.round(eligibleSubtotal * MULTI_PRODUCT_DISCOUNT_PERCENT / 100),
    percent: MULTI_PRODUCT_DISCOUNT_PERCENT,
  }
}
