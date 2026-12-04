import type { Order, PaymentSession } from "@commercelayer/sdk"
import { describe, expect, it } from "vitest"
import {
  formatMinorUnits,
  PAYPAL_MAX_LINE_ITEMS,
  type PayPalPaymentDetails,
  paypalPaymentDetails,
} from "#utils/paypalLineItems"

function session(amountCents: number, currency = "EUR"): PaymentSession {
  return {
    id: "session-bt",
    type: "payment_sessions",
    amount_cents: amountCents,
    currency_code: currency,
  } as unknown as PaymentSession
}

function line(
  item_type: string,
  total_amount_cents: number,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return { type: "line_items", item_type, total_amount_cents, ...extra }
}

function sku(name: string, quantity: number, unitCents: number, code = `SKU-${name}`) {
  return line("skus", quantity * unitCents, { name, quantity, sku_code: code })
}

/**
 * An order whose amounts the API would compute from its lines, as
 * `AmountsComputer` does: the subtotal from the products, the total from the
 * subtotal and the other lines, the taxes on top when prices exclude them.
 */
function order({
  lines,
  shipping = 0,
  paymentMethod = 0,
  taxIncluded = true,
  tax = 0,
  currency = "EUR",
}: {
  lines: Record<string, unknown>[]
  shipping?: number
  paymentMethod?: number
  taxIncluded?: boolean
  tax?: number
  currency?: string
}): Order {
  const sum = (types: string[], sign?: "positive" | "negative") =>
    lines
      .filter((l) => types.includes(l.item_type as string))
      .map((l) => l.total_amount_cents as number)
      .filter((cents) => (sign === "positive" ? cents > 0 : sign === "negative" ? cents < 0 : true))
      .reduce((a, b) => a + b, 0)
  const subtotal = sum(["skus", "bundles"]) + sum(["gift_cards"], "positive")
  const discount = sum(["percentage_discount_promotions", "fixed_amount_promotions"])
  const adjustment = sum(["adjustments"])
  const giftCard = sum(["gift_cards"], "negative")
  const total = subtotal + discount + shipping + paymentMethod + adjustment
  return {
    id: "order-1",
    currency_code: currency,
    tax_included: taxIncluded,
    subtotal_amount_cents: subtotal,
    discount_amount_cents: discount,
    shipping_amount_cents: shipping,
    payment_method_amount_cents: paymentMethod,
    adjustment_amount_cents: adjustment,
    gift_card_amount_cents: giftCard,
    total_tax_amount_cents: tax,
    total_amount_cents: total,
    total_amount_with_taxes_cents: (taxIncluded ? total : total + tax) + giftCard,
    line_items: lines,
  } as unknown as Order
}

/** What PayPal checks: the lines make the item total, the breakdown makes the amount. */
function expectToAddUp(details: PayPalPaymentDetails | undefined): void {
  expect(details).toBeDefined()
  const cents = (value?: string) => Math.round(Number(value ?? "0") * 100)
  const { amount, lineItems, amountBreakdown: b } = details as PayPalPaymentDetails
  const lines = lineItems.reduce(
    (sum, item) => sum + cents(item.unitAmount) * Number(item.quantity),
    0
  )
  expect(lines).toBe(cents(b.itemTotal))
  expect(
    cents(b.itemTotal) +
      cents(b.taxTotal) +
      cents(b.shipping) +
      cents(b.handling) -
      cents(b.discount)
  ).toBe(cents(amount))
}

describe("paypalPaymentDetails", () => {
  it("sends one line per product, with the SKU code", () => {
    const details = paypalPaymentDetails(
      order({ lines: [sku("Shirt", 2, 2500), sku("Cap", 1, 1500)], shipping: 700 }),
      session(7200)
    )

    expect(details).toEqual({
      amount: "72.00",
      lineItems: [
        {
          kind: "debit",
          name: "Shirt",
          quantity: "2",
          unitAmount: "25.00",
          productCode: "SKU-Shirt",
        },
        { kind: "debit", name: "Cap", quantity: "1", unitAmount: "15.00", productCode: "SKU-Cap" },
      ],
      amountBreakdown: { itemTotal: "65.00", shipping: "7.00" },
    })
    expectToAddUp(details)
  })

  it("leaves the shipments, payment methods and promotions to the breakdown", () => {
    const details = paypalPaymentDetails(
      order({
        lines: [
          sku("Shirt", 1, 5000),
          line("shipments", 700, { name: "Standard", quantity: 1 }),
          line("payment_methods", 200, { name: "PayPal", quantity: 1 }),
          line("percentage_discount_promotions", -500, { name: "10% off", quantity: 1 }),
        ],
        shipping: 700,
        paymentMethod: 200,
      }),
      session(5400)
    )

    expect(details?.lineItems.map((item) => item.name)).toEqual(["Shirt"])
    expect(details?.amountBreakdown).toEqual({
      itemTotal: "50.00",
      shipping: "7.00",
      handling: "2.00",
      discount: "5.00",
    })
    expectToAddUp(details)
  })

  it("counts the gift cards charged before PayPal as a discount", () => {
    // 71.00 in all, 20.00 already taken by a gift card session.
    const details = paypalPaymentDetails(
      order({ lines: [sku("Shirt", 1, 6400)], shipping: 700 }),
      session(5100)
    )

    expect(details?.amount).toBe("51.00")
    expect(details?.amountBreakdown.discount).toBe("20.00")
    expectToAddUp(details)
  })

  it("adds the taxes when prices exclude them", () => {
    const details = paypalPaymentDetails(
      order({ lines: [sku("Shirt", 1, 5000)], shipping: 700, taxIncluded: false, tax: 1254 }),
      session(6954)
    )

    expect(details?.amountBreakdown).toEqual({
      itemTotal: "50.00",
      shipping: "7.00",
      taxTotal: "12.54",
    })
    expectToAddUp(details)
  })

  it("adds no tax line when prices include them", () => {
    const details = paypalPaymentDetails(
      order({ lines: [sku("Shirt", 1, 5000)], taxIncluded: true, tax: 902 }),
      session(5000)
    )

    expect(details?.amountBreakdown).toEqual({ itemTotal: "50.00" })
    expectToAddUp(details)
  })

  it("takes it all together: gift card, promotion, shipping, payment method, taxes", () => {
    const details = paypalPaymentDetails(
      order({
        lines: [
          sku("Shirt", 3, 1999),
          sku("Cap", 2, 1250),
          line("fixed_amount_promotions", -1000, { name: "Welcome", quantity: 1 }),
        ],
        shipping: 990,
        paymentMethod: 150,
        taxIncluded: false,
        tax: 1677,
      }),
      // 103.14 in all, 30.00 on a gift card.
      session(7314)
    )

    expect(details?.amountBreakdown).toEqual({
      itemTotal: "84.97",
      shipping: "9.90",
      handling: "1.50",
      taxTotal: "16.77",
      discount: "40.00",
    })
    expectToAddUp(details)
  })

  it("shows a charge added by the merchant as a line, and a credit as money off", () => {
    const details = paypalPaymentDetails(
      order({
        lines: [
          sku("Shirt", 1, 5000),
          line("adjustments", 300, { name: "Gift wrap", quantity: 1 }),
          line("adjustments", -800, { name: "Goodwill", quantity: 1 }),
        ],
      }),
      session(4500)
    )

    expect(details?.lineItems.map((item) => [item.name, item.unitAmount])).toEqual([
      ["Shirt", "50.00"],
      ["Gift wrap", "3.00"],
    ])
    expect(details?.amountBreakdown).toEqual({ itemTotal: "53.00", discount: "8.00" })
    expectToAddUp(details)
  })

  it("sells a gift card as a line, and counts one redeemed on the order as money off", () => {
    const details = paypalPaymentDetails(
      order({
        lines: [
          sku("Shirt", 1, 5000),
          line("gift_cards", 2500, { name: "Gift card", quantity: 1 }),
          line("gift_cards", -1000, { name: "Redeemed gift card", quantity: 1 }),
        ],
      }),
      session(6500)
    )

    expect(details?.lineItems.map((item) => item.name)).toEqual(["Shirt", "Gift card"])
    expect(details?.amountBreakdown).toEqual({ itemTotal: "75.00", discount: "10.00" })
    expectToAddUp(details)
  })

  it("names bundles by their code", () => {
    const details = paypalPaymentDetails(
      order({ lines: [line("bundles", 9000, { name: "Kit", quantity: 1, bundle_code: "KIT" })] }),
      session(9000)
    )

    expect(details?.lineItems[0]).toMatchObject({ name: "Kit", productCode: "KIT" })
  })

  it("sends a line whose total the quantity does not divide as one unit", () => {
    // 3 × 10.00, plus options worth 1.00 on the whole line.
    const details = paypalPaymentDetails(
      order({ lines: [line("skus", 3100, { name: "Mug", quantity: 3, sku_code: "MUG" })] }),
      session(3100)
    )

    expect(details?.lineItems).toEqual([
      { kind: "debit", name: "3 × Mug", quantity: "1", unitAmount: "31.00", productCode: "MUG" },
    ])
    expectToAddUp(details)
  })

  it("leaves out a line worth nothing", () => {
    const details = paypalPaymentDetails(
      order({ lines: [sku("Shirt", 1, 5000), sku("Sticker", 1, 0)] }),
      session(5000)
    )

    expect(details?.lineItems.map((item) => item.name)).toEqual(["Shirt"])
  })

  it("cuts names and codes to PayPal's 127 characters", () => {
    const long = "x".repeat(200)
    const details = paypalPaymentDetails(
      order({ lines: [sku(long, 1, 5000, long)] }),
      session(5000)
    )

    const [item] = details?.lineItems ?? []
    expect(Array.from(item?.name ?? "")).toHaveLength(127)
    expect(item?.name.endsWith("…")).toBe(true)
    expect(Array.from(item?.productCode ?? "")).toHaveLength(127)
  })

  it("writes a currency without decimals without them", () => {
    const details = paypalPaymentDetails(
      order({ lines: [sku("Tea", 2, 1200)], shipping: 500, currency: "JPY" }),
      session(2900, "JPY")
    )

    expect(details).toMatchObject({
      amount: "2900",
      lineItems: [{ quantity: "2", unitAmount: "1200" }],
      amountBreakdown: { itemTotal: "2400", shipping: "500" },
    })
  })

  describe("sends no lines", () => {
    it("when the totals miss the session's amount by a cent", () => {
      const o = order({ lines: [sku("Shirt", 1, 5000)] })
      ;(o as { total_amount_with_taxes_cents: number }).total_amount_with_taxes_cents = 5000
      ;(o as { shipping_amount_cents: number }).shipping_amount_cents = 1

      expect(paypalPaymentDetails(o, session(5000))).toBeUndefined()
    })

    it("when the session asks for more than the order's total", () => {
      expect(
        paypalPaymentDetails(order({ lines: [sku("Shirt", 1, 5000)] }), session(5100))
      ).toBeUndefined()
    })

    it("when the prices exclude taxes and the order does not say how much", () => {
      const o = order({ lines: [sku("Shirt", 1, 5000)], taxIncluded: false, tax: 1100 })
      ;(o as { total_tax_amount_cents?: number }).total_tax_amount_cents = undefined

      expect(paypalPaymentDetails(o, session(6100))).toBeUndefined()
    })

    it("when the order's lines were not loaded", () => {
      const o = order({ lines: [sku("Shirt", 1, 5000)] })
      ;(o as { line_items?: unknown }).line_items = undefined

      expect(paypalPaymentDetails(o, session(5000))).toBeUndefined()
    })

    it("when a product line has no amount", () => {
      const o = order({ lines: [sku("Shirt", 1, 5000)] })
      ;(o.line_items?.[0] as { total_amount_cents?: number }).total_amount_cents = undefined

      expect(paypalPaymentDetails(o, session(5000))).toBeUndefined()
    })

    it("when the order has more lines than PayPal takes", () => {
      const lines = Array.from({ length: PAYPAL_MAX_LINE_ITEMS + 1 }, (_, i) =>
        sku(`Item ${i}`, 1, 100)
      )

      expect(
        paypalPaymentDetails(order({ lines }), session((PAYPAL_MAX_LINE_ITEMS + 1) * 100))
      ).toBeUndefined()
    })

    it("when the session and the order are in different currencies", () => {
      expect(
        paypalPaymentDetails(order({ lines: [sku("Shirt", 1, 5000)] }), session(5000, "USD"))
      ).toBeUndefined()
    })

    it("when the currency is unknown", () => {
      expect(
        paypalPaymentDetails(
          order({ lines: [sku("Shirt", 1, 5000)], currency: "XYZ" }),
          session(5000, "XYZ")
        )
      ).toBeUndefined()
    })
  })
})

describe("formatMinorUnits", () => {
  it.each([
    [1999, 2, "19.99"],
    [5, 2, "0.05"],
    [0, 2, "0.00"],
    [1000, 0, "1000"],
    [12345, 3, "12.345"],
  ])("writes %i with %i decimals as %s", (cents, decimals, expected) => {
    expect(formatMinorUnits(cents, decimals)).toBe(expected)
  })
})
