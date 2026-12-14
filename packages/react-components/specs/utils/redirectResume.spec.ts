import type { Order, PaymentSession } from "@commercelayer/sdk"
import { beforeEach, describe, expect, it } from "vitest"
import { getHandoffSnapshot, resetPaymentGatewayStore } from "#utils/paymentGatewayStore"
import {
  findReturnedSession,
  reportAuthorizedWhileAway,
  reportRefusedWhileAway,
} from "#utils/redirectResume"

function order(status?: string): Order {
  return { id: "order-1", status } as unknown as Order
}

function session(authorizationStatus?: string): PaymentSession {
  return {
    id: "session-1",
    payment_authorization:
      authorizationStatus == null ? null : { id: "auth-1", status: authorizationStatus },
  } as unknown as PaymentSession
}

beforeEach(() => {
  resetPaymentGatewayStore()
})

describe("reportAuthorizedWhileAway", () => {
  it.each(["succeeded", "pending"])(
    "reports the collection done for a %s authorization",
    (authorizationStatus) => {
      reportAuthorizedWhileAway(order("pending"), session(authorizationStatus))
      expect(getHandoffSnapshot("order-1").collectedOutOfBand).toBe("done")
    }
  )

  it.each([
    ["processing", "an asynchronous gateway settles it, and the API places the order"],
    ["requires_action", "it waits for the shopper"],
    ["failed", "the session is burnt"],
    [undefined, "nothing has been authorized"],
  ])("reports nothing for a %s authorization: %s", (authorizationStatus) => {
    reportAuthorizedWhileAway(order("pending"), session(authorizationStatus))
    expect(getHandoffSnapshot("order-1").collectedOutOfBand).toBe("no")
  })

  it.each(["draft", "pending", undefined])("reports for an order in %s", (status) => {
    reportAuthorizedWhileAway(order(status), session("succeeded"))
    expect(getHandoffSnapshot("order-1").collectedOutOfBand).toBe("done")
  })

  it.each(["placed", "approved", "cancelled"])(
    "reports nothing for an order already %s",
    (status) => {
      reportAuthorizedWhileAway(order(status), session("succeeded"))
      expect(getHandoffSnapshot("order-1").collectedOutOfBand).toBe("no")
    }
  )
})

describe("reportRefusedWhileAway", () => {
  it("reports the collection failed, with the message the place button shows", () => {
    reportRefusedWhileAway(order("pending"))
    const { collectedOutOfBand, errors } = getHandoffSnapshot("order-1")
    expect(collectedOutOfBand).toBe("failed")
    expect(errors[0]).toMatchObject({
      resource: "orders",
      message: "The payment was not completed.",
      meta: { error: "declined" },
    })
  })

  it("reports nothing for an order already placed", () => {
    reportRefusedWhileAway(order("placed"))
    expect(getHandoffSnapshot("order-1").collectedOutOfBand).toBe("no")
  })
})

describe("findReturnedSession", () => {
  const GATEWAY = { id: "ps-gw", type: "payment_setting_gateway" }
  const OTHER = { id: "ps-other", type: "payment_setting_other" }

  function gatewaySession(
    id: string,
    authorizationStatus?: string,
    setting: typeof GATEWAY = GATEWAY
  ): PaymentSession {
    return {
      id,
      status: "unpaid",
      created_at: `2026-12-09T10:00:0${id.length % 10}Z`,
      payment_setting: setting,
      payment_authorization:
        authorizationStatus == null ? null : { id: `auth-${id}`, status: authorizationStatus },
    } as unknown as PaymentSession
  }

  const isGateway = (session: PaymentSession) => session.payment_setting?.type === GATEWAY.type
  const named = (id: string) => (session: PaymentSession) => session.id === id

  function withSessions(sessions: PaymentSession[]): Order {
    return { id: "order-1", payment_sessions: sessions } as unknown as Order
  }

  it("returns the current session when it is the gateway's", () => {
    const current = gatewaySession("s-current")
    expect(findReturnedSession(withSessions([current]), isGateway, named("s-x"))?.id).toBe(
      "s-current"
    )
  })

  it("finds the refused session the return names, once nothing is current", () => {
    const refused = gatewaySession("s-refused", "failed")
    expect(findReturnedSession(withSessions([refused]), isGateway, named("s-refused"))?.id).toBe(
      "s-refused"
    )
  })

  it("does not return a refused session the return does not name", () => {
    const refused = gatewaySession("s-refused", "failed")
    expect(findReturnedSession(withSessions([refused]), isGateway, named("s-x"))).toBeUndefined()
  })

  it("does not look for a refused session when the return names none", () => {
    const refused = gatewaySession("s-refused", "failed")
    expect(findReturnedSession(withSessions([refused]), isGateway)).toBeUndefined()
  })

  it("does not return a refused session of another gateway", () => {
    const refused = gatewaySession("s-refused", "failed", OTHER)
    expect(
      findReturnedSession(withSessions([refused]), isGateway, named("s-refused"))
    ).toBeUndefined()
  })
})
