import { describe, expect, it, vi } from "vitest"
import { saveAddresses } from "#reducers/AddressReducer"

// A saved address picked by clone id: no address is created, only the order is written.
// biome-ignore lint/suspicious/noExplicitAny: test cast
const state = { billingAddressId: "addr-1", shipToDifferentAddress: false } as any
// biome-ignore lint/suspicious/noExplicitAny: test cast
const order = { id: "order-1", line_items: [] } as any
// Decodable, so `getSdk` builds a client; nothing is sent.
const config = {
  accessToken:
    "eyJhbGciOiJIUzI1NiJ9.eyJvcmdhbml6YXRpb24iOnsic2x1ZyI6InRlc3QifSwib3duZXIiOnsiaWQiOiJjMSIsInR5cGUiOiJDdXN0b21lciJ9LCJhcHBsaWNhdGlvbiI6eyJraW5kIjoic2FsZXNfY2hhbm5lbCJ9LCJ0ZXN0Ijp0cnVlfQ.x",
}

describe("saveAddresses", () => {
  // #1004: `updateOrder` catches the 422 and returns `success: false`, and the save
  // still reported success, so the checkout moved on with the addresses not saved.
  it("reports the failure when the order update fails", async () => {
    const error = new Error("422")
    const updateOrder = vi.fn().mockResolvedValue({ success: false, error })
    const result = await saveAddresses({
      config,
      order,
      state,
      dispatch: vi.fn(),
      // biome-ignore lint/suspicious/noExplicitAny: test cast
      updateOrder: updateOrder as any,
    })
    expect(updateOrder).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ success: false, error })
  })

  it("reports the updated order when the order update succeeds", async () => {
    const updated = { ...order, billing_address: { id: "ba-1" } }
    const updateOrder = vi.fn().mockResolvedValue({ success: true, order: updated })
    const result = await saveAddresses({
      config,
      order,
      state,
      dispatch: vi.fn(),
      // biome-ignore lint/suspicious/noExplicitAny: test cast
      updateOrder: updateOrder as any,
    })
    expect(result).toEqual({ success: true, order: updated })
  })
})
