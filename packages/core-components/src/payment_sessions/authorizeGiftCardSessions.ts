import type { Order } from "@commercelayer/sdk"
import { getSdk } from "#sdk"
import type { RequestConfig } from "#types"
import { isAlreadyAuthorizedError } from "./apiErrors"
import { derivePaymentSessionsState } from "./derivePaymentSessionsState"
import { mapPlaceabilityErrors } from "./mapPlaceabilityErrors"
import { hasLiveAuthorization, type PlaceabilityError } from "./types"

interface AuthorizeGiftCardSessionsParams
  extends Pick<RequestConfig, "accessToken" | "interceptors"> {
  /** The order as last fetched, with `payment_sessions.payment_authorization`. */
  order: Order
}

export interface AuthorizeGiftCardSessionsResult {
  /**
   * Ids of the sessions **this call** authorized — not every charged gift card
   * on the order.
   *
   * The distinction is what makes a rollback safe: a card charged by an earlier
   * timed-out attempt is not ours to refund, and refunding it would take back
   * money for a payment that may yet complete.
   */
  authorizedSessionIds: string[]
  /** Why it stopped, if it did. */
  errors: PlaceabilityError[]
}

/**
 * Authorize an order's applied gift cards, ahead of the gateway.
 *
 * `placeOrderWithPaymentSessions` already does this as its first step, and for
 * settings with no gateway UI that is the right place. A card is different: the
 * money leaves when the shopper submits the Drop-in, which happens *before* the
 * place sequence runs — so leaving the gift cards to that sequence would charge
 * them after the card, inverting the order — and a refused card must never
 * leave gift cards charged after it.
 *
 * Calling this first restores it, and costs nothing downstream:
 * `placeOrderWithPaymentSessions` skips any session that already carries a live
 * authorization. **The caller must refetch the order in between** — that skip
 * reads the order it was handed, so a stale copy would authorize the same cards
 * twice and take the money twice.
 *
 * Sequential and stopping at the first failure, for the same reason the place
 * sequence is: each authorization shrinks what the next session may take, and
 * carrying on would charge more cards for an order that is not going to be
 * placed.
 *
 * **Smallest first**, which decides how much is stranded when one of several
 * cards fails. Stopping at the first failure leaves everything charged before it
 * charged, and a card fails because its balance is gone elsewhere — uncorrelated
 * with its size. So charging the small ones first makes the amount left behind
 * the smallest it can be: with a $5 and a $50 card, a failure on the second
 * strands $5 rather than $50. It changes nothing else, because a session's
 * `amount_cents` is fixed when it is created, not when it is charged.
 *
 * Nothing is rolled back here. Whether the cards already charged should be
 * refunded depends on what the *gateway* then does, which this function cannot
 * see — see `refundGiftCardSessions`.
 */
export async function authorizeGiftCardSessions({
  accessToken,
  interceptors,
  order,
}: AuthorizeGiftCardSessionsParams): Promise<AuthorizeGiftCardSessionsResult> {
  const sdk = getSdk({ accessToken, interceptors })
  const { giftCardSessions } = derivePaymentSessionsState(order)
  const authorizedSessionIds: string[] = []

  // Copied before sorting: `giftCardSessions` is derived from the order the
  // caller handed us, and reordering it in place would reorder what they see.
  // An unknown amount sorts last, where it can strand nothing that a known one
  // would not have.
  const smallestFirst = [...giftCardSessions].sort(
    (a, b) =>
      (a.amount_cents ?? Number.POSITIVE_INFINITY) - (b.amount_cents ?? Number.POSITIVE_INFINITY)
  )

  for (const session of smallestFirst) {
    // Already taken, or in flight. Creating a second authorization over the
    // first is how the money gets taken twice.
    if (hasLiveAuthorization(session)) continue

    try {
      await sdk.payment_authorizations.create({
        payment_session: sdk.payment_sessions.relationship(session.id),
      })
      authorizedSessionIds.push(session.id)
    } catch (error) {
      // Charged already, by an earlier attempt this copy of the order predates.
      // Left out of `authorizedSessionIds`: this call did not take that money,
      // so it is not this call's to refund.
      if (isAlreadyAuthorizedError(error)) continue
      const errors = mapPlaceabilityErrors(error)
      // Not a refusal we can read, so not something the caller can report as
      // one. Let it out rather than flatten it into an empty error list.
      if (errors.length === 0) throw error
      return { authorizedSessionIds, errors }
    }
  }

  return { authorizedSessionIds, errors: [] }
}
