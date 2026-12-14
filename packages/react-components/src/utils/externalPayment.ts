import { authorizeExternalPaymentSession } from "@commercelayer/core-components"
import type { Order, PaymentSetting } from "@commercelayer/sdk"
import type { getOrderContext } from "#reducers/OrderReducer"
import type { BaseError } from "#typings/errors"
import { authorizeWalletGiftCards, type GiftCardReconciliation } from "#utils/walletGiftCards"

/**
 * The browser's record that a shopper was handed to an external gateway for
 * this order, and on which Payment Session.
 *
 * An external gateway decides the URL the shopper comes back to: the API sends
 * it the order, not the session, so nothing of ours can ride along in that URL.
 * And a return cannot be told from a reload by the order alone: the session is
 * `unpaid` with no authorization in both. So the handoff is written down here,
 * in the tab that leaves, and read back in the tab that returns.
 *
 * `sessionStorage` rather than `localStorage`: a redirect comes back to the tab
 * it left from, and a marker in a store every tab shares would make a second
 * checkout tab authorize a payment the shopper is still making in the first.
 */
const HANDOFF_KEY_PREFIX = "cl_external_payment_handoff:"

function handoffKey(orderId: string): string {
  return `${HANDOFF_KEY_PREFIX}${orderId}`
}

/** Record that the shopper is being handed to the gateway for this session. */
export function markExternalHandoff(orderId: string, paymentSessionId: string): void {
  try {
    window.sessionStorage.setItem(handoffKey(orderId), paymentSessionId)
  } catch {
    // Storage blocked or full. The payment can still be made; only the return
    // will not be finished by the library, and the shopper pays again.
  }
}

/** The session the shopper was handed to the gateway for, if any. */
export function readExternalHandoff(orderId: string): string | undefined {
  try {
    return window.sessionStorage.getItem(handoffKey(orderId)) ?? undefined
  } catch {
    return undefined
  }
}

export function clearExternalHandoff(orderId: string): void {
  try {
    window.sessionStorage.removeItem(handoffKey(orderId))
  } catch {
    // Nothing to clear when storage cannot be reached.
  }
}

/** How charging the gift cards and authorizing an external session ended. */
export type ExternalAuthorizeResult =
  /** The gateway took the money: the order can be placed. */
  | { status: "authorized" }
  /** The gateway accepted the payment and reports the outcome later. */
  | { status: "processing" }
  /**
   * A gift card was refused, or could not be charged, and nothing was asked of
   * the gateway. The Payment Session is untouched and still usable.
   */
  | { status: "gift_card_refused"; code: string; errors: BaseError[] }
  /** The gateway refused: the session is burnt. */
  | { status: "refused"; code: string }
  /** The payment may or may not have gone through: nothing may be undone. */
  | { status: "unknown"; code: string }

interface AuthorizeExternalParams {
  accessToken: string
  interceptors?: Parameters<typeof authorizeExternalPaymentSession>[0]["interceptors"]
  order: Order
  getOrder: getOrderContext
  paymentSessionId: string
  /** One per component, kept across attempts. See `authorizeWalletGiftCards`. */
  reconciliation: GiftCardReconciliation
}

/**
 * Charge the order's gift cards, then authorize the external session.
 *
 * The gift cards go first, as on every other setting: once the gateway has
 * taken the money, a refused card leaves a paid order that cannot be placed.
 * Cards already charged — on the place button's click, before a redirect — are
 * skipped, so this charges nothing on a return.
 */
export async function authorizeExternal({
  accessToken,
  interceptors,
  order,
  getOrder,
  paymentSessionId,
  reconciliation,
}: AuthorizeExternalParams): Promise<ExternalAuthorizeResult> {
  const giftCards = await authorizeWalletGiftCards({
    accessToken,
    interceptors,
    order,
    getOrder,
    reconciliation,
  })
  if (giftCards.status === "refused") {
    return { status: "gift_card_refused", code: "GiftCardRefused", errors: giftCards.errors }
  }
  if (giftCards.status === "failed") {
    return {
      status: "gift_card_refused",
      code: giftCards.code,
      errors: [externalPaymentError(giftCards.code, giftCards.message)],
    }
  }

  const result = await authorizeExternalPaymentSession({
    accessToken,
    interceptors,
    paymentSessionId,
  })
  return result
}

/**
 * Warn, in development, that an asynchronous payment will not place the order.
 *
 * A `processing` authorization leaves the session unpaid, so the order cannot
 * be placed from the browser. The API places it when the gateway reports the
 * outcome, and only when the setting has `auto_place`: without it, the shopper
 * has paid and the order stays a draft.
 */
export function warnIfNotAutoPlaced(setting?: PaymentSetting | null): void {
  if (process.env.NODE_ENV === "production") return
  if ((setting as { auto_place?: unknown } | null | undefined)?.auto_place === true) return
  console.warn(
    "[commercelayer] an external payment is processing, and its setting has no `auto_place`. " +
      "The order is placed only when the gateway reports the outcome with `auto_place` on; " +
      "turn it on for this setting, or the order stays unplaced."
  )
}

/**
 * An error tagged `orders`, so it lands in the outlet consumers mount next to
 * the place button.
 */
export function externalPaymentError(code: string, message: string): BaseError {
  return {
    code: "VALIDATION_ERROR",
    resource: "orders",
    message,
    meta: { error: code },
  }
}
