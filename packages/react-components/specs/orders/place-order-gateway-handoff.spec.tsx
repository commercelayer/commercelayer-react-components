import type { Order } from "@commercelayer/sdk"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { PlaceOrderButtonPaymentSessions } from "#components/orders/PlaceOrderButtonPaymentSessions"
import CommerceLayerContext from "#context/CommerceLayerContext"
import OrderContext, { defaultOrderContext } from "#context/OrderContext"
import {
  type PaymentGatewaySubmitResult,
  registerGatewayCollection,
  registerHostCollection,
  resetPaymentGatewayStore,
  setCollecting,
  setOutOfBandCollection,
} from "#utils/paymentGatewayStore"
import { resetTermsAcceptanceStore } from "#utils/termsAcceptanceStore"

const { authorizeGiftCardsMock, discardPaymentSessionMock, placeOrderMock, refundGiftCardsMock } =
  vi.hoisted(() => ({
    authorizeGiftCardsMock: vi.fn(),
    discardPaymentSessionMock: vi.fn(),
    placeOrderMock: vi.fn(),
    refundGiftCardsMock: vi.fn(),
  }))

vi.mock("@commercelayer/core-components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@commercelayer/core-components")>()
  return {
    ...actual,
    authorizeGiftCardSessions: authorizeGiftCardsMock,
    discardPaymentSession: discardPaymentSessionMock,
    placeOrderWithPaymentSessions: placeOrderMock,
    refundGiftCardSessions: refundGiftCardsMock,
  }
})

vi.mock("#utils/organization", () => ({ useOrganizationConfig: () => ({ urls: {} }) }))

const ADYEN = { id: "ps-adyen", type: "payment_setting_adyens" }
function orderWithCard(overrides: Partial<Order> = {}): Partial<Order> {
  return {
    id: "order-1",
    status: "pending",
    total_amount_with_taxes_cents: 7100,
    available_payment_settings: [ADYEN],
    payment_sessions: [{ id: "session-adyen", status: "unpaid", payment_setting: ADYEN }],
    ...overrides,
  } as Partial<Order>
}

const setOrderErrors = vi.fn()
const getOrder = vi.fn()

function Wrapper({
  children,
  currentOrder,
}: {
  children: ReactNode
  currentOrder?: Partial<Order> | null
}) {
  return (
    <CommerceLayerContext.Provider value={{ accessToken: "token" } as never}>
      <OrderContext.Provider
        value={
          {
            ...defaultOrderContext,
            order: currentOrder ?? undefined,
            setOrderErrors,
            getOrder,
          } as never
        }
      >
        {children}
      </OrderContext.Provider>
    </CommerceLayerContext.Provider>
  )
}

/** Stands in for a card gateway: registers a host collection, answers on demand. */
function useFakeGateway(result: PaymentGatewaySubmitResult) {
  const submit = vi.fn(async () => result)
  registerHostCollection("order-1", submit)
  return submit
}

async function clickPlace() {
  await act(async () => {
    fireEvent.click(screen.getByTestId("place"))
  })
}

function renderButton(currentOrder: Partial<Order> | null = orderWithCard()) {
  return render(
    <Wrapper currentOrder={currentOrder}>
      <PlaceOrderButtonPaymentSessions data-testid="place" label="Place order" />
    </Wrapper>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  resetPaymentGatewayStore()
  resetTermsAcceptanceStore()
  authorizeGiftCardsMock.mockResolvedValue({ authorizedSessionIds: [], errors: [] })
  refundGiftCardsMock.mockResolvedValue({ refundedSessionIds: [], errors: [], timedOut: false })
  discardPaymentSessionMock.mockResolvedValue(true)
  placeOrderMock.mockResolvedValue({ placed: true, order: orderWithCard(), errors: [] })
  getOrder.mockResolvedValue(orderWithCard())
})

describe("the button as the pay button", () => {
  it("asks the gateway to collect before placing the order", async () => {
    const submit = useFakeGateway({ status: "completed" })
    renderButton()

    await clickPlace()

    expect(submit).toHaveBeenCalledTimes(1)
    expect(placeOrderMock).toHaveBeenCalledTimes(1)
    // Collect first, place second.
    expect(submit.mock.invocationCallOrder[0]).toBeLessThan(
      placeOrderMock.mock.invocationCallOrder[0] as number
    )
  })

  it("places without asking anyone when no gateway has registered", async () => {
    // A manual or gift-card-only order. The handoff is empty and the sequence
    // is exactly what it was before.
    renderButton()

    await clickPlace()

    expect(authorizeGiftCardsMock).not.toHaveBeenCalled()
    expect(placeOrderMock).toHaveBeenCalledTimes(1)
  })

  it("charges the gift cards before the card, and refetches in between", async () => {
    // Gift cards are charged before the gateway takes any money: aborting on a
    // failed gift card is simple, while settling a partially-paid order is a
    // flow the library does not implement. Refetching matters: the
    // place sequence skips already-authorized sessions by reading the order it
    // is handed, so a stale copy would take the money twice.
    const submit = useFakeGateway({ status: "completed" })
    authorizeGiftCardsMock.mockResolvedValue({ authorizedSessionIds: ["gc-1"], errors: [] })
    renderButton()

    await clickPlace()

    const authorizeCall = authorizeGiftCardsMock.mock.invocationCallOrder[0] as number
    const refetchCall = getOrder.mock.invocationCallOrder[0] as number
    const submitCall = submit.mock.invocationCallOrder[0] as number
    expect(authorizeCall).toBeLessThan(refetchCall)
    expect(refetchCall).toBeLessThan(submitCall)
  })

  it("hands the place sequence the order as it is once the gateway has collected", async () => {
    // The Braintree component authorizes the session itself, and Adyen's
    // webhook can authorize it before the Drop-in answers. The copy from before
    // the payment shows the session unpaid, so the sequence would authorize it a
    // second time.
    const submit = useFakeGateway({ status: "completed" })
    const collected = orderWithCard({
      payment_sessions: [
        {
          id: "session-adyen",
          status: "paid",
          payment_setting: ADYEN,
          payment_authorization: { status: "succeeded" },
        },
      ] as never,
    })
    getOrder.mockResolvedValue(collected)
    renderButton()

    await clickPlace()

    const submitCall = submit.mock.invocationCallOrder[0] as number
    const refetchCall = getOrder.mock.invocationCallOrder[0] as number
    expect(submitCall).toBeLessThan(refetchCall)
    expect(placeOrderMock.mock.calls[0]?.[0].order).toBe(collected)
  })

  it("stops before the card when a gift card is refused", async () => {
    const submit = useFakeGateway({ status: "completed" })
    authorizeGiftCardsMock.mockResolvedValue({
      authorizedSessionIds: [],
      errors: [{ code: "VALIDATION_ERROR", message: "Gift card balance is insufficient." }],
    })
    renderButton()

    await clickPlace()

    expect(submit).not.toHaveBeenCalled()
    expect(placeOrderMock).not.toHaveBeenCalled()
    expect(setOrderErrors).toHaveBeenCalledWith([
      expect.objectContaining({ message: "Gift card balance is insufficient." }),
    ])
  })

  it("gives the gateway a longer placeability budget than a local job", async () => {
    // The wait is a webhook round trip through a third party, not one background job.
    useFakeGateway({ status: "completed" })
    renderButton()

    await clickPlace()

    const args = placeOrderMock.mock.calls[0]?.[0]
    expect(args.attempts).toBe(20)
    expect(args.intervalMs).toBe(1000)
  })

  it("honours an explicit budget over the gateway default", async () => {
    useFakeGateway({ status: "completed" })
    render(
      <Wrapper currentOrder={orderWithCard()}>
        <PlaceOrderButtonPaymentSessions
          data-testid="place"
          placeableAttempts={3}
          placeableIntervalMs={50}
        />
      </Wrapper>
    )

    await clickPlace()

    const args = placeOrderMock.mock.calls[0]?.[0]
    expect(args.attempts).toBe(3)
    expect(args.intervalMs).toBe(50)
  })
})

describe("when the gateway does not complete", () => {
  it("says nothing when the form is incomplete", async () => {
    // The gateway is showing its own validation. Reporting an error on top of
    // it would tell the shopper something failed when nothing was attempted.
    useFakeGateway({ status: "incomplete" })
    renderButton()

    await clickPlace()

    expect(placeOrderMock).not.toHaveBeenCalled()
    expect(setOrderErrors).toHaveBeenCalledWith([])
    expect(setOrderErrors).toHaveBeenCalledTimes(1)
    expect(discardPaymentSessionMock).not.toHaveBeenCalled()
  })

  it("burns the session on a refusal and leaves the gift cards charged", async () => {
    // Deliberately no rollback. A refused card is the ordinary failure of a
    // checkout and the shopper tries another one — giving their credit back
    // here destroys what the next attempt needs, and they cannot re-apply it
    // while anything is authorized. Removing a card is theirs to ask for.
    authorizeGiftCardsMock.mockResolvedValue({ authorizedSessionIds: ["gc-1"], errors: [] })
    useFakeGateway({ status: "failed", code: "Refused" })
    renderButton()

    await clickPlace()

    expect(refundGiftCardsMock).not.toHaveBeenCalled()
    expect(discardPaymentSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({ paymentSessionId: "session-adyen" })
    )
    expect(placeOrderMock).not.toHaveBeenCalled()
    // `resource: "orders"` is load-bearing, not descriptive: `<Errors>` matches
    // on it, so tagging this `payment_methods` — which reads better — hid the
    // one message telling the shopper their card was refused.
    expect(setOrderErrors).toHaveBeenCalledWith([
      expect.objectContaining({
        resource: "orders",
        message: "Refused",
        meta: { error: "Refused" },
      }),
    ])
  })

  it("leaves even the burnt session alone when the outcome is unknown", async () => {
    // The payment may have gone through, and the session is the record the
    // gateway's webhook settles against — deleting it would orphan the charge.
    authorizeGiftCardsMock.mockResolvedValue({ authorizedSessionIds: ["gc-1"], errors: [] })
    useFakeGateway({ status: "unknown", code: "NETWORK_ERROR" })
    renderButton()

    await clickPlace()

    expect(refundGiftCardsMock).not.toHaveBeenCalled()
    expect(discardPaymentSessionMock).not.toHaveBeenCalled()
    expect(setOrderErrors).toHaveBeenCalledWith([
      expect.objectContaining({ resource: "orders", meta: { error: "NETWORK_ERROR" } }),
    ])
  })

  it("places nothing and reports nothing while an asynchronous gateway settles the payment", async () => {
    // The session stays unpaid until the gateway reports back, so `_placeable`
    // could only refuse for want of coverage. The API places the order then.
    useFakeGateway({ status: "processing" })
    renderButton()

    await clickPlace()

    expect(placeOrderMock).not.toHaveBeenCalled()
    expect(discardPaymentSessionMock).not.toHaveBeenCalled()
    expect(setOrderErrors).not.toHaveBeenCalledWith([expect.anything()])
    expect(getOrder).toHaveBeenCalledWith("order-1")
  })
})

describe("when the method owns its own button", () => {
  it("renders disabled, because our own route leads nowhere", async () => {
    // `dropin.submit()` on PayPal is IMPLEMENTATION_ERROR and no payment, so a
    // live button would offer a second route to one action and ours would fail.
    // Disabled rather than hidden: the reason is on the handoff, for the
    // application to word.
    const place = () => screen.getByTestId("place") as HTMLButtonElement

    // Nothing registered, so this order is one our button can place: the
    // assertion below is about the gateway and not about the order.
    const { unmount } = renderButton()
    await waitFor(() => {
      expect(place().disabled).toBe(false)
    })
    unmount()

    registerGatewayCollection("order-1")
    renderButton()
    await waitFor(() => {
      expect(place().disabled).toBe(true)
    })
  })

  it("collects nothing and places nothing if it is clicked anyway", async () => {
    // A guard, not a branch: a consumer can pass `disabled={false}`, and an
    // earlier bug had a gateway registering from a card it was not selected in.
    registerGatewayCollection("order-1")
    render(
      <Wrapper currentOrder={orderWithCard()}>
        <PlaceOrderButtonPaymentSessions data-testid="place" label="Place order" disabled={false} />
      </Wrapper>
    )

    await clickPlace()

    expect(authorizeGiftCardsMock).not.toHaveBeenCalled()
    expect(placeOrderMock).not.toHaveBeenCalled()
  })

  it("places the order once the gateway's own button has collected", async () => {
    // The same mechanism as a redirect return: money taken, no click of ours,
    // order still to place. The gift cards were charged inside PayPal's own
    // click, so nothing is authorized here.
    registerGatewayCollection("order-1")
    renderButton()

    await act(async () => {
      setOutOfBandCollection("order-1", "done")
    })

    await waitFor(() => {
      expect(placeOrderMock).toHaveBeenCalledTimes(1)
    })
  })
})

describe("while another route is collecting", () => {
  // A wallet's sheet is open, or its gift cards are being charged: a card
  // payment now would race it to the same Payment Session.
  it("renders disabled, and comes back once that route lets go", async () => {
    useFakeGateway({ status: "completed" })
    const place = () => screen.getByTestId("place") as HTMLButtonElement
    renderButton()
    await waitFor(() => {
      expect(place().disabled).toBe(false)
    })

    act(() => {
      setCollecting("order-1", true)
    })
    await waitFor(() => {
      expect(place().disabled).toBe(true)
    })

    act(() => {
      setCollecting("order-1", false)
    })
    await waitFor(() => {
      expect(place().disabled).toBe(false)
    })
  })

  it("collects nothing if it is clicked anyway", async () => {
    const submit = useFakeGateway({ status: "completed" })
    setCollecting("order-1", true)
    render(
      <Wrapper currentOrder={orderWithCard()}>
        <PlaceOrderButtonPaymentSessions data-testid="place" label="Place order" disabled={false} />
      </Wrapper>
    )

    await clickPlace()

    expect(authorizeGiftCardsMock).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
    expect(placeOrderMock).not.toHaveBeenCalled()
  })
})

describe("returning from a 3DS redirect", () => {
  it("places the order without a click, and without asking for the terms again", async () => {
    // Acceptance did not survive the navigation, and the money is already
    // taken — asking again would leave anyone who declines with a paid,
    // unplaced order. Acceptance happened before the redirect, or the button
    // was never clickable.
    renderButton()
    expect(placeOrderMock).not.toHaveBeenCalled()

    await act(async () => {
      setOutOfBandCollection("order-1", "done")
    })

    await waitFor(() => {
      expect(placeOrderMock).toHaveBeenCalledTimes(1)
    })
  })

  it("places once, however many times the phase is republished", async () => {
    renderButton()

    await act(async () => {
      setOutOfBandCollection("order-1", "done")
    })
    await waitFor(() => {
      expect(placeOrderMock).toHaveBeenCalledTimes(1)
    })
    await act(async () => {
      setOutOfBandCollection("order-1", "no")
      setOutOfBandCollection("order-1", "done")
    })

    expect(placeOrderMock).toHaveBeenCalledTimes(1)
  })

  it("reports a refused redirect and burns the session, but refunds nothing", async () => {
    // Which gift cards this attempt charged was lost with the page, so giving
    // them back could take money for a payment that is still settling.
    renderButton()

    await act(async () => {
      setOutOfBandCollection("order-1", "failed", [
        { code: "PAYMENT_INTENT_AUTHENTICATION_FAILURE", message: "Refused" },
      ])
    })

    await waitFor(() => {
      expect(discardPaymentSessionMock).toHaveBeenCalled()
    })
    expect(setOrderErrors).toHaveBeenCalledWith([expect.objectContaining({ message: "Refused" })])
    expect(refundGiftCardsMock).not.toHaveBeenCalled()
    expect(placeOrderMock).not.toHaveBeenCalled()
  })

  // A refusal is the ordinary end of an attempt, not of the checkout: the
  // shopper picks the method again and pays through the same wallet on the
  // same page. Hearing only the first outcome ever left the second attempt's
  // money taken and the order never placed.
  it("places a later attempt that succeeds after a refusal", async () => {
    renderButton()

    await act(async () => {
      setOutOfBandCollection("order-1", "failed", [
        { code: "PAYMENT_INTENT_AUTHENTICATION_FAILURE", message: "declined" },
      ])
    })
    await waitFor(() => {
      expect(discardPaymentSessionMock).toHaveBeenCalledTimes(1)
    })

    await act(async () => {
      setOutOfBandCollection("order-1", "in-progress")
    })
    await act(async () => {
      setOutOfBandCollection("order-1", "done")
    })

    await waitFor(() => {
      expect(placeOrderMock).toHaveBeenCalledTimes(1)
    })
  })

  it("reports a second refusal once the phase has moved on from the first", async () => {
    renderButton()

    await act(async () => {
      setOutOfBandCollection("order-1", "failed", [
        { code: "PAYMENT_INTENT_AUTHENTICATION_FAILURE", message: "first" },
      ])
    })
    await act(async () => {
      setOutOfBandCollection("order-1", "in-progress")
    })
    await act(async () => {
      setOutOfBandCollection("order-1", "failed", [
        { code: "PAYMENT_INTENT_AUTHENTICATION_FAILURE", message: "second" },
      ])
    })

    await waitFor(() => {
      expect(setOrderErrors).toHaveBeenCalledWith([expect.objectContaining({ message: "second" })])
    })
    expect(discardPaymentSessionMock).toHaveBeenCalledTimes(2)
  })

  it("shows the button as busy while the redirect is being completed", async () => {
    renderButton()

    await act(async () => {
      setOutOfBandCollection("order-1", "in-progress")
    })

    expect((screen.getByTestId("place") as HTMLButtonElement).disabled).toBe(true)
  })
})
