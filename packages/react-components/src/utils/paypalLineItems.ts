import type { LineItem, Order, PaymentSession } from "@commercelayer/sdk"
import { type CurrencyCode, getCurrency, getDecimalLength } from "#utils/currencies"

/** A line on PayPal's review page, in the shape `createPayment` takes it. */
export interface PayPalLineItem {
  kind: "debit"
  name: string
  quantity: string
  unitAmount: string
  productCode?: string
}

/** How `amount` splits into the figures PayPal shows under the lines. */
export interface PayPalAmountBreakdown {
  itemTotal: string
  shipping?: string
  handling?: string
  taxTotal?: string
  discount?: string
}

export interface PayPalPaymentDetails {
  amount: string
  lineItems: PayPalLineItem[]
  amountBreakdown: PayPalAmountBreakdown
}

/** PayPal takes up to 249 line items on one payment. */
export const PAYPAL_MAX_LINE_ITEMS = 249

/** PayPal's limit on a line's name and product code. */
const PAYPAL_MAX_TEXT_LENGTH = 127

/** The line items that make up the order's subtotal, one PayPal line each. */
const PRODUCT_ITEM_TYPES = new Set(["skus", "bundles", "gift_cards"])

/**
 * The order's lines and the breakdown of the session's amount, for PayPal to
 * show the buyer — or `undefined` when they cannot be made to add up to the
 * session's amount exactly, and the payment goes out with the amount alone.
 *
 * PayPal refuses a payment whose `amount` differs from
 * itemTotal + taxTotal + shipping + handling − discount, or whose itemTotal
 * differs from the sum of its lines. The lines are a detail for the buyer and
 * must never cost a payment, so anything that does not reconcile to the cent —
 * a field left out of the order, a currency nobody knows the decimals of, a
 * figure clamped at zero — sends no lines at all.
 *
 * The session pays the order's total with taxes less what earlier sessions
 * have taken, the gift cards charged before PayPal. That difference goes into
 * `discount`, alongside the promotions and the negative adjustments: PayPal's
 * breakdown has nowhere else to put money the buyer is not paying here.
 */
export function paypalPaymentDetails(
  order: Order | undefined,
  session: PaymentSession
): PayPalPaymentDetails | undefined {
  const sessionCents = session.amount_cents
  const currencyCode = session.currency_code
  if (order == null || sessionCents == null || sessionCents <= 0 || currencyCode == null) {
    return undefined
  }
  if (order.currency_code != null && order.currency_code !== currencyCode) return undefined
  const currency = getCurrency(currencyCode as CurrencyCode)
  if (currency == null) return undefined
  const decimals = getDecimalLength(currency)
  if (!Number.isInteger(decimals)) return undefined

  const orderLines = order.line_items
  const totalWithTaxes = order.total_amount_with_taxes_cents
  if (orderLines == null || totalWithTaxes == null) return undefined

  const lineItems: PayPalLineItem[] = []
  let itemTotal = 0
  let discount = 0

  for (const line of orderLines) {
    const total = line.total_amount_cents
    if (line.item_type === "adjustments") {
      if (total == null) return undefined
      // A charge the merchant added is something the buyer pays for, and a
      // line is where PayPal shows that; a credit is money off.
      if (total > 0) {
        lineItems.push(paypalLine(line.name ?? "", 1, total, decimals))
        itemTotal += total
      } else {
        discount -= total
      }
      continue
    }
    if (line.item_type == null || !PRODUCT_ITEM_TYPES.has(line.item_type)) continue
    if (total == null || line.quantity == null) return undefined
    // A gift card being redeemed is a negative `gift_cards` line, and money
    // off; one being bought is a product.
    if (total < 0) {
      discount -= total
      continue
    }
    // PayPal refuses a line worth nothing; leaving it out changes no total.
    if (total === 0) continue
    lineItems.push(paypalLine(line.name ?? "", line.quantity, total, decimals, productCode(line)))
    itemTotal += total
  }

  if (lineItems.length === 0 || lineItems.length > PAYPAL_MAX_LINE_ITEMS) return undefined

  const shipping = order.shipping_amount_cents ?? 0
  const handling = order.payment_method_amount_cents ?? 0
  const taxTotal = order.tax_included === false ? (order.total_tax_amount_cents ?? 0) : 0
  // Promotions are negative on the order; so is a payment method that lowers it.
  discount -= order.discount_amount_cents ?? 0
  discount += Math.max(-handling, 0)
  // What the sessions before this one have taken: the gift cards.
  discount += totalWithTaxes - sessionCents

  if (shipping < 0 || taxTotal < 0 || discount < 0) return undefined
  const charged = Math.max(handling, 0)
  if (itemTotal + taxTotal + shipping + charged - discount !== sessionCents) return undefined

  const format = (cents: number): string => formatMinorUnits(cents, decimals)
  const amountBreakdown: PayPalAmountBreakdown = { itemTotal: format(itemTotal) }
  if (shipping > 0) amountBreakdown.shipping = format(shipping)
  if (charged > 0) amountBreakdown.handling = format(charged)
  if (taxTotal > 0) amountBreakdown.taxTotal = format(taxTotal)
  if (discount > 0) amountBreakdown.discount = format(discount)

  return { amount: format(sessionCents), lineItems, amountBreakdown }
}

/**
 * One PayPal line for an order line worth `totalCents`.
 *
 * PayPal multiplies `unitAmount` by `quantity` itself. Options priced per line
 * can leave a total that the quantity does not divide, and a rounded unit
 * amount would no longer add up: such a line goes out as one unit carrying the
 * whole total, with the quantity in its name.
 */
function paypalLine(
  name: string,
  quantity: number,
  totalCents: number,
  decimals: number,
  code?: string
): PayPalLineItem {
  const divides = quantity > 0 && Number.isInteger(quantity) && totalCents % quantity === 0
  const line: PayPalLineItem = {
    kind: "debit",
    name: truncate(divides ? name : `${quantity} × ${name}`) || "Item",
    quantity: divides ? String(quantity) : "1",
    unitAmount: formatMinorUnits(divides ? totalCents / quantity : totalCents, decimals),
  }
  if (code != null && code !== "") line.productCode = truncate(code)
  return line
}

function productCode(line: LineItem): string | undefined {
  return line.sku_code ?? line.bundle_code ?? undefined
}

/** Cut to PayPal's limit, counting characters rather than UTF-16 units. */
function truncate(text: string): string {
  const characters = Array.from(text.trim())
  if (characters.length <= PAYPAL_MAX_TEXT_LENGTH) return characters.join("")
  return `${characters.slice(0, PAYPAL_MAX_TEXT_LENGTH - 1).join("")}…`
}

/**
 * An amount in minor units as the major-unit string PayPal takes, built from
 * the integer so no floating point rounding gets in: 1999 with 2 decimals is
 * "19.99", 1000 with none is "1000".
 */
export function formatMinorUnits(cents: number, decimals: number): string {
  const digits = String(Math.abs(cents)).padStart(decimals + 1, "0")
  const sign = cents < 0 ? "-" : ""
  if (decimals === 0) return `${sign}${digits}`
  return `${sign}${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`
}
