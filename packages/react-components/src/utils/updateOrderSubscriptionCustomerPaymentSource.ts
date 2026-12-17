import type { CommerceLayerClient, Order } from "@commercelayer/sdk"
import type { PaymentResource } from "#reducers/PaymentMethodReducer"

/**
 * Check if a given `order` has a linked `order_subscription` to replace its `customer_payment_source` with the `order`'s `payment_source`.
 * Best effort: the order is placed either way, so a failure is swallowed rather than left
 * as an unhandled rejection (#1017).
 * @param order Order
 */
export async function updateOrderSubscriptionCustomerPaymentSource(
  order: Order,
  paymentType: PaymentResource | undefined,
  sdk: CommerceLayerClient
): Promise<void> {
  if (order.subscription_created_at == null) return
  try {
    const withSubscription = await sdk.orders.retrieve(order.id, {
      include: ["order_subscription", "payment_source"],
    })
    const subscription = withSubscription.order_subscription
    if (withSubscription.payment_source_details == null || subscription == null) return
    const paymentSourceToken = getPaymentSourceToken(withSubscription, paymentType)
    if (paymentSourceToken == null) return
    const [customerPaymentSource] = await sdk.customer_payment_sources.list({
      filters: { payment_source_token_eq: paymentSourceToken },
    })
    if (customerPaymentSource == null) return
    await sdk.order_subscriptions.update({
      id: subscription.id,
      customer_payment_source: sdk.customer_payment_sources.relationship(customerPaymentSource.id),
    })
  } catch {
    // Nothing to report to: the order is placed and the link is retried by nothing else.
  }
}

export function getPaymentSourceToken(
  order: Order,
  paymentType: PaymentResource | undefined
): string | undefined {
  switch (paymentType) {
    case "braintree_payments": {
      if (
        order.payment_source != null &&
        order.payment_source.type === "braintree_payments" &&
        order.payment_source.options != null
      ) {
        return order.payment_source.options["payment_method_token"]
      }
      return undefined
    }
    default: {
      return order?.payment_source_details?.["payment_method_id"] ?? undefined
    }
  }
}
