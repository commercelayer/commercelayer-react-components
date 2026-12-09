import type { Order, PaymentSession } from "@commercelayer/sdk"
import { beforeEach, describe, expect, it } from "vitest"
import { getHandoffSnapshot, resetPaymentGatewayStore } from "#utils/paymentGatewayStore"
import { reportAuthorizedWhileAway } from "#utils/redirectResume"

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
