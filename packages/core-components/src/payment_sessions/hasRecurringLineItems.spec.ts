import type { Order } from "@commercelayer/sdk"
import { describe, expect, it } from "vitest"
import { hasRecurringLineItems } from "./hasRecurringLineItems"

const withFrequencies = (...frequencies: unknown[]) =>
  ({ line_items: frequencies.map((frequency) => ({ frequency })) }) as unknown as Order

describe("hasRecurringLineItems", () => {
  it("is true as soon as one line item has a frequency", () => {
    expect(hasRecurringLineItems(withFrequencies(null, "monthly"))).toBe(true)
  })

  it("is false without one", () => {
    expect(hasRecurringLineItems(withFrequencies(null, undefined, ""))).toBe(false)
  })

  it("is false when the line items are not there to read", () => {
    expect(hasRecurringLineItems(undefined)).toBe(false)
    expect(hasRecurringLineItems({} as Order)).toBe(false)
  })
})
