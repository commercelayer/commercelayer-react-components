import { getSdk } from "@commercelayer/core-components"
import type { Order, OrderUpdate, StripePayment } from "@commercelayer/sdk"
import type { Dispatch, RefObject } from "react"
import type { CommerceLayerConfig } from "#context/CommerceLayerContext"
import type { BaseError } from "#typings/errors"
import baseReducer from "#utils/baseReducer"
import {
  markSubscriptionCardForWallet,
  saveAddressesToCustomerAddressBook,
  savePaymentSourceToCustomerWallet,
  subscriptionNeedsWalletCard,
} from "#utils/customerOrderOptions"
import getErrors from "#utils/getErrors"
import { isEmpty } from "#utils/isEmpty"
import { setCustomerOrderParam } from "#utils/localStorage"
import { isDoNotShip, shipmentsFilled } from "#utils/shipments"
import { updateOrderSubscriptionCustomerPaymentSource } from "#utils/updateOrderSubscriptionCustomerPaymentSource"
import type { PaymentResource, PaymentSourceType } from "./PaymentMethodReducer"
export type PlaceOrderActionType =
  | "setErrors"
  | "setPlaceOrderPermitted"
  | "setButtonRef"
  | "setStatus"

export interface PlaceOrderOptions {
  paypalPayerId?: string
  adyen?: {
    MD?: string
    PaRes?: string
    redirectResult?: string
  }
  checkoutCom?: {
    session_id: string | undefined
  }
  stripe?: {
    /**
     * @deprecated
     * Use `paymentIntentClientSecret` instead
     */
    redirectStatus?: string
    paymentIntentClientSecret: string
  }
}

type PlaceOrderStatus = "placing" | "standby" | "disabled"

export interface PlaceOrderActionPayload {
  errors: BaseError[]
  isPermitted: boolean
  paymentType: PaymentResource
  paymentSecret: string
  paymentId: string
  paymentSource: PaymentSourceType
  options?: PlaceOrderOptions
  placeOrderButtonRef?: RefObject<HTMLButtonElement | null>
  status: PlaceOrderStatus
  /**
   * True when accepting privacy & terms is the *only* thing still keeping the
   * order from being placed. Consumers use it to warn that acceptance is
   * required but no control is asking for it.
   */
  termsBlocking: boolean
}

export function setButtonRef(
  ref: RefObject<HTMLButtonElement | null>,
  dispatch: Dispatch<PlaceOrderAction>
): void {
  if (ref?.current != null) {
    dispatch({
      type: "setButtonRef",
      payload: {
        placeOrderButtonRef: ref,
      },
    })
  }
}

export type PlaceOrderState = Partial<PlaceOrderActionPayload>

export interface PlaceOrderAction {
  type: PlaceOrderActionType
  payload: Partial<PlaceOrderActionPayload>
}

export const placeOrderInitialState: PlaceOrderState = {
  errors: [],
  isPermitted: false,
  status: "standby",
  termsBlocking: false,
}

export function setPlaceOrderErrors<V extends BaseError[]>(
  errors: V,
  dispatch: Dispatch<PlaceOrderAction>
): void {
  if (dispatch) {
    dispatch({
      type: "setErrors",
      payload: {
        errors,
      },
    })
  }
}

interface TPlaceOrderPermittedParams {
  config?: CommerceLayerConfig
  dispatch: Dispatch<PlaceOrderAction>
  order?: Order
  // TODO: Remove it soon
  options?: PlaceOrderOptions
  privacyUrl?: string | null
  termsUrl?: string | null
  /**
   * Whether the shopper has accepted privacy & terms. Passed in by the caller
   * (which reads `termsAcceptanceStore`) so this function stays free of hidden
   * global reads and the gate is testable in isolation.
   */
  termsAccepted?: boolean
}

export function placeOrderPermitted({
  config,
  order,
  dispatch,
  options,
  privacyUrl,
  termsUrl,
  termsAccepted = false,
}: TPlaceOrderPermittedParams): void {
  if (order && config) {
    let isPermitted = true
    const billingAddress = order.billing_address
    const shippingAddress = order.shipping_address
    const doNotShip = isDoNotShip(order.line_items)
    const shipments = order.shipments
    const shipment = shipments && shipmentsFilled(shipments)
    const paymentMethod = order.payment_method
    const paymentSource = order.payment_source
    if (order.total_amount_with_taxes_cents !== 0 && isEmpty(paymentMethod?.id)) isPermitted = false
    if (isEmpty(billingAddress)) isPermitted = false
    if (isEmpty(shippingAddress) && !doNotShip) isPermitted = false
    if (!isEmpty(shipments) && !shipment) isPermitted = false
    // @ts-expect-error no type
    if (paymentSource?.mismatched_amounts) isPermitted = false

    // Privacy & terms are checked last, so `isPermitted` still tells us whether
    // acceptance is the *only* thing standing between the shopper and the order.
    const resolvedPrivacyUrl = privacyUrl ?? order.privacy_url
    const resolvedTermsUrl = termsUrl ?? order.terms_url
    const termsRequired = Boolean(resolvedPrivacyUrl && resolvedTermsUrl)
    const termsBlocking = termsRequired && !termsAccepted && isPermitted
    if (termsRequired && !termsAccepted) isPermitted = false

    dispatch({
      type: "setPlaceOrderPermitted",
      payload: {
        isPermitted,
        termsBlocking,
        paymentType: paymentMethod?.payment_source_type as PaymentResource,
        // @ts-expect-error no type
        paymentSecret: paymentSource?.client_secret,
        // @ts-expect-error no type
        paymentId: paymentSource?.options?.id,
        paymentSource,
        options,
      },
    })
  }
}

interface TSetPlaceOrderParams {
  config?: CommerceLayerConfig
  order?: Order
  state?: PlaceOrderState
  setOrderErrors?: (errors: BaseError[]) => void
  paymentSource?: PaymentSourceType
  include?: string[]
  setOrder?: (order: Order) => void
  currentCustomerPaymentSourceId?: string | null
}

/**
 * The card steps of the place path, for an order found already placed. A subscription order
 * needs its card in the wallet and linked to the subscription to renew (#1017); a refused
 * step leaves the order placed.
 */
async function saveCardOnPlacedOrder(
  sdk: ReturnType<typeof getSdk>,
  placed: Order,
  paymentType: PaymentResource | undefined,
  accessToken: string | undefined,
  currentCustomerPaymentSourceId: string | null | undefined
): Promise<void> {
  await markSubscriptionCardForWallet({
    sdk,
    order: placed,
    paymentType,
    accessToken,
    currentCustomerPaymentSourceId,
  }).catch(() => undefined)
  await savePaymentSourceToCustomerWallet(sdk, placed).catch(() => undefined)
  void updateOrderSubscriptionCustomerPaymentSource(placed, paymentType, sdk)
}

export async function setPlaceOrder({
  state,
  order,
  config,
  setOrderErrors,
  paymentSource,
  setOrder,
  include,
  currentCustomerPaymentSourceId,
}: TSetPlaceOrderParams): Promise<{
  placed: boolean
  errors?: BaseError[]
  order?: Order
}> {
  const response = {
    placed: false,
  }
  if (state && config && order) {
    const sdk = getSdk({ accessToken: config.accessToken!, interceptors: config.interceptors })
    const isAlreadyPlaced = order?.status === "placed"
    if (isAlreadyPlaced) {
      // Placed in the background — an `auto_place` method, while the shopper was on the
      // gateway's page — and loaded that way, so the order in hand may lack the includes the
      // app builds its thank-you page and analytics from. Re-read it like the pre-check below
      // does (#924). Still placed if the re-read fails: hand back what we have.
      const placed = await sdk.orders.retrieve(order.id, { include }).catch(() => order)
      // No place path ran to save the card the shopper asked to keep (#940). The address
      // book flags went out before the gateway redirect (#904); the card only exists once it
      // is authorized, so the wallet flag could not. A refused one leaves the order placed.
      await saveCardOnPlacedOrder(
        sdk,
        placed,
        state.paymentType,
        config.accessToken,
        currentCustomerPaymentSourceId
      )
      if (setOrder && placed !== order) setOrder(placed)
      return {
        placed: true,
        order: placed,
      }
    }
    const { options, paymentType } = state
    try {
      // Prevent extra place order. The same `include` the place paths below ask for: this
      // order is handed back to `onClick` exactly like theirs, and an app reading the card
      // brand off `payment_method` or building an analytics event out of `line_items`
      // cannot tell which branch produced it. Adyen reaches this branch regularly — the
      // order is sometimes placed server-side on `_authorize`, before the button sends
      // `_place` — so a bare order here is not a rare corner.
      const lastOrderStatus = await sdk.orders.retrieve(order.id, { include })
      if (lastOrderStatus.status === "placed") {
        // Publish it, like both place paths below do. Returning `placed: true` while the
        // context still holds a pending order splits the library's own view of the order:
        // `setPaymentSource` guards writes with `order?.status === "placed"` read from
        // there, and `<PaymentGateway>` clears its loader on the same reading.
        // Placed in the background, so the place path below never ran to send the address
        // book flags (#904) or the wallet flag (#940). A refused one must not turn a placed
        // order into a failure.
        await saveAddressesToCustomerAddressBook(sdk, order.id).catch(() => undefined)
        await saveCardOnPlacedOrder(
          sdk,
          lastOrderStatus,
          state.paymentType,
          config.accessToken,
          currentCustomerPaymentSourceId
        )
        if (setOrder) setOrder(lastOrderStatus)
        return {
          placed: true,
          order: lastOrderStatus,
        }
      }
      if (paymentType === "paypal_payments" && paymentSource?.type === "paypal_payments") {
        if (!options?.paypalPayerId && paymentSource?.approval_url) {
          window.location.href = paymentSource?.approval_url
          return response
        }
        await sdk[paymentType].update({
          id: paymentSource.id,
          paypal_payer_id: options?.paypalPayerId,
        })
      }
      const updateAttributes: OrderUpdate = {
        id: order.id,
        _place: true,
      }
      // A refused flag must not fail a place whose payment is already authorized (#1005): it
      // stays set, and the next pass over the placed order sends it again.
      await saveAddressesToCustomerAddressBook(sdk, order.id).catch(() => undefined)
      // Not on the return from Stripe: the payment is confirmed by then, and the current URL
      // never matches the stored one because Stripe appends its own parameters. The PATCH
      // would be one more write that an `auto_place` method can turn into a 401 (#900).
      const isStripeReturn = options?.stripe?.paymentIntentClientSecret != null
      if (paymentType === "stripe_payments" && paymentSource != null && !isStripeReturn) {
        const ps = paymentSource as StripePayment
        const currentUrl = window.location.href
        // @ts-expect-error no type
        const returnUrl = ps?.options?.return_url
        if (currentUrl !== returnUrl) {
          await sdk[paymentType].update({
            id: paymentSource.id,
            options: {
              return_url: currentUrl,
            },
          })
        }
      }
      if (subscriptionNeedsWalletCard(order, config.accessToken, currentCustomerPaymentSourceId)) {
        setCustomerOrderParam("_save_payment_source_to_customer_wallet", "true")
      }
      switch (paymentType) {
        case "braintree_payments": {
          await savePaymentSourceToCustomerWallet(sdk, order).catch(() => undefined)
          const orderUpdated = await sdk.orders.update(updateAttributes, {
            include,
          })
          if (setOrder) setOrder(orderUpdated)
          if (setOrderErrors) setOrderErrors([])
          updateOrderSubscriptionCustomerPaymentSource(orderUpdated, paymentType, sdk)
          return {
            placed: true,
            order: orderUpdated,
          }
        }
        default: {
          const orderUpdated = await sdk.orders.update(updateAttributes, {
            include,
          })
          // Before publishing the placed order, not after: an app that leaves the checkout as
          // soon as it sees the order placed would drop the request on the way out (#940).
          await savePaymentSourceToCustomerWallet(sdk, orderUpdated).catch((error) => {
            // Avoid to interrupt the process if the order is already placed
            const errors = getErrors({
              error,
              resource: "orders",
              field: paymentType,
            })
            if (setOrderErrors) setOrderErrors(errors)
          })
          if (setOrder) setOrder(orderUpdated)
          updateOrderSubscriptionCustomerPaymentSource(orderUpdated, paymentType, sdk)
          return {
            placed: true,
            order: orderUpdated,
          }
        }
      }
      // biome-ignore lint/suspicious/noExplicitAny: No type for error
    } catch (error: any) {
      // An `auto_place` method places the order in the background, so it can land between
      // the pre-check above and the writes after it, which the API then refuses (#900). The
      // order is placed: report it like the pre-check does rather than as an error.
      const latest = await sdk.orders.retrieve(order.id, { include }).catch(() => null)
      if (latest?.status === "placed") {
        await saveAddressesToCustomerAddressBook(sdk, order.id).catch(() => undefined)
        await saveCardOnPlacedOrder(
          sdk,
          latest,
          state.paymentType,
          config.accessToken,
          currentCustomerPaymentSourceId
        )
        if (setOrder) setOrder(latest)
        return {
          placed: true,
          order: latest,
        }
      }
      const errors = getErrors({
        error,
        resource: "orders",
        field: paymentType,
      })
      if (setOrderErrors) setOrderErrors(errors)
      return {
        ...response,
        errors,
      }
    }
  }
  return response
}

export function setPlaceOrderStatus({
  status,
  dispatch,
}: {
  status: PlaceOrderStatus
  dispatch?: Dispatch<PlaceOrderAction>
}): void {
  if (dispatch != null) {
    dispatch({
      type: "setStatus",
      payload: {
        status,
      },
    })
  }
}

const type: PlaceOrderActionType[] = [
  "setErrors",
  "setPlaceOrderPermitted",
  "setButtonRef",
  "setStatus",
]

const placeOrderReducer = (state: PlaceOrderState, reducer: PlaceOrderAction): PlaceOrderState =>
  baseReducer<PlaceOrderState, PlaceOrderAction, PlaceOrderActionType[]>(state, reducer, type)

export default placeOrderReducer
