import type { getSdk } from "@commercelayer/core-components"
import type { Order } from "@commercelayer/sdk"
import type { PaymentResource } from "#reducers/PaymentMethodReducer"
import { hasSubscriptions } from "#utils/hasSubscriptions"
import { isGuestToken } from "#utils/isGuestToken"
import { getPaymentSourceToken } from "#utils/updateOrderSubscriptionCustomerPaymentSource"
import {
  getSaveBillingAddressToAddressBook,
  getSavePaymentSourceToCustomerWallet,
  getSaveShippingAddressToAddressBook,
  setCustomerOrderParam,
} from "./localStorage"

export function saveToWallet(): boolean {
  return getSavePaymentSourceToCustomerWallet()
}
export function saveBillingAddress(): boolean {
  return getSaveBillingAddressToAddressBook()
}
export function saveShippingAddress(): boolean {
  return getSaveShippingAddressToAddressBook()
}

/**
 * Sends the address book flags the shopper checked, clearing each one as soon as the API
 * accepts it. The API saves the address right away, on a pending or a placed order alike,
 * so a flag sent twice could add it twice; and the flags live in localStorage, so clearing
 * them is what keeps a gateway redirect from sending them again on the return (#904).
 */
export async function saveAddressesToCustomerAddressBook(
  sdk: ReturnType<typeof getSdk>,
  orderId: string
): Promise<void> {
  if (saveBillingAddress()) {
    await sdk.orders.update({
      id: orderId,
      _save_billing_address_to_customer_address_book: true,
    })
    setCustomerOrderParam("_save_billing_address_to_customer_address_book", "false")
  }
  if (saveShippingAddress()) {
    await sdk.orders.update({
      id: orderId,
      _save_shipping_address_to_customer_address_book: true,
    })
    setCustomerOrderParam("_save_shipping_address_to_customer_address_book", "false")
  }
}

/**
 * Sends the wallet flag the shopper checked, for an order with something to pay, and clears
 * it once the API accepts it. It lives in localStorage like the address book flags, so
 * without clearing it a second pass — the return from a gateway redirect, a second click —
 * would send it again and could save the card twice (#940).
 */
export async function savePaymentSourceToCustomerWallet(
  sdk: ReturnType<typeof getSdk>,
  order: { id: string; total_amount_cents?: number | null }
): Promise<void> {
  if (!saveToWallet() || (order.total_amount_cents ?? 0) <= 0) return
  await sdk.orders.update({
    id: order.id,
    _save_payment_source_to_customer_wallet: true,
  })
  setCustomerOrderParam("_save_payment_source_to_customer_wallet", "false")
}

/**
 * A subscription renews off a card in the customer's wallet, so a signed-in customer's order
 * with subscriptions saves the card it pays with, unless it already pays with a saved one.
 */
export function subscriptionNeedsWalletCard(
  order: Order,
  accessToken: string | undefined,
  currentCustomerPaymentSourceId: string | null | undefined
): boolean {
  return (
    hasSubscriptions(order) &&
    accessToken != null &&
    !isGuestToken(accessToken) &&
    currentCustomerPaymentSourceId == null
  )
}

/**
 * Sets the wallet flag for a subscription order found already placed, so the
 * `savePaymentSourceToCustomerWallet` that follows saves the card (#1017). Unlike the place
 * path, this can run on every pass over the placed order — a reload of the return page —
 * so it first asks the API whether that card is in the wallet already, and clears the flag
 * if so. Without a token to look up it cannot tell, and sets it like the place path.
 */
export async function markSubscriptionCardForWallet({
  sdk,
  order,
  paymentType,
  accessToken,
  currentCustomerPaymentSourceId,
}: {
  sdk: ReturnType<typeof getSdk>
  order: Order
  paymentType: PaymentResource | undefined
  accessToken: string | undefined
  currentCustomerPaymentSourceId: string | null | undefined
}): Promise<void> {
  if (!subscriptionNeedsWalletCard(order, accessToken, currentCustomerPaymentSourceId)) return
  const withSource = await sdk.orders.retrieve(order.id, { include: ["payment_source"] })
  const token = getPaymentSourceToken(withSource, paymentType)
  if (token != null) {
    const saved = await sdk.customer_payment_sources.list({
      filters: { payment_source_token_eq: token },
      pageSize: 1,
    })
    // Cleared, not just left alone: the place path may have set it before `_place` was
    // refused, and sending it for a card already saved would save it twice.
    if (saved.length > 0) {
      setCustomerOrderParam("_save_payment_source_to_customer_wallet", "false")
      return
    }
  }
  setCustomerOrderParam("_save_payment_source_to_customer_wallet", "true")
}
