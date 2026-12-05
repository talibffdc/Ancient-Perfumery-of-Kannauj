import { Resend } from 'resend'
import { after } from 'next/server'
import { z } from 'zod'

import { shopCatalog } from '@/lib/shop-catalog'
import { getDiwaliPrice } from '@/lib/diwali-offer'
import { getRazorpayPayment, verifyRazorpaySignature } from '@/lib/razorpay'
import {
  FREE_GIFT_NAME,
  getCouponApplication,
  PREPAID_TESTER_NAME,
  qualifiesForFreeGift,
} from '@/lib/order-offer'
import {
  CUSTOM_FRAGRANCE_SLUG,
  customFragranceFamilies,
  customFragranceIntensities,
  customFragranceNotes,
  customFragranceOccasions,
  customFragranceProduct,
  type CustomFragranceBrief,
} from '@/lib/custom-fragrance'

const customFragranceBriefSchema = z.object({
  description: z.string().trim().min(10).max(1000),
  topNotes: z.array(z.enum(customFragranceNotes)).max(3),
  middleNotes: z.array(z.enum(customFragranceNotes)).max(3),
  baseNotes: z.array(z.enum(customFragranceNotes)).max(3),
  fragranceFamilies: z.array(z.enum(customFragranceFamilies)).max(3),
  intensity: z.enum(customFragranceIntensities).optional(),
  occasion: z.enum(customFragranceOccasions).optional(),
  avoid: z.string().max(300).optional(),
  instructions: z.string().max(500).optional(),
})

const orderRequestSchema = z.object({
  idempotencyKey: z.string().uuid(),
  couponCode: z.string().max(40).optional(),
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().min(8).max(20).regex(/^[0-9+() -]+$/),
  address: z.string().trim().min(5).max(500),
  city: z.string().trim().min(2).max(100),
  region: z.string().trim().min(2).max(100),
  postalCode: z.string().trim().regex(/^\d{6}$/),
  country: z.string().trim().min(2).max(80),
  paymentMethod: z.enum(['COD', 'ONLINE']),
  razorpayOrderId: z.string().min(1).max(100).optional(),
  razorpayPaymentId: z.string().min(1).max(100).optional(),
  razorpaySignature: z.string().length(64).optional(),
  items: z.array(z.object({
    productSlug: z.string().min(1).max(80),
    variantId: z.string().min(1).max(80),
    quantity: z.number().int().min(1).max(10),
    customBrief: customFragranceBriefSchema.optional(),
  })).min(1).max(30),
  website: z.string().max(0).optional(),
})

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }
    return entities[character]
  })
}

function formatRupees(amount: number) {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount)
}

type ConfirmedOrder = {
  orderId: string
  customer: {
    name: string
    email: string
    phone: string
    address: string
    city: string
    region: string
    postalCode: string
    country: string
  }
  items: Array<{
    productName: string
    variantName: string
    size: string
    quantity: number
    lineTotal: number
    customBrief?: CustomFragranceBrief
  }>
  subtotal: number
  couponCode?: string
  couponDiscount: number
  shippingFee: number
  codFee: number
  total: number
  paymentMethod: string
  paymentStatus: string
}

async function sendOrderNotification(
  order: ConfirmedOrder,
  recipient: string,
  sender: string,
  resendApiKey: string
) {
  const customBriefHtml = (brief: CustomFragranceBrief) => `
    <div style="margin:12px 0;padding:12px;border-left:2px solid #8b6f47;background:#faf8f5">
      <strong>Custom fragrance brief · perfumer review</strong>
      <p><strong>Description:</strong><br>${escapeHtml(brief.description)}</p>
      <p><strong>Top:</strong> ${escapeHtml(brief.topNotes.join(', ') || 'No preference')}<br>
      <strong>Middle:</strong> ${escapeHtml(brief.middleNotes.join(', ') || 'No preference')}<br>
      <strong>Base:</strong> ${escapeHtml(brief.baseNotes.join(', ') || 'No preference')}</p>
      <p><strong>Families:</strong> ${escapeHtml(brief.fragranceFamilies.join(', ') || 'No preference')}<br>
      <strong>Intensity:</strong> ${escapeHtml(brief.intensity ?? 'No preference')}<br>
      <strong>Occasion:</strong> ${escapeHtml(brief.occasion ?? 'No preference')}<br>
      <strong>Avoid:</strong> ${escapeHtml(brief.avoid || 'Nothing specified')}<br>
      <strong>Additional instructions:</strong> ${escapeHtml(brief.instructions || 'None')}</p>
    </div>
  `
  const itemsHtml = order.items.map((item) => `
    <tr>
      <td style="padding:10px;border-bottom:1px solid #e5e5e5">${escapeHtml(item.productName)} · ${escapeHtml(item.variantName)} (${escapeHtml(item.size)})${item.customBrief ? customBriefHtml(item.customBrief) : ''}</td>
      <td style="padding:10px;border-bottom:1px solid #e5e5e5;text-align:center">${item.quantity}</td>
      <td style="padding:10px;border-bottom:1px solid #e5e5e5;text-align:right">${formatRupees(item.lineTotal)}</td>
    </tr>
  `).join('')

  try {
    const resend = new Resend(resendApiKey)
    const emailResult = await resend.emails.send({
      from: sender,
      to: recipient,
      replyTo: order.customer.email,
      subject: `New ${order.paymentMethod} order ${order.orderId}`,
      html: `
        <div style="font-family:Arial,sans-serif;line-height:1.6;color:#27231f;max-width:720px">
          <h1 style="font-family:Georgia,serif;font-weight:400">New ${escapeHtml(order.paymentMethod)} Order</h1>
          <p><strong>Order reference:</strong> ${order.orderId}<br><strong>Payment status:</strong> ${escapeHtml(order.paymentStatus)}<br><strong>Order status:</strong> New</p>
          <h2>Customer</h2>
          <p>${escapeHtml(order.customer.name)}<br><a href="mailto:${escapeHtml(order.customer.email)}">${escapeHtml(order.customer.email)}</a><br>${escapeHtml(order.customer.phone)}</p>
          <p>${escapeHtml(order.customer.address)}<br>${escapeHtml(order.customer.city)}, ${escapeHtml(order.customer.region)} ${escapeHtml(order.customer.postalCode)}<br>${escapeHtml(order.customer.country)}</p>
          <h2>Items</h2>
          <table style="width:100%;border-collapse:collapse">
            <thead><tr><th style="text-align:left;padding:10px">Product</th><th>Qty</th><th style="text-align:right">Amount</th></tr></thead>
            <tbody>${itemsHtml}</tbody>
          </table>
          <p style="text-align:right">
            Items: ${formatRupees(order.subtotal)}<br>
            ${order.couponDiscount > 0 ? `${escapeHtml(order.couponCode ?? 'Coupon')}: −${formatRupees(order.couponDiscount)}<br>` : ''}
            Shipping: ${order.shippingFee === 0 ? 'Free' : formatRupees(order.shippingFee)}<br>
            COD fee: ${formatRupees(order.codFee)}<br>
            <strong>${order.paymentMethod === 'Cash on Delivery' ? 'Collect on delivery' : 'Paid total'}: ${formatRupees(order.total)}</strong>
          </p>
          <hr>
          <p><strong>Dispatch:</strong> Pending · Update order status, courier, and tracking in the Orders sheet.</p>
        </div>
      `,
    })

    if (emailResult.error) {
      console.error('Order notification email failed:', emailResult.error)
    } else {
      console.info('Order notification email accepted by Resend:', emailResult.data?.id)
    }
  } catch (error) {
    console.error('Order notification email failed:', error)
  }
}

export async function POST(request: Request) {
  const sheetsUrl = process.env.GOOGLE_SHEETS_ORDERS_URL
  const sheetsSecret = process.env.GOOGLE_SHEETS_ORDERS_SECRET
  const resendApiKey = process.env.RESEND_API_KEY_ORDERS ?? process.env.RESEND_API_KEY

  if (!sheetsUrl || !sheetsSecret) {
    console.error('Order configuration is incomplete.')
    return Response.json(
      { error: 'Order placement is temporarily unavailable. Please contact us directly.' },
      { status: 503 }
    )
  }

  let requestBody: unknown
  try {
    requestBody = await request.json()
  } catch {
    return Response.json({ error: 'Invalid order request.' }, { status: 400 })
  }

  const parsed = orderRequestSchema.safeParse(requestBody)
  if (!parsed.success) {
    return Response.json(
      { error: parsed.error.issues[0]?.message ?? 'Please check your order details.' },
      { status: 400 }
    )
  }

  const input = parsed.data
  if (input.country.toLowerCase() !== 'india') {
    return Response.json(
      { error: 'International orders require online payment, which is not available yet.' },
      { status: 400 }
    )
  }
  if (input.paymentMethod === 'ONLINE') {
    if (!input.razorpayOrderId || !input.razorpayPaymentId || !input.razorpaySignature) {
      return Response.json({ error: 'Payment verification data is incomplete.' }, { status: 400 })
    }
    try {
      if (!verifyRazorpaySignature({
        orderId: input.razorpayOrderId,
        paymentId: input.razorpayPaymentId,
        signature: input.razorpaySignature,
      })) {
        return Response.json({ error: 'Payment verification failed.' }, { status: 400 })
      }
    } catch (error) {
      console.error('Online payment verification failed:', error)
      return Response.json({ error: 'Online payment verification is unavailable.' }, { status: 503 })
    }
  }

  const orderItems = []
  for (const requestedItem of input.items) {
    const isCustomFragrance = requestedItem.productSlug === CUSTOM_FRAGRANCE_SLUG
    const product = isCustomFragrance
      ? customFragranceProduct
      : shopCatalog.products.find((entry) => entry.slug === requestedItem.productSlug)
    const variant = product?.variants.find((entry) => entry.id === requestedItem.variantId)

    if (!product || !variant) {
      return Response.json({ error: 'One of the selected products is no longer available.' }, { status: 400 })
    }
    if (isCustomFragrance && !requestedItem.customBrief) {
      return Response.json({ error: 'Please include the custom fragrance brief.' }, { status: 400 })
    }
    if (!isCustomFragrance && requestedItem.customBrief) {
      return Response.json({ error: 'A fragrance brief can only be attached to a custom fragrance.' }, { status: 400 })
    }

    const unitPrice = isCustomFragrance ? variant.price : getDiwaliPrice(variant.price)
    orderItems.push({
      productSlug: product.slug,
      productName: product.name,
      variantId: variant.id,
      variantName: variant.name,
      size: variant.size,
      quantity: requestedItem.quantity,
      unitPrice,
      lineTotal: unitPrice * requestedItem.quantity,
      ...(requestedItem.customBrief && { customBrief: requestedItem.customBrief }),
    })
  }

  const subtotal = orderItems.reduce((sum, item) => sum + item.lineTotal, 0)
  const couponApplication = getCouponApplication(
    orderItems.map((item) => ({
      unitPrice: item.unitPrice,
      quantity: item.quantity,
      eligibleForMultiProductOffer:
        item.productSlug !== CUSTOM_FRAGRANCE_SLUG && !item.customBrief,
    })),
    input.couponCode
  )
  if (input.couponCode && couponApplication.status !== 'applied') {
    return Response.json({
      error: couponApplication.status === 'ineligible' || couponApplication.status === 'invalid'
        ? couponApplication.message
        : 'That coupon code could not be applied.',
    }, { status: 400 })
  }
  const couponDiscount = couponApplication.discount
  const discountedSubtotal = subtotal - couponDiscount
  const shippingFee = shopCatalog.fees.indiaShipping
  const codFee = input.paymentMethod === 'COD' ? shopCatalog.fees.indiaCodFee : 0
  const giftUnlocked = qualifiesForFreeGift(subtotal)
  const total = discountedSubtotal + shippingFee + codFee
  if (input.paymentMethod === 'ONLINE') {
    try {
      const payment = await getRazorpayPayment(input.razorpayPaymentId!)
      if (
        payment.status !== 'captured' ||
        payment.order_id !== input.razorpayOrderId ||
        payment.amount !== total * 100 ||
        payment.currency !== 'INR'
      ) {
        return Response.json({ error: 'Payment amount or status could not be confirmed.' }, { status: 400 })
      }
    } catch (error) {
      console.error('Razorpay payment status check failed:', error)
      return Response.json({ error: 'Payment status could not be confirmed.' }, { status: 502 })
    }
  }
  const datePart = new Date().toISOString().slice(0, 10).replaceAll('-', '')
  // Keep the suffix hexadecimal for compatibility with older Apps Script deployments.
  const idSuffix = input.idempotencyKey
    .replaceAll('-', '')
    .match(/[a-f0-9]/gi)
    ?.join('')
    .slice(0, 12)
    .toUpperCase()
  if (!idSuffix || idSuffix.length !== 12) {
    return Response.json({ error: 'Could not create a valid order reference.' }, { status: 500 })
  }
  const orderId = `KA-${datePart}-${idSuffix}`
  const orderItemsWithBenefits = [
    ...orderItems,
    ...(giftUnlocked
      ? [{
          productSlug: 'complimentary-zafrani-rose-oudh',
          productName: FREE_GIFT_NAME,
          variantName: 'Complimentary gift',
          size: '2 ml',
          quantity: 1,
          unitPrice: 0,
          lineTotal: 0,
        }]
      : []),
    ...(input.paymentMethod === 'ONLINE'
      ? [{
          productSlug: 'complimentary-prepaid-fragrance-tester',
          productName: PREPAID_TESTER_NAME,
          variantName: 'Prepaid-order benefit',
          size: 'Included',
          quantity: 1,
          unitPrice: 0,
          lineTotal: 0,
        }]
      : []),
  ]
  const order = {
    orderId,
    createdAt: new Date().toISOString(),
    customer: {
      name: input.name,
      email: input.email,
      phone: input.phone,
      address: input.address,
      city: input.city,
      region: input.region,
      postalCode: input.postalCode,
      country: 'India',
    },
    items: orderItemsWithBenefits,
    subtotal,
    couponCode: couponApplication.status === 'applied' ? couponApplication.code : undefined,
    couponDiscount,
    shippingFee,
    codFee,
    total,
    currency: 'INR',
    paymentMethod: input.paymentMethod === 'COD' ? 'Cash on Delivery' : 'Razorpay',
    paymentStatus: input.paymentMethod === 'COD' ? 'Unpaid — collect on delivery' : 'Paid',
    orderStatus: 'New',
    dispatchStatus: 'Pending',
  }

  let spreadsheetResult: { success?: boolean; duplicate?: boolean; error?: string } | undefined
  let lastSheetFailure: string | undefined
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await fetch(sheetsUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: sheetsSecret, order }),
        signal: AbortSignal.timeout(12_000),
      })

      if (!response.ok) {
        const requiresGoogleLogin =
          new URL(response.url).hostname === 'accounts.google.com' ||
          response.status === 401 ||
          response.status === 403
        console.error('Order spreadsheet request failed with status:', response.status)
        if (requiresGoogleLogin) {
          return Response.json(
            { error: 'Google Sheets is asking the server to sign in. Check the Apps Script Web app access settings.' },
            { status: 502 }
          )
        }
        if (response.status === 404) {
          return Response.json(
            { error: 'Google Apps Script returned HTTP 404. Verify the Production GOOGLE_SHEETS_ORDERS_URL ends in /exec, then redeploy.' },
            { status: 502 }
          )
        }
        lastSheetFailure = `HTTP ${response.status}`
      } else {
        const contentType = response.headers.get('content-type') ?? ''
        if (!contentType.includes('application/json')) {
          const requiresGoogleLogin = new URL(response.url).hostname === 'accounts.google.com'
          if (requiresGoogleLogin) {
            return Response.json(
              { error: 'Google Sheets is asking the server to sign in. Redeploy the Apps Script Web app with access set to “Anyone”.' },
              { status: 502 }
            )
          }
          lastSheetFailure = `Unexpected response type: ${contentType || 'unknown'}`
        } else {
          const result = await response.json() as {
            success?: boolean
            duplicate?: boolean
            error?: string
          }

          if (result.success) {
            spreadsheetResult = result
            break
          }
          if (result.error === 'Unauthorized') {
            return Response.json(
              { error: 'The Apps Script secret does not match GOOGLE_SHEETS_ORDERS_SECRET.' },
              { status: 502 }
            )
          }
          lastSheetFailure = result.error === 'Invalid order payload'
            ? 'The deployed Apps Script is outdated. Redeploy google-sheets-orders.gs and then redeploy Vercel.'
            : result.error ?? 'Apps Script did not confirm saving the order'
        }
      }
    } catch (error) {
      console.error(`Order spreadsheet request failed (attempt ${attempt}):`, error)
      lastSheetFailure = error instanceof Error && error.name === 'TimeoutError'
        ? 'Apps Script response timed out'
        : 'Could not read the Apps Script response'
    }

    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }

  if (!spreadsheetResult?.success) {
    console.error('Order spreadsheet did not confirm the order after retry:', lastSheetFailure ?? 'Unknown error')
    return Response.json(
      {
        error: lastSheetFailure
          ? `We could not confirm the order save: ${lastSheetFailure}. Please do not pay again; contact us with your payment reference.`
          : 'We could not confirm the order save. Please wait a moment and check your order status before submitting again.',
        retryable: true,
      },
      { status: 502 }
    )
  }

  let emailWarning: string | undefined
  if (!resendApiKey) {
    console.error('Order was saved, but no Resend API key is configured for order notifications.')
    emailWarning = 'Your order is saved, but the store notification email is not configured.'
  } else {
    const recipient = process.env.ORDER_NOTIFICATION_EMAIL ?? 'talibffdc@gmail.com'
    const sender = process.env.ORDER_NOTIFICATION_FROM ?? 'onboarding@resend.dev'
    after(() => sendOrderNotification(order, recipient, sender, resendApiKey))
  }

  return Response.json({
    success: true,
    orderId,
    duplicate: spreadsheetResult.duplicate ?? false,
    emailWarning,
  })
}
