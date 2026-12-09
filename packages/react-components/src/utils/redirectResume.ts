import type { Order, PaymentSession } from "@commercelayer/sdk"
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
  if (order.status != null && order.status !== "draft" && order.status !== "pending") return
  setOutOfBandCollection(order.id, "done")
}
