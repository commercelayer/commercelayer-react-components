import { findCurrentPaymentSession, hasFailedAuthorization } from "@commercelayer/core-components"
import type { Order, PaymentSession } from "@commercelayer/sdk"
import type { BaseError } from "#typings/errors"
import { setOutOfBandCollection } from "#utils/paymentGatewayStore"

/**
 * Authorization states that leave nothing but the place to do.
 *
 * `succeeded` has taken the money. `pending` is in flight and settles on its
 * own; the place sequence waits for it. `processing` is not here: an
 * asynchronous gateway settles it, possibly days later, and the API places the
 * order through `auto_place` when it does. Nor is `requires_action`, which
 * waits for the shopper.
 */
const TAKEN_UP_STATUSES: readonly string[] = ["pending", "succeeded"]

/** Whether the order can still be placed, so a return is still worth reporting. */
function isStillOpen(order: Order): boolean {
  return order.status == null || order.status === "draft" || order.status === "pending"
}

/**
 * The session a gateway return belongs to.
 *
 * The current session, when it is the gateway's. Without one, the session the
 * return names, but only once that session is burnt: the gateway's webhook can
 * reach the API before the shopper is back, and a refusal then leaves the
 * session with a failed authorization, which takes it out of the current
 * selection. Any other session the return names was replaced while the shopper
 * was away, and is not ours to finish.
 *
 * `isNamed` tells whether a session is the one the return's own parameters
 * name. Leave it out when the return names none.
 */
export function findReturnedSession(
  order: Order,
  isGatewaySession: (session: PaymentSession) => boolean,
  isNamed?: (session: PaymentSession) => boolean
): PaymentSession | undefined {
  const current = findCurrentPaymentSession({ paymentSessions: order.payment_sessions })
  if (current != null && isGatewaySession(current)) return current
  if (isNamed == null) return undefined
  return (order.payment_sessions ?? []).find(
    (session) => isGatewaySession(session) && hasFailedAuthorization(session) && isNamed(session)
  )
}

/**
 * Finish a return whose payment the API authorized while the shopper was on
 * their way back.
 *
 * The gateway's webhook can reach the API before the shopper's browser reaches
 * the checkout. The API then authorizes the session itself, so when the order
 * is read the session already carries an authorization nobody on this page
 * created. Nothing is left to do with the gateway, but the order still has to
 * be placed, and placing is `<PlaceOrderButton>`'s: the collection is reported
 * `done`. The place sequence skips a session that already has a live
 * authorization, so the payment is never authorized twice.
 *
 * Reports nothing when the authorization is in any other state, or when the
 * order has already been placed.
 */
export function reportAuthorizedWhileAway(order: Order, session: PaymentSession): void {
  const status = session.payment_authorization?.status
  if (status == null || !TAKEN_UP_STATUSES.includes(status)) return
  if (!isStillOpen(order)) return
  setOutOfBandCollection(order.id, "done")
}

/**
 * Report a return whose payment the API refused while the shopper was on their
 * way back.
 *
 * The mirror of `reportAuthorizedWhileAway`: the webhook reached the API first,
 * and the session already carries a failed authorization. Without this the
 * shopper would come back to the checkout with no method selected and nothing
 * saying why. The collection is reported `failed`, as for a refusal the return
 * itself carries, so `<PlaceOrderButton>` shows the message.
 */
export function reportRefusedWhileAway(order: Order): void {
  if (!isStillOpen(order)) return
  setOutOfBandCollection(order.id, "failed", [REFUSED_WHILE_AWAY])
}

/**
 * `resource: "orders"` because `<PlaceOrderButton>` puts these into the order's
 * error store, and `<Errors>` matches on `resource`.
 */
const REFUSED_WHILE_AWAY: BaseError = {
  code: "PAYMENT_INTENT_AUTHENTICATION_FAILURE",
  resource: "orders",
  message: "The payment was not completed.",
  meta: { error: "declined" },
}
