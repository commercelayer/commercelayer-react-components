import type { Order } from "@commercelayer/sdk"

/**
 * Whether placing the order starts an order subscription: at least one line
 * item carries a `frequency`.
 *
 * Such an order has to leave something the subscription can renew with. On the
 * `payment_sessions` model that is the `payment_wallet` of the session paying
 * for the order, so the payment method has to be saved, and a guest, who can't
 * own a wallet, should not be offered any.
 *
 * False when the order was fetched without its line items or their `frequency`.
 */
export function hasRecurringLineItems(order?: Pick<Order, "line_items"> | null): boolean {
  return (order?.line_items ?? []).some((item) => (item.frequency ?? "") !== "")
}
