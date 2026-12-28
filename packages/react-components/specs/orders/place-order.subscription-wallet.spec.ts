// #1017: a subscription renews off a card in the customer's wallet. The place path flags the
// card for the wallet and links it to the subscription, but an order placed in the background
// (an Adyen `auto_place` on `_authorize`) skipped both, so the subscription could not renew.
import { setPlaceOrder } from "#reducers/PlaceOrderReducer"
import { bindCustomerOrderParams } from "#utils/localStorage"

const sdk = vi.hoisted(() => ({
  orders: { retrieve: vi.fn(), update: vi.fn() },
  customer_payment_sources: {
    list: vi.fn(),
    relationship: vi.fn((id: string) => ({ id, type: "customer_payment_sources" })),
  },
  order_subscriptions: { update: vi.fn() },
}))
const jwtMock = vi.hoisted(() => ({ jwt: vi.fn() }))

vi.mock("@commercelayer/core-components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@commercelayer/core-components")>()
  return { ...actual, getSdk: vi.fn().mockReturnValue(sdk) }
})
vi.mock("#utils/jwt", () => ({ jwt: jwtMock.jwt }))

const WALLET = "_save_payment_source_to_customer_wallet"
const SAVE_WALLET = { id: "order-1", [WALLET]: true }
const SUBSCRIPTION = {
  id: "order-1",
  total_amount_cents: 1000,
  line_items: [{ id: "li-1", frequency: "monthly" }],
  subscription_created_at: "2026-01-01T00:00:00Z",
  payment_source_details: { payment_method_id: "pm-1" },
  order_subscription: { id: "os-1" },
}
const PENDING = { ...SUBSCRIPTION, status: "pending" }
const PLACED = { ...SUBSCRIPTION, status: "placed" }
const ACCESS_DENIED = { errors: [{ code: "FORBIDDEN", title: "Access denied", status: "401" }] }

function place(order: unknown, extra: Record<string, unknown>) {
  return setPlaceOrder({
    // biome-ignore lint/suspicious/noExplicitAny: test cast
    state: { options: {}, paymentType: "adyen_payments", errors: [], isPermitted: true } as any,
    // biome-ignore lint/suspicious/noExplicitAny: test cast
    order: order as any,
    // biome-ignore lint/suspicious/noExplicitAny: test cast
    config: { accessToken: "token" } as any,
    // biome-ignore lint/suspicious/noExplicitAny: test cast
    paymentSource: { id: "ap-1", type: "adyen_payments" } as any,
    include: ["line_items"],
    setOrder: vi.fn(),
    setOrderErrors: vi.fn(),
    ...extra,
  })
}

/** The three ways `setPlaceOrder` finds an order placed in the background. */
const PLACED_BRANCHES = {
  "the order arrives placed": (extra: Record<string, unknown> = {}) => {
    sdk.orders.retrieve.mockResolvedValue(PLACED)
    return place(PLACED, extra)
  },
  "the pre-check finds it placed": (extra: Record<string, unknown> = {}) => {
    sdk.orders.retrieve.mockResolvedValue(PLACED)
    return place(PENDING, extra)
  },
  "`_place` is refused because it was placed meanwhile": (extra: Record<string, unknown> = {}) => {
    sdk.orders.retrieve.mockResolvedValueOnce(PENDING).mockResolvedValue(PLACED)
    sdk.orders.update.mockImplementation(async (attributes) => {
      if (attributes._place) throw ACCESS_DENIED
      return PLACED
    })
    return place(PENDING, extra)
  },
}

const walletUpdates = () =>
  sdk.orders.update.mock.calls.map(([a]) => a).filter((a) => a[WALLET] === true)
const LINK = {
  id: "os-1",
  customer_payment_source: { id: "cps-1", type: "customer_payment_sources" },
}

beforeEach(() => {
  for (const fn of [
    sdk.orders.retrieve,
    sdk.orders.update,
    sdk.customer_payment_sources.list,
    sdk.order_subscriptions.update,
  ])
    fn.mockReset()
  sdk.orders.update.mockResolvedValue(PLACED)
  sdk.order_subscriptions.update.mockResolvedValue({})
  jwtMock.jwt.mockReturnValue({ owner: { id: "customer-1" } })
  localStorage.clear()
  bindCustomerOrderParams("order-1")
})

describe.each(Object.entries(PLACED_BRANCHES))("a subscription order, when %s", (_, run) => {
  it("saves the card to the wallet and links it to the subscription", async () => {
    // Not in the wallet yet when checked; there once the flag has saved it.
    sdk.customer_payment_sources.list.mockResolvedValueOnce([]).mockResolvedValue([{ id: "cps-1" }])

    expect((await run()).placed).toBe(true)

    expect(walletUpdates()).toEqual([SAVE_WALLET])
    await vi.waitFor(() => expect(sdk.order_subscriptions.update).toHaveBeenCalledWith(LINK))
  })

  it("does not save a card that is in the wallet already, and still links it", async () => {
    // A second pass over the placed order: a reload of the return page.
    sdk.customer_payment_sources.list.mockResolvedValue([{ id: "cps-1" }])

    expect((await run()).placed).toBe(true)

    expect(walletUpdates()).toEqual([])
    await vi.waitFor(() => expect(sdk.order_subscriptions.update).toHaveBeenCalledWith(LINK))
  })

  it("saves nothing for a guest", async () => {
    jwtMock.jwt.mockReturnValue({ owner: undefined })

    expect((await run()).placed).toBe(true)

    expect(walletUpdates()).toEqual([])
  })

  it("saves nothing when the customer pays with a card from the wallet", async () => {
    expect((await run({ currentCustomerPaymentSourceId: "cps-1" })).placed).toBe(true)

    expect(walletUpdates()).toEqual([])
  })

  it("still reports the order placed when linking the subscription fails", async () => {
    sdk.customer_payment_sources.list.mockResolvedValue([{ id: "cps-1" }])
    sdk.order_subscriptions.update.mockRejectedValue(ACCESS_DENIED)

    expect((await run()).placed).toBe(true)
    await vi.waitFor(() => expect(sdk.order_subscriptions.update).toHaveBeenCalled())
  })
})
