import type { Order } from "@commercelayer/sdk"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PlaceOrderButtonPaymentSessions } from "#components/orders/PlaceOrderButtonPaymentSessions"
import { PaymentSetting } from "#components/payment_settings/PaymentSetting"
import {
  PaymentSettingExternalPayment,
  type PaymentSettingExternalPaymentChildrenProps,
  type PaymentSettingExternalSubmitOutcome,
} from "#components/payment_settings/PaymentSettingExternalPayment"
import { PaymentSettingRadioButton } from "#components/payment_settings/PaymentSettingRadioButton"
import CommerceLayerContext from "#context/CommerceLayerContext"
import OrderContext, { defaultOrderContext } from "#context/OrderContext"
import { resetExternalRedirectResume } from "#hooks/useExternalRedirectResume"
import { markExternalHandoff, readExternalHandoff } from "#utils/externalPayment"
import { resetPaymentGatewayStore } from "#utils/paymentGatewayStore"

const mocks = vi.hoisted(() => ({
  authorizeExternal: vi.fn(),
  authorizeGiftCards: vi.fn(),
  createPaymentSession: vi.fn(),
  discardPaymentSession: vi.fn(),
  placeOrder: vi.fn(),
}))

vi.mock("@commercelayer/core-components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@commercelayer/core-components")>()
  return {
    ...actual,
    authorizeExternalPaymentSession: mocks.authorizeExternal,
    authorizeGiftCardSessions: mocks.authorizeGiftCards,
    createPaymentSession: mocks.createPaymentSession,
    discardPaymentSession: mocks.discardPaymentSession,
    placeOrderWithPaymentSessions: mocks.placeOrder,
  }
})

/** The privacy-and-terms gate. */
const { permitted } = vi.hoisted(() => ({ permitted: { value: true } }))
vi.mock("#hooks/useCollectionPermitted", () => ({
  useCollectionPermitted: () => permitted.value,
  default: () => permitted.value,
}))

// A saved instrument is offered only to a signed-in customer, and the test
// token is not a real JWT.
const { guest } = vi.hoisted(() => ({ guest: { value: true } }))
vi.mock("#utils/isGuestToken", () => ({ isGuestToken: () => guest.value }))

const EXTERNAL = {
  id: "ps-external",
  type: "payment_setting_externals",
  name: "Mollie",
  session_url: "https://gateway.example/session",
  auto_place: true,
}

const ANSWER = { success: true, data: { id: "tr_1", checkout_url: "https://pay.example/tr_1" } }

function externalSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "session-ext",
    status: "unpaid",
    amount_cents: 5100,
    created_at: "2026-12-02T10:00:00Z",
    expires_at: "2026-12-02T11:00:00Z",
    response_data: ANSWER,
    payment_setting: EXTERNAL,
    ...overrides,
  }
}

const GIFT_CARD_SESSION = {
  id: "gc-1",
  status: "unpaid",
  amount_cents: 2000,
  payment_setting: { id: "ps-gc", type: "payment_setting_gift_cards" },
}

function order(overrides: Record<string, unknown> = {}): Partial<Order> {
  return {
    id: "order-1",
    status: "pending",
    total_amount_with_taxes_cents: 7100,
    available_payment_settings: [EXTERNAL],
    payment_sessions: [externalSession()],
    ...overrides,
  } as Partial<Order>
}

const getOrder = vi.fn()
const setOrderErrors = vi.fn()
const onPlaced = vi.fn()

function Wrapper({
  children,
  currentOrder,
}: {
  children: ReactNode
  currentOrder: Partial<Order>
}) {
  return (
    <CommerceLayerContext.Provider value={{ accessToken: "token" } as never}>
      <OrderContext.Provider
        value={
          {
            ...defaultOrderContext,
            order: currentOrder,
            include: ["payment_sessions.payment_setting", "payment_sessions.payment_authorization"],
            includeLoaded: {
              "payment_sessions.payment_setting": true,
              "payment_sessions.payment_authorization": true,
            },
            addResourceToInclude: vi.fn(),
            getOrder,
            setOrderErrors,
          } as never
        }
      >
        {children}
      </OrderContext.Provider>
    </CommerceLayerContext.Provider>
  )
}

let state: PaymentSettingExternalPaymentChildrenProps | undefined

function renderCheckout({
  currentOrder = order(),
  onSubmit,
}: {
  currentOrder?: Partial<Order>
  onSubmit?: () =>
    | PaymentSettingExternalSubmitOutcome
    | Promise<PaymentSettingExternalSubmitOutcome>
} = {}) {
  return render(
    <Wrapper currentOrder={currentOrder}>
      <PaymentSetting>
        <PaymentSettingRadioButton data-testid="radio" />
        <PaymentSettingExternalPayment {...(onSubmit != null ? { onSubmit } : {})}>
          {(props) => {
            state = props
            return <span data-testid="checkout-url">{String(props.responseData?.data ?? "")}</span>
          }}
        </PaymentSettingExternalPayment>
      </PaymentSetting>
      <PlaceOrderButtonPaymentSessions data-testid="place" label="Place order" onClick={onPlaced} />
    </Wrapper>
  )
}

async function clickPlace() {
  await act(async () => {
    fireEvent.click(screen.getByTestId("place"))
  })
}

async function authorizeThroughOwnControl() {
  let result:
    | Awaited<ReturnType<PaymentSettingExternalPaymentChildrenProps["authorize"]>>
    | undefined
  await act(async () => {
    result = await state?.authorize()
  })
  return result
}

beforeEach(() => {
  vi.clearAllMocks()
  resetPaymentGatewayStore()
  resetExternalRedirectResume()
  window.sessionStorage.clear()
  state = undefined
  permitted.value = true
  guest.value = true
  mocks.authorizeExternal.mockResolvedValue({ status: "authorized" })
  mocks.authorizeGiftCards.mockResolvedValue({ authorizedSessionIds: [], errors: [] })
  mocks.createPaymentSession.mockResolvedValue({ id: "session-new" })
  mocks.discardPaymentSession.mockResolvedValue(true)
  mocks.placeOrder.mockResolvedValue({ placed: true, order: order(), errors: [] })
  getOrder.mockResolvedValue(order())
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("<PaymentSettingExternalPayment> the session", () => {
  it("creates the session for the residual amount when the setting is selected", async () => {
    renderCheckout({
      currentOrder: order({
        payment_sessions: [{ ...GIFT_CARD_SESSION }],
      }),
    })

    await act(async () => {
      fireEvent.click(screen.getByTestId("radio"))
    })

    expect(mocks.createPaymentSession).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: "order-1",
        paymentSettingId: "ps-external",
        amountCents: 5100,
      })
    )
  })

  it("hands the gateway's answer and its expiry to the render prop", () => {
    renderCheckout()

    expect(state?.isSelected).toBe(true)
    expect(state?.responseData).toEqual(ANSWER)
    expect(state?.expiresAt).toBe("2026-12-02T11:00:00Z")
    expect(state?.callsSessionUrl).toBe(true)
  })

  it("says when the setting has no session_url, and hands over no answer", () => {
    const withoutSessionUrl = { ...EXTERNAL, session_url: null }
    renderCheckout({
      currentOrder: order({
        available_payment_settings: [withoutSessionUrl],
        payment_sessions: [
          externalSession({ response_data: {}, payment_setting: withoutSessionUrl }),
        ],
      }),
    })

    expect(state?.callsSessionUrl).toBe(false)
    expect(state?.responseData).toBeUndefined()
  })

  it("renders nothing for a setting that is not external", () => {
    const manual = { id: "ps-manual", type: "payment_setting_manuals" }
    renderCheckout({
      currentOrder: order({
        available_payment_settings: [manual],
        payment_sessions: [{ id: "session-manual", status: "unpaid", payment_setting: manual }],
      }),
    })

    expect(state).toBeUndefined()
  })
})

describe("<PaymentSettingExternalPayment> storing the instrument", () => {
  type Captured = { canSaveCard: boolean; setSaveCard: (value: boolean) => Promise<void> }

  function renderCapturing(setting: Record<string, unknown>) {
    const captured: { value?: Captured } = {}
    render(
      <Wrapper
        currentOrder={order({
          available_payment_settings: [setting],
          payment_sessions: [externalSession({ payment_setting: setting })],
        })}
      >
        <PaymentSetting>
          {({ canSaveCard, setSaveCard }) => {
            captured.value = { canSaveCard, setSaveCard }
            return null
          }}
        </PaymentSetting>
      </Wrapper>
    )
    return captured
  }

  it("sends the wallet flag for a signed-in customer on a setting with a token_url", async () => {
    guest.value = false
    const captured = renderCapturing({ ...EXTERNAL, token_url: "https://gateway.example/token" })

    expect(captured.value?.canSaveCard).toBe(true)
    await act(async () => {
      await captured.value?.setSaveCard(true)
    })
    expect(mocks.createPaymentSession).toHaveBeenCalledWith(
      expect.objectContaining({ paymentSettingId: "ps-external", vaulting: true })
    )
  })

  // The API refuses `vaulting: true` without a `token_url`.
  it("does not offer it without a token_url", () => {
    guest.value = false
    const captured = renderCapturing({ ...EXTERNAL, token_url: null })
    expect(captured.value?.canSaveCard).toBe(false)
  })

  it("does not offer it to a guest", () => {
    const captured = renderCapturing({ ...EXTERNAL, token_url: "https://gateway.example/token" })
    expect(captured.value?.canSaveCard).toBe(false)
  })

  it("never sends the flag on its own", async () => {
    guest.value = false
    renderCheckout({ currentOrder: order({ payment_sessions: [] }) })

    await act(async () => {
      fireEvent.click(screen.getByTestId("radio"))
    })

    expect(mocks.createPaymentSession).toHaveBeenCalledTimes(1)
    expect(mocks.createPaymentSession.mock.calls[0]?.[0]).not.toHaveProperty("vaulting")
  })
})

describe("<PaymentSettingExternalPayment> through the place button", () => {
  it("authorizes the session straight away without onSubmit, after the gift cards", async () => {
    renderCheckout({
      currentOrder: order({ payment_sessions: [{ ...GIFT_CARD_SESSION }, externalSession()] }),
    })

    await clickPlace()

    expect(mocks.authorizeExternal).toHaveBeenCalledWith(
      expect.objectContaining({ paymentSessionId: "session-ext" })
    )
    expect(mocks.authorizeGiftCards.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.authorizeExternal.mock.invocationCallOrder[0] as number
    )
    expect(mocks.placeOrder).toHaveBeenCalledTimes(1)
  })

  it("hands the answer to onSubmit and records the handoff before a redirect", async () => {
    const onSubmit = vi.fn(() => {
      // Written before the application sends the shopper away.
      expect(readExternalHandoff("order-1")).toBe("session-ext")
      return "redirect" as const
    })
    renderCheckout({ onSubmit })

    await clickPlace()

    expect(onSubmit).toHaveBeenCalledWith({
      responseData: ANSWER,
      expiresAt: "2026-12-02T11:00:00Z",
      paymentSession: expect.objectContaining({ id: "session-ext" }),
    })
    // The gift cards go before the shopper leaves.
    expect(mocks.authorizeGiftCards).toHaveBeenCalledTimes(1)
    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
    expect(mocks.placeOrder).not.toHaveBeenCalled()
    expect(readExternalHandoff("order-1")).toBe("session-ext")
  })

  it("authorizes and places once the application collected on the page", async () => {
    renderCheckout({ onSubmit: () => "collected" })

    await clickPlace()

    expect(mocks.authorizeExternal).toHaveBeenCalledTimes(1)
    expect(mocks.placeOrder).toHaveBeenCalledTimes(1)
    expect(readExternalHandoff("order-1")).toBeUndefined()
  })

  it("stops without a word when the application says the shopper has not finished", async () => {
    renderCheckout({ onSubmit: () => "incomplete" })

    await clickPlace()

    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
    expect(mocks.placeOrder).not.toHaveBeenCalled()
    expect(readExternalHandoff("order-1")).toBeUndefined()
  })

  it("places nothing while the gateway settles an asynchronous payment, and says so", async () => {
    mocks.authorizeExternal.mockResolvedValue({ status: "processing" })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    renderCheckout()

    await clickPlace()

    expect(mocks.placeOrder).not.toHaveBeenCalled()
    expect(mocks.discardPaymentSession).not.toHaveBeenCalled()
    expect(state?.isProcessing).toBe(true)
    // `auto_place` is on: the API places the order when the outcome arrives.
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("auto_place"))
  })

  it("warns when an asynchronous payment cannot place the order", async () => {
    mocks.authorizeExternal.mockResolvedValue({ status: "processing" })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const manualPlace = { ...EXTERNAL, auto_place: false }
    renderCheckout({
      currentOrder: order({
        available_payment_settings: [manualPlace],
        payment_sessions: [externalSession({ payment_setting: manualPlace })],
      }),
    })

    await clickPlace()

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("auto_place"))
  })

  it("reads a processing authorization back from the order after a reload", () => {
    renderCheckout({
      currentOrder: order({
        payment_sessions: [
          externalSession({ payment_authorization: { id: "auth-1", status: "processing" } }),
        ],
      }),
    })

    expect(state?.isProcessing).toBe(true)
  })

  it("does not ask the gateway twice for a session it is still settling", async () => {
    renderCheckout({
      currentOrder: order({
        payment_sessions: [
          externalSession({ payment_authorization: { id: "auth-1", status: "processing" } }),
        ],
      }),
    })

    await clickPlace()

    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
    expect(mocks.placeOrder).not.toHaveBeenCalled()
  })

  it("clears the burnt session and reports a failed authorization", async () => {
    mocks.authorizeExternal.mockResolvedValue({ status: "refused", code: "failed" })
    renderCheckout()

    await clickPlace()

    expect(mocks.placeOrder).not.toHaveBeenCalled()
    expect(mocks.discardPaymentSession).toHaveBeenCalledWith(
      expect.objectContaining({ paymentSessionId: "session-ext" })
    )
    expect(setOrderErrors).toHaveBeenCalledWith([
      expect.objectContaining({ resource: "orders", meta: { error: "failed" } }),
    ])
  })
})

describe("<PaymentSettingExternalPayment> authorize()", () => {
  it("charges the gift cards first, then authorizes, and the place button places", async () => {
    mocks.authorizeGiftCards.mockResolvedValue({ authorizedSessionIds: ["gc-1"], errors: [] })
    renderCheckout({
      currentOrder: order({ payment_sessions: [{ ...GIFT_CARD_SESSION }, externalSession()] }),
    })

    const result = await authorizeThroughOwnControl()

    expect(result).toEqual({ status: "authorized" })
    expect(mocks.authorizeGiftCards.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.authorizeExternal.mock.invocationCallOrder[0] as number
    )
    await waitFor(() => {
      expect(mocks.placeOrder).toHaveBeenCalledTimes(1)
    })
    expect(onPlaced).toHaveBeenCalledWith(expect.objectContaining({ placed: true }))
  })

  it("stops on a refused gift card, and refetches the order for the cards it charged", async () => {
    mocks.authorizeGiftCards.mockResolvedValue({
      authorizedSessionIds: ["gc-1"],
      errors: [{ message: "Insufficient balance", meta: { error: "GiftCardRefused" } }],
    })
    renderCheckout({
      currentOrder: order({ payment_sessions: [{ ...GIFT_CARD_SESSION }, externalSession()] }),
    })

    const result = await authorizeThroughOwnControl()

    expect(result).toMatchObject({ status: "gift_card_refused", code: "GiftCardRefused" })
    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
    expect(mocks.placeOrder).not.toHaveBeenCalled()
    // The first card is charged: the next attempt must not start from an order
    // that still shows it unpaid.
    expect(getOrder).toHaveBeenCalledWith("order-1")
    // Nothing was asked of the gateway, so the session is not burnt.
    expect(mocks.discardPaymentSession).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(state?.lastErrorCode).toBe("GiftCardRefused")
    })
  })

  it("does not start another attempt until the order is brought up to date", async () => {
    mocks.authorizeGiftCards.mockResolvedValue({
      authorizedSessionIds: ["gc-1"],
      errors: [{ message: "Insufficient balance" }],
    })
    getOrder.mockRejectedValue(new Error("offline"))
    renderCheckout({
      currentOrder: order({ payment_sessions: [{ ...GIFT_CARD_SESSION }, externalSession()] }),
    })

    await authorizeThroughOwnControl()
    mocks.authorizeGiftCards.mockClear()
    const retry = await authorizeThroughOwnControl()

    expect(retry).toMatchObject({ status: "gift_card_refused", code: "OrderNotReconciled" })
    expect(mocks.authorizeGiftCards).not.toHaveBeenCalled()
  })

  it("reports a processing payment and places nothing", async () => {
    mocks.authorizeExternal.mockResolvedValue({ status: "processing" })
    renderCheckout()

    const result = await authorizeThroughOwnControl()

    expect(result).toEqual({ status: "processing" })
    expect(state?.isProcessing).toBe(true)
    expect(mocks.placeOrder).not.toHaveBeenCalled()
  })

  it("reports a failed authorization through the place button, which clears the session", async () => {
    mocks.authorizeExternal.mockResolvedValue({ status: "refused", code: "failed" })
    renderCheckout()

    const result = await authorizeThroughOwnControl()

    expect(result).toEqual({ status: "refused", code: "failed" })
    await waitFor(() => {
      expect(mocks.discardPaymentSession).toHaveBeenCalled()
    })
    expect(setOrderErrors).toHaveBeenCalledWith([
      expect.objectContaining({ meta: { error: "failed" } }),
    ])
    expect(mocks.placeOrder).not.toHaveBeenCalled()
  })

  it("does not authorize a session the gateway is still settling", async () => {
    renderCheckout({
      currentOrder: order({
        payment_sessions: [
          externalSession({ payment_authorization: { id: "auth-1", status: "processing" } }),
        ],
      }),
    })

    const result = await authorizeThroughOwnControl()

    expect(result).toEqual({ status: "processing" })
    expect(mocks.authorizeGiftCards).not.toHaveBeenCalled()
    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
  })

  it("charges nothing while the terms are not accepted", async () => {
    permitted.value = false
    renderCheckout()

    const result = await authorizeThroughOwnControl()

    expect(result).toEqual({ status: "not_permitted", code: "TermsNotAccepted" })
    expect(mocks.authorizeGiftCards).not.toHaveBeenCalled()
    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
  })
})

describe("<PaymentSettingExternalPayment> back from a redirect", () => {
  it("authorizes the session handed off, and places the order", async () => {
    markExternalHandoff("order-1", "session-ext")
    // An older attempt's burnt session sits next to it.
    renderCheckout({
      currentOrder: order({
        payment_sessions: [
          externalSession({
            id: "session-old",
            created_at: "2026-12-02T09:00:00Z",
            payment_authorization: { id: "auth-0", status: "failed" },
          }),
          externalSession(),
        ],
      }),
    })

    await waitFor(() => {
      expect(mocks.placeOrder).toHaveBeenCalledTimes(1)
    })
    expect(mocks.authorizeExternal).toHaveBeenCalledTimes(1)
    expect(mocks.authorizeExternal).toHaveBeenCalledWith(
      expect.objectContaining({ paymentSessionId: "session-ext" })
    )
    expect(readExternalHandoff("order-1")).toBeUndefined()
  })

  it("does nothing on a plain reload, with no handoff recorded", async () => {
    renderCheckout()

    await act(async () => {})

    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
    expect(mocks.placeOrder).not.toHaveBeenCalled()
  })

  it("fails cleanly when the handed-off session is gone", async () => {
    markExternalHandoff("order-1", "session-deleted")
    renderCheckout()

    await act(async () => {})

    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
    expect(mocks.placeOrder).not.toHaveBeenCalled()
    expect(setOrderErrors).not.toHaveBeenCalledWith([expect.anything()])
    expect(readExternalHandoff("order-1")).toBeUndefined()
  })

  it.each(["succeeded", "pending"])(
    "places a session the API authorized while the shopper was away (%s)",
    async (authorizationStatus) => {
      // The gateway's webhook beat the shopper back, and the API authorized the
      // session itself. Authorizing again would ask the gateway for the money
      // twice; the order still has to be placed, and before nothing reported it.
      markExternalHandoff("order-1", "session-ext")
      renderCheckout({
        currentOrder: order({
          payment_sessions: [
            externalSession({
              status: authorizationStatus === "succeeded" ? "authorized" : "unpaid",
              payment_authorization: { id: "auth-1", status: authorizationStatus },
            }),
          ],
        }),
      })

      await waitFor(() => {
        expect(mocks.placeOrder).toHaveBeenCalledTimes(1)
      })
      expect(mocks.authorizeExternal).not.toHaveBeenCalled()
      expect(readExternalHandoff("order-1")).toBeUndefined()
    }
  )

  it("leaves a processing authorization for the API to settle and place", async () => {
    markExternalHandoff("order-1", "session-ext")
    renderCheckout({
      currentOrder: order({
        payment_sessions: [
          externalSession({ payment_authorization: { id: "auth-1", status: "processing" } }),
        ],
      }),
    })

    await act(async () => {})

    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
    expect(mocks.placeOrder).not.toHaveBeenCalled()
  })

  it("leaves an order the API already placed alone", async () => {
    markExternalHandoff("order-1", "session-ext")
    renderCheckout({ currentOrder: order({ status: "placed" }) })

    await act(async () => {})

    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
    expect(mocks.placeOrder).not.toHaveBeenCalled()
  })

  it("waits for the sessions' settings before reading the handoff", async () => {
    markExternalHandoff("order-1", "session-ext")
    renderCheckout({
      currentOrder: order({ payment_sessions: [externalSession({ payment_setting: undefined })] }),
    })

    await act(async () => {})

    expect(mocks.authorizeExternal).not.toHaveBeenCalled()
    expect(readExternalHandoff("order-1")).toBe("session-ext")
  })

  it("places nothing when the gateway is still settling the payment", async () => {
    markExternalHandoff("order-1", "session-ext")
    mocks.authorizeExternal.mockResolvedValue({ status: "processing" })
    renderCheckout()

    await waitFor(() => {
      expect(mocks.authorizeExternal).toHaveBeenCalledTimes(1)
    })
    await act(async () => {})

    expect(mocks.placeOrder).not.toHaveBeenCalled()
    expect(mocks.discardPaymentSession).not.toHaveBeenCalled()
  })

  it("reports a shopper who came back without paying, and clears the session", async () => {
    markExternalHandoff("order-1", "session-ext")
    mocks.authorizeExternal.mockResolvedValue({ status: "refused", code: "failed" })
    renderCheckout()

    await waitFor(() => {
      expect(mocks.discardPaymentSession).toHaveBeenCalledWith(
        expect.objectContaining({ paymentSessionId: "session-ext" })
      )
    })
    expect(setOrderErrors).toHaveBeenCalledWith([
      expect.objectContaining({ resource: "orders", meta: { error: "failed" } }),
    ])
    expect(mocks.placeOrder).not.toHaveBeenCalled()
  })
})
