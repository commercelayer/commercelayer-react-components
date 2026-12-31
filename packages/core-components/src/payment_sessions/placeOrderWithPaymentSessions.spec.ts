import type { Order, PaymentSession } from "@commercelayer/sdk"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { placeOrderWithPaymentSessions } from "./placeOrderWithPaymentSessions"

const { getSdkMock } = vi.hoisted(() => ({ getSdkMock: vi.fn() }))
vi.mock("#sdk", () => ({ getSdk: getSdkMock }))

const ORDER_ID = "order-1"
const ACCESS_TOKEN = "token"
const MANUAL = { id: "ps-manual", type: "payment_setting_manuals" }
const GIFT_CARD = { id: "ps-gift", type: "payment_setting_gift_cards" }

function session(overrides: Partial<PaymentSession> = {}): PaymentSession {
  return {
    id: "session-1",
    type: "payment_sessions",
    status: "unpaid",
    amount_cents: 7100,
    payment_setting: MANUAL,
    ...overrides,
  } as PaymentSession
}

function giftCard(id: string, overrides: Partial<PaymentSession> = {}): PaymentSession {
  return session({ id, payment_setting: GIFT_CARD as never, amount_cents: 1000, ...overrides })
}

function order(sessions: PaymentSession[], status: Order["status"] = "pending"): Order {
  return {
    id: ORDER_ID,
    type: "orders",
    status,
    total_amount_with_taxes_cents: 7100,
    payment_sessions: sessions,
  } as Order
}

/**
 * The 422 a new authorization gets when its session already has a succeeded
 * one: the gateway component or the gateway's webhook got there first.
 */
function alreadyAuthorized() {
  return {
    errors: [
      {
        code: "VALIDATION_ERROR",
        detail: "payment_session - already has a succeeded authorization",
        source: { pointer: "/data/relationships/payment_session" },
        meta: { error: "already_authorized" },
      },
    ],
  }
}

/** A 422 from the `_placeable` trigger, as the API shapes it. */
function refusal(detail = "The payment doesn't cover the order.") {
  return {
    errors: [
      {
        code: "VALIDATION_ERROR",
        detail,
        source: { pointer: "/data/attributes/payment_action" },
        meta: { error: "payment_action" },
      },
    ],
  }
}

interface SdkStub {
  retrieve: ReturnType<typeof vi.fn>
  _placeable: ReturnType<typeof vi.fn>
  _place: ReturnType<typeof vi.fn>
  _create_subscriptions: ReturnType<typeof vi.fn>
  update: ReturnType<typeof vi.fn>
  createAuthorization: ReturnType<typeof vi.fn>
}

/**
 * The order the placeability loop reads at the top of every attempt. Defaults
 * to the same sessions the call was given, with no authorizations on them —
 * i.e. nothing in flight, so the loop goes straight to `_placeable`.
 */
function stubSdk(retrieved: Order = order([], "pending")): SdkStub {
  const stub: SdkStub = {
    retrieve: vi.fn().mockResolvedValue(retrieved),
    _placeable: vi.fn().mockResolvedValue(order([], "pending")),
    _place: vi.fn().mockResolvedValue(order([], "placed")),
    _create_subscriptions: vi.fn().mockResolvedValue(order([], "placed")),
    update: vi.fn().mockResolvedValue(order([], "placed")),
    createAuthorization: vi.fn().mockResolvedValue({ id: "auth-1" }),
  }
  getSdkMock.mockReturnValue({
    orders: {
      retrieve: stub.retrieve,
      _placeable: stub._placeable,
      _place: stub._place,
      _create_subscriptions: stub._create_subscriptions,
      update: stub.update,
      relationship: vi.fn(),
    },
    payment_authorizations: { create: stub.createAuthorization },
    payment_sessions: { relationship: vi.fn((id: string) => ({ id, type: "payment_sessions" })) },
  })
  return stub
}

/** A session carrying an authorization in `status`. */
function authorized(status: string, overrides: Partial<PaymentSession> = {}): PaymentSession {
  return session({ payment_authorization: { status } as never, ...overrides })
}

/** Keeps the retry loop synchronous. The delay is asserted separately. */
const NO_WAIT = { attempts: 5, intervalMs: 0 }

/** Session ids the authorizations were created for, in order. */
function authorizedIds(sdk: SdkStub): string[] {
  return sdk.createAuthorization.mock.calls.map((call) => call[0].payment_session.id)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("placeOrderWithPaymentSessions", () => {
  it("authorizes, checks placeability, then places", async () => {
    const sdk = stubSdk()

    const result = await placeOrderWithPaymentSessions({
      accessToken: ACCESS_TOKEN,
      order: order([session()]),
      ...NO_WAIT,
    })

    expect(authorizedIds(sdk)).toEqual(["session-1"])
    expect(sdk._placeable).toHaveBeenCalledWith(ORDER_ID)
    expect(sdk._place).toHaveBeenCalledWith(ORDER_ID)
    expect(result).toMatchObject({ placed: true, errors: [], timedOut: false })
  })

  // auto_place places the order inside the authorization job, so it can be
  // placed before we ever look.
  it("skips _place when the order was already placed by auto_place", async () => {
    const sdk = stubSdk()
    sdk._placeable.mockResolvedValue(order([], "placed"))

    const result = await placeOrderWithPaymentSessions({
      accessToken: ACCESS_TOKEN,
      order: order([session()]),
      ...NO_WAIT,
    })

    expect(sdk._place).not.toHaveBeenCalled()
    expect(result).toMatchObject({ placed: true, timedOut: false })
  })

  it("retries a placeability refusal and succeeds once the authorization lands", async () => {
    const sdk = stubSdk()
    sdk._placeable
      .mockRejectedValueOnce(refusal())
      .mockRejectedValueOnce(refusal())
      .mockResolvedValue(order([], "pending"))

    const result = await placeOrderWithPaymentSessions({
      accessToken: ACCESS_TOKEN,
      order: order([session()]),
      ...NO_WAIT,
    })

    expect(sdk._placeable).toHaveBeenCalledTimes(3)
    expect(result).toMatchObject({ placed: true, errors: [], timedOut: false })
  })

  it("reports the last refusal once the attempts run out", async () => {
    const sdk = stubSdk()
    sdk._placeable.mockRejectedValue(refusal("Still not covered."))

    const result = await placeOrderWithPaymentSessions({
      accessToken: ACCESS_TOKEN,
      order: order([session()]),
      attempts: 3,
      intervalMs: 0,
    })

    expect(sdk._placeable).toHaveBeenCalledTimes(3)
    expect(sdk._place).not.toHaveBeenCalled()
    expect(result.placed).toBe(false)
    expect(result.timedOut).toBe(true)
    expect(result.errors).toEqual([
      {
        code: "VALIDATION_ERROR",
        message: "Still not covered.",
        field: "payment_action",
        meta: { error: "payment_action" },
      },
    ])
  })

  // Fake timers, because measuring real time is flaky: a Node timer can fire a
  // millisecond before Date.now() says it is due.
  it("waits between attempts", async () => {
    vi.useFakeTimers()
    try {
      const sdk = stubSdk()
      sdk._placeable.mockRejectedValue(refusal())

      const result = placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session()]),
        attempts: 3,
        intervalMs: 20,
      })

      await vi.advanceTimersByTimeAsync(0)
      expect(sdk._placeable).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(19)
      expect(sdk._placeable).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(sdk._placeable).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(20)
      expect(sdk._placeable).toHaveBeenCalledTimes(3)

      // No trailing wait after the last attempt.
      await expect(result).resolves.toMatchObject({ timedOut: true })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("rethrows an error that is not a placeability refusal", async () => {
    const sdk = stubSdk()
    sdk._placeable.mockRejectedValue(new Error("Unauthorized"))

    await expect(
      placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session()]),
        ...NO_WAIT,
      })
    ).rejects.toThrow("Unauthorized")
    expect(sdk._placeable).toHaveBeenCalledTimes(1)
  })

  describe("gift cards", () => {
    // Each authorization shrinks what the next session may take, and a gift
    // card charged after a failed method payment leaves the shopper's balance
    // spent on an order that never got placed.
    it("authorizes every gift card before the session paying the difference", async () => {
      const sdk = stubSdk()

      await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([
          session({ id: "method", amount_cents: 5100 }),
          giftCard("gift-a", { created_at: "2026-08-20T10:00:00Z" }),
          giftCard("gift-b", { created_at: "2026-08-20T11:00:00Z" }),
        ]),
        ...NO_WAIT,
      })

      expect(authorizedIds(sdk)).toEqual(["gift-a", "gift-b", "method"])
    })

    // Gift cards can cover the order outright, and then there is no other
    // session at all.
    it("places an order covered entirely by gift cards", async () => {
      const sdk = stubSdk()

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([giftCard("gift-a", { amount_cents: 7100 })]),
        ...NO_WAIT,
      })

      expect(authorizedIds(sdk)).toEqual(["gift-a"])
      expect(result.placed).toBe(true)
    })

    // Carrying on would charge more cards for an order that is not going to be
    // placed. Nothing is rolled back: this iteration implements no refund.
    it("stops at the first authorization failure and reports it", async () => {
      const sdk = stubSdk()
      sdk.createAuthorization.mockResolvedValueOnce({ id: "auth-a" }).mockRejectedValueOnce({
        errors: [{ code: "VALIDATION_ERROR", detail: "Gift card is empty." }],
      })

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([
          session({ id: "method" }),
          giftCard("gift-a", { created_at: "2026-08-20T10:00:00Z" }),
          giftCard("gift-b", { created_at: "2026-08-20T11:00:00Z" }),
        ]),
        ...NO_WAIT,
      })

      expect(authorizedIds(sdk)).toEqual(["gift-a", "gift-b"])
      expect(sdk._placeable).not.toHaveBeenCalled()
      expect(result).toMatchObject({ placed: false, timedOut: false })
      expect(result.errors[0]?.message).toBe("Gift card is empty.")
    })

    // The copy of the order in hand can predate an earlier attempt's charge.
    it("carries on past a gift card the API says is already authorized", async () => {
      const sdk = stubSdk()
      sdk.createAuthorization.mockRejectedValueOnce(alreadyAuthorized())

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session({ id: "method", amount_cents: 6100 }), giftCard("gift-a")]),
        ...NO_WAIT,
      })

      expect(authorizedIds(sdk)).toEqual(["gift-a", "method"])
      expect(result).toMatchObject({ placed: true, errors: [], timedOut: false })
    })

    it("skips gift cards that are already authorized", async () => {
      const sdk = stubSdk()

      await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([
          giftCard("gift-done", { payment_authorization: { status: "succeeded" } as never }),
          giftCard("gift-todo"),
        ]),
        ...NO_WAIT,
      })

      expect(authorizedIds(sdk)).toEqual(["gift-todo"])
    })
  })

  describe("authorization of the session paying the difference", () => {
    // Creating a second authorization over one still in flight risks taking the
    // money twice.
    it.each(["pending", "processing", "requires_action", "succeeded"])(
      "does not create a second one when the existing authorization is %s",
      async (status) => {
        const sdk = stubSdk()

        await placeOrderWithPaymentSessions({
          accessToken: ACCESS_TOKEN,
          order: order([session({ payment_authorization: { status } as never })]),
          ...NO_WAIT,
        })

        expect(sdk.createAuthorization).not.toHaveBeenCalled()
      }
    )

    // A burnt session is not the selection any more — the radio reads as
    // unchecked and the shopper picks again, which creates a fresh session. So
    // nothing is authorized here, and nothing is charged twice.
    it.each(["declined", "failed", "canceled", "expired"])(
      "authorizes nothing when the only session's authorization is %s",
      async (status) => {
        const sdk = stubSdk()

        await placeOrderWithPaymentSessions({
          accessToken: ACCESS_TOKEN,
          order: order([session({ payment_authorization: { status } as never })]),
          ...NO_WAIT,
        })

        expect(sdk.createAuthorization).not.toHaveBeenCalled()
      }
    )

    // The Braintree component authorizes the session itself, and Adyen's
    // webhook can authorize it before the browser asks: the session is paid,
    // so this is a place, not a payment error.
    it("places the order when the API says the session is already authorized", async () => {
      const sdk = stubSdk()
      sdk.createAuthorization.mockRejectedValueOnce(alreadyAuthorized())

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session()]),
        ...NO_WAIT,
      })

      expect(sdk._placeable).toHaveBeenCalledWith(ORDER_ID)
      expect(sdk._place).toHaveBeenCalledWith(ORDER_ID)
      expect(result).toMatchObject({ placed: true, errors: [], timedOut: false })
    })

    it("authorizes nothing for an order with no sessions", async () => {
      const sdk = stubSdk()

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([]),
        ...NO_WAIT,
      })

      expect(sdk.createAuthorization).not.toHaveBeenCalled()
      expect(result.placed).toBe(true)
    })
  })

  describe("waiting for the authorizations to settle", () => {
    // Asking `_placeable` while the money is still moving produces a 422 that
    // means nothing: it says the order is not covered because the payment has
    // not landed yet, not because it will not.
    it("does not ask _placeable while an authorization is in flight", async () => {
      const sdk = stubSdk()
      sdk.retrieve
        .mockResolvedValueOnce(order([authorized("pending")]))
        .mockResolvedValueOnce(order([authorized("processing")]))
        .mockResolvedValue(order([authorized("succeeded")]))

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session()]),
        ...NO_WAIT,
      })

      expect(sdk.retrieve).toHaveBeenCalledTimes(3)
      expect(sdk._placeable).toHaveBeenCalledTimes(1)
      expect(result).toMatchObject({ placed: true, errors: [], timedOut: false })
    })

    // `requires_action` waits for the shopper, not for the server, so polling
    // it would spend the budget on something no amount of waiting resolves.
    it("does not wait on an authorization that requires shopper action", async () => {
      const sdk = stubSdk(order([authorized("requires_action")]))

      await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session()]),
        ...NO_WAIT,
      })

      expect(sdk._placeable).toHaveBeenCalledTimes(1)
    })

    // Its refusal is the only message we will have to show, so the budget
    // running out must not mean returning nothing.
    it("asks _placeable on the last attempt even with an authorization in flight", async () => {
      const sdk = stubSdk(order([authorized("pending")]))
      sdk._placeable.mockRejectedValue(refusal("Still not covered."))

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session()]),
        attempts: 3,
        intervalMs: 0,
      })

      expect(sdk._placeable).toHaveBeenCalledTimes(1)
      expect(result.timedOut).toBe(true)
      expect(result.errors[0]?.message).toBe("Still not covered.")
    })

    // A settled failure is a verdict. Retrying would only delay the same
    // answer, and `timedOut` would misreport it as a payment still in progress.
    it("reports a failed authorization at once, without timing out", async () => {
      const sdk = stubSdk(order([authorized("declined")]))
      sdk._placeable.mockRejectedValue(refusal("The payment doesn't cover the order."))

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session()]),
        ...NO_WAIT,
      })

      expect(sdk._placeable).toHaveBeenCalledTimes(1)
      expect(result).toMatchObject({ placed: false, timedOut: false })
      expect(result.errors[0]?.message).toBe("The payment doesn't cover the order.")
    })

    // A burnt session stays on the order after the shopper re-selects. Reading
    // it as this attempt's verdict would end the loop before the authorization
    // just created has had a chance to settle.
    it("ignores a failed authorization on a session that is not paying", async () => {
      const sdk = stubSdk()
      const burnt = session({ id: "burnt", payment_authorization: { status: "declined" } as never })
      sdk.retrieve
        .mockResolvedValueOnce(order([burnt, authorized("pending")]))
        .mockResolvedValue(order([burnt, authorized("succeeded")]))

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([burnt, session()]),
        ...NO_WAIT,
      })

      expect(sdk._placeable).toHaveBeenCalledTimes(1)
      expect(result).toMatchObject({ placed: true, timedOut: false })
    })

    it("recognises an order auto_place already placed, before asking _placeable", async () => {
      const sdk = stubSdk(order([], "placed"))

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session()]),
        ...NO_WAIT,
      })

      expect(sdk._placeable).not.toHaveBeenCalled()
      expect(sdk._place).not.toHaveBeenCalled()
      expect(result).toMatchObject({ placed: true, timedOut: false })
    })
  })

  describe("the window between _placeable and _place", () => {
    // auto_place can fire in that window. `_place` then refuses an order that
    // was placed successfully, and reporting the refusal would tell the shopper
    // their payment failed on an order that is paid for.
    it("treats a _place refusal on an already placed order as success", async () => {
      const sdk = stubSdk()
      sdk.retrieve
        .mockResolvedValueOnce(order([], "pending"))
        .mockResolvedValue(order([], "placed"))
      sdk._place.mockRejectedValue(new Error("Cannot place a placed order."))

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session()]),
        ...NO_WAIT,
      })

      expect(result).toMatchObject({ placed: true, errors: [], timedOut: false })
    })

    it("still reports a _place refusal when the order really is not placed", async () => {
      const sdk = stubSdk()
      sdk._place.mockRejectedValue(refusal("The payment doesn't cover the order."))

      const result = await placeOrderWithPaymentSessions({
        accessToken: ACCESS_TOKEN,
        order: order([session()]),
        attempts: 2,
        intervalMs: 0,
      })

      expect(sdk._place).toHaveBeenCalledTimes(2)
      expect(result).toMatchObject({ placed: false, timedOut: true })
      expect(result.errors[0]?.message).toBe("The payment doesn't cover the order.")
    })
  })
})

describe("placeOrderWithPaymentSessions on an order that starts a subscription", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const recurring = {
    ...order([session()]),
    line_items: [{ id: "li-1", type: "line_items", frequency: "monthly" }],
  } as unknown as Order
  const params = { accessToken: ACCESS_TOKEN, order: recurring, ...NO_WAIT }

  it("creates the subscriptions in the same request that places the order", async () => {
    const sdk = stubSdk()
    const result = await placeOrderWithPaymentSessions(params)

    expect(sdk.update).toHaveBeenCalledExactlyOnceWith({
      id: ORDER_ID,
      _place: true,
      _create_subscriptions: true,
    })
    expect(sdk._place).not.toHaveBeenCalled()
    expect(sdk._create_subscriptions).not.toHaveBeenCalled()
    expect(result.placed).toBe(true)
  })

  it("asks for them afterwards when auto_place placed the order first", async () => {
    const sdk = stubSdk(order([], "placed"))
    const result = await placeOrderWithPaymentSessions(params)

    expect(sdk._create_subscriptions).toHaveBeenCalledExactlyOnceWith(ORDER_ID)
    expect(result.placed).toBe(true)
  })

  it("asks for them afterwards when auto_place won the race with our own place", async () => {
    const sdk = stubSdk()
    sdk.update.mockRejectedValue(new Error("invalid transition"))
    sdk.retrieve
      .mockResolvedValueOnce(order([], "pending"))
      .mockResolvedValueOnce(order([], "placed"))
    const result = await placeOrderWithPaymentSessions(params)

    expect(sdk._create_subscriptions).toHaveBeenCalledExactlyOnceWith(ORDER_ID)
    expect(result.placed).toBe(true)
  })

  it("does not ask when they already exist", async () => {
    const sdk = stubSdk({
      ...order([], "placed"),
      subscription_created_at: "2026-12-30T10:00:00Z",
    } as Order)
    await placeOrderWithPaymentSessions(params)

    expect(sdk._create_subscriptions).not.toHaveBeenCalled()
  })

  it("still reports the order as placed when creating them fails", async () => {
    const sdk = stubSdk(order([], "placed"))
    sdk._create_subscriptions.mockRejectedValue(new Error("boom"))
    const result = await placeOrderWithPaymentSessions(params)

    expect(result).toMatchObject({ placed: true, errors: [] })
  })

  it("never asks on an order with no frequency", async () => {
    const sdk = stubSdk(order([], "placed"))
    await placeOrderWithPaymentSessions({ ...params, order: order([session()]) })

    expect(sdk._create_subscriptions).not.toHaveBeenCalled()
    expect(sdk.update).not.toHaveBeenCalled()
  })
})
