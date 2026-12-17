/* eslint-disable @typescript-eslint/no-unsafe-argument */

import { getSdk } from "@commercelayer/core-components"
import type {
  AdyenPayment,
  BraintreePayment,
  CheckoutComPayment,
  ExternalPayment,
  KlarnaPayment,
  Order,
  PaymentMethod,
  PaypalPayment,
  StripePayment,
  WireTransfer,
} from "@commercelayer/sdk"
import type { Dispatch, MutableRefObject } from "react"
import type { AdyenPaymentConfig } from "#components/payment_source/AdyenPayment"
import type { BraintreeConfig } from "#components/payment_source/BraintreePayment"
import type { CheckoutComConfig } from "#components/payment_source/CheckoutComPayment"
import type { ExternalPaymentConfig } from "#components/payment_source/ExternalPayment"
import type { PaypalConfig } from "#components/payment_source/PaypalPayment"
import type { StripeConfig } from "#components/payment_source/StripePayment"
import type { WireTransferConfig } from "#components/payment_source/WireTransferPayment"
import type { CommerceLayerConfig } from "#context/CommerceLayerContext"
import type { getOrderContext, updateOrder } from "#reducers/OrderReducer"
import type { BaseError } from "#typings/errors"
import baseReducer from "#utils/baseReducer"
import getErrors, { setErrors } from "#utils/getErrors"
import type { ResourceKeys } from "#utils/getPaymentAttributes"
import { pick } from "#utils/pick"
import { replace } from "#utils/replace"
import { snakeToCamelCase } from "#utils/snakeToCamelCase"

export type PaymentSourceType = Order["payment_source"]

interface Card {
  type: string
  brand: string
  last4: string
  exp_year: number
  exp_month: number
}

export interface PaymentSourceObject {
  adyen_payments: AdyenPayment & {
    payment_request_data?: {
      payment_method?: Card
    }
    payment_response?: {
      resultCode?: "Authorised"
    }
  }
  braintree_payments: BraintreePayment & {
    options?: {
      card: Card
    }
  }
  external_payments: ExternalPayment & {
    payment_source_token?: string
  }
  paypal_payments: PaypalPayment
  stripe_payments: StripePayment & {
    options?: {
      card: Card
    }
    payment_method?: {
      card: Card
      type: string | "klarna" | "card"
    }
  }
  wire_transfers: WireTransfer
  checkout_com_payments: CheckoutComPayment & {
    payment_response: {
      source?: Pick<Card, "last4"> & {
        scheme: string
        expiry_year: number
        expiry_month: number
      }
    }
  }
  klarna_payments: KlarnaPayment
}

export type PaymentMethodActionType =
  | "setErrors"
  | "setPaymentMethods"
  | "setPaymentMethodConfig"
  | "setPaymentSource"
  | "setPaymentRef"
  | "setLoading"

export type PaymentRef = MutableRefObject<null | HTMLFormElement>

export interface PaymentMethodActionPayload {
  errors: BaseError[]
  paymentMethods: PaymentMethod[] | null
  currentPaymentMethodType: PaymentResource
  currentPaymentMethodId: string
  currentPaymentMethodRef: PaymentRef
  currentCustomerPaymentSourceId: string | null
  config: PaymentMethodConfig
  paymentSource: Order["payment_source"] | null
  loading: boolean
}

export function setLoading({
  loading,
  dispatch,
}: {
  loading: boolean
  dispatch?: Dispatch<PaymentMethodAction>
}): void {
  if (dispatch)
    dispatch({
      type: "setLoading",
      payload: { loading },
    })
}

export type SetPaymentRef = (args: {
  ref: PaymentRef
  dispatch?: Dispatch<PaymentMethodAction>
}) => void

export const setPaymentRef: SetPaymentRef = ({ ref, dispatch }) => {
  if (ref && dispatch) {
    dispatch({
      type: "setPaymentRef",
      payload: {
        currentPaymentMethodRef: ref,
      },
    })
  }
}

export type PaymentMethodState = Partial<PaymentMethodActionPayload>

export interface PaymentMethodAction {
  type: PaymentMethodActionType
  payload: Partial<PaymentMethodActionPayload>
}

export const paymentMethodInitialState: PaymentMethodState = {
  errors: [],
  paymentMethods: undefined,
}

export type SetPaymentMethodErrors = <V extends BaseError[]>(
  errors: V,
  dispatch?: Dispatch<PaymentMethodAction>
) => void

export const setPaymentMethodErrors: SetPaymentMethodErrors = (errors, dispatch) => {
  if (dispatch)
    dispatch({
      type: "setErrors",
      payload: {
        errors,
      },
    })
}

type GetPaymentMethods = (args: {
  order: Order
  dispatch: Dispatch<PaymentMethodAction>
}) => Promise<void>

export const getPaymentMethods: GetPaymentMethods = async ({ order, dispatch }) => {
  const paymentMethods = order.available_payment_methods
  const paymentMethod = order.payment_method
  const paymentSource = order.payment_source
  dispatch({
    type: "setPaymentMethods",
    payload: {
      paymentMethods,
      currentPaymentMethodId: paymentMethod?.id,
      currentPaymentMethodType: paymentMethod?.payment_source_type as PaymentResource,
      paymentSource,
    },
  })
}

export type PaymentResource = keyof PaymentSourceObject

export type PaymentResourceKey =
  | "braintreePayment"
  | "stripePayment"
  | "klarnaPayment"
  | "wireTransfer"
  | "paypalPayment"
  | "adyenPayment"
  | "checkoutComPayment"

export type SDKPaymentResource =
  | "AdyenPayment"
  | "BraintreePayment"
  | "ExternalPayment"
  | "PaypalPayment"
  | "StripePayment"
  | "WireTransfer"
  | "CheckoutComPayment"

interface TSetPaymentMethodParams {
  config?: CommerceLayerConfig
  dispatch?: Dispatch<PaymentMethodAction>
  updateOrder?: typeof updateOrder
  setOrderErrors?: (collection: any) => { success: boolean }
  order?: Order
  paymentMethodId: string
  paymentResource?: PaymentResource
}

type SetPaymentMethodResponse = {
  success: boolean
  order?: Order
  error?: { errors: BaseError[] }
}

// One payment method update per order at a time. A click on a payment method's label
// reaches a clickable <PaymentMethod> twice — the browser follows it with a click on the
// radio the label points at — and a click can land while the single-method auto-select
// is still setting the method, so the same update went out twice at once (#944). A call
// for the method already being set joins that request; a call for another method waits
// for it and goes out next, so the order keeps the last selection. Entries are removed
// once settled, so a later call updates again.
const inFlightPaymentMethodRequests = new Map<
  string,
  { paymentMethodId: string; request: Promise<SetPaymentMethodResponse> }
>()

export async function setPaymentMethod(
  params: TSetPaymentMethodParams
): Promise<SetPaymentMethodResponse> {
  const { order, paymentMethodId } = params
  // Without a stable order id there is no real request to serialize.
  if (order?.id == null) {
    return runSetPaymentMethod(params)
  }
  const orderId = order.id
  const existing = inFlightPaymentMethodRequests.get(orderId)
  if (existing?.paymentMethodId === paymentMethodId) {
    return existing.request
  }
  const run = () => runSetPaymentMethod(params)
  const request = (
    existing == null ? run() : existing.request.catch(() => undefined).then(run)
  ).finally(() => {
    if (inFlightPaymentMethodRequests.get(orderId)?.request === request) {
      inFlightPaymentMethodRequests.delete(orderId)
    }
  })
  inFlightPaymentMethodRequests.set(orderId, { paymentMethodId, request })
  return request
}

async function runSetPaymentMethod({
  config,
  dispatch,
  order,
  paymentMethodId,
  updateOrder,
  setOrderErrors,
  paymentResource,
}: TSetPaymentMethodParams): Promise<SetPaymentMethodResponse> {
  let response: { success: boolean; order?: Order } = {
    success: false,
  }
  try {
    if (config && order && dispatch && paymentResource) {
      localStorage.removeItem("_save_payment_source_to_customer_wallet")
      const sdk = getSdk({ accessToken: config.accessToken!, interceptors: config.interceptors })
      const attributes = {
        payment_method: sdk.payment_methods.relationship(paymentMethodId),
      }
      if (updateOrder != null) {
        const currentOrder = await updateOrder({ id: order.id, attributes })
        if (!currentOrder.success && currentOrder.error) {
          const errors = getErrors({
            error: currentOrder.error,
            resource: "orders",
            field: paymentResource,
          })
          console.error("Set payment method", errors)
          setOrderErrors?.(errors)
          return response
        }
        response = currentOrder
      }
      dispatch({
        type: "setPaymentMethods",
        payload: {
          currentPaymentMethodId: paymentMethodId,
          currentPaymentMethodType: paymentResource,
          errors: [],
        },
      })
      if (setOrderErrors) setOrderErrors([])
    }
    return response
  } catch (error: any) {
    const errors = getErrors({
      error,
      resource: "orders",
      field: paymentResource,
    })
    console.error("Set payment method", errors)
    return response
  }
}

type PaymentSourceTypes = (StripePayment & WireTransfer) | (StripePayment | WireTransfer)

export type SetPaymentSourceResponse = {
  order: Order
  paymentSource: PaymentSourceTypes
} | null

export interface SetPaymentSourceParams extends Omit<PaymentMethodState, "config"> {
  config?: CommerceLayerConfig
  dispatch?: Dispatch<PaymentMethodAction>
  getOrder?: getOrderContext
  attributes?: Record<string, unknown>
  order?: Order
  paymentResource: PaymentResource
  paymentSourceId?: string
  customerPaymentSourceId?: string
  updateOrder?: typeof updateOrder
}

// Coalesces genuinely-concurrent duplicate calls (e.g. a re-entrant PaymentGateway
// effect firing `create` twice before the first request settles). Keyed per order,
// resource and operation path so different operations never merge; entries are removed
// once settled, so a later legitimate re-create still runs.
const inFlightPaymentSourceRequests = new Map<
  string,
  Promise<PaymentSourceType | undefined | null>
>()

// The create that settled last, per order and resource, with the revision of the order
// read back after it. Coalescing only covers calls that overlap; a single-method order
// has two components that create its payment source — <PaymentMethod> auto-selecting it,
// <PaymentGateway> reconciling it — and the second one acted on an order read before
// the first create, still without a payment source, a few hundred ms after that create
// settled. A caller whose order is no newer than that read-back revision gets the source
// that was created; one whose order moved on and still has none — the API dropped it,
// as applying a coupon does — creates again. Without a revision to compare, it creates.
const lastPaymentSourceCreates = new Map<
  string,
  { paymentSource: PaymentSourceType; orderUpdatedAt: string }
>()

function createKey(orderId: string, paymentResource: PaymentResource): string {
  return `${orderId}:${paymentResource}:create`
}

export async function setPaymentSource(
  params: SetPaymentSourceParams
): Promise<PaymentSourceType | undefined | null> {
  const { order, paymentResource, customerPaymentSourceId, paymentSourceId, attributes, dispatch } =
    params
  // Without a stable order id there is no real request to coalesce.
  if (order?.id == null) {
    return runSetPaymentSource(params)
  }
  // On an existing source, a read and a write (or two different writes) are different
  // operations: merging them would drop the write. The attributes go over the wire as
  // JSON, so they stringify.
  const operation =
    paymentSourceId != null && customerPaymentSourceId == null
      ? `${paymentSourceId}:${attributes != null ? `update:${JSON.stringify(attributes)}` : "retrieve"}`
      : (customerPaymentSourceId ?? "create")
  const key = `${order.id}:${paymentResource}:${operation}`
  const existing = inFlightPaymentSourceRequests.get(key)
  if (existing != null) {
    return existing
  }
  const isCreate = customerPaymentSourceId == null && paymentSourceId == null
  const lastCreate = isCreate ? lastPaymentSourceCreates.get(key) : undefined
  if (
    lastCreate != null &&
    order.payment_source == null &&
    order.updated_at != null &&
    Date.parse(order.updated_at) <= Date.parse(lastCreate.orderUpdatedAt)
  ) {
    dispatch?.({
      type: "setPaymentSource",
      payload: {
        paymentSource: lastCreate.paymentSource,
        errors: [],
        currentCustomerPaymentSourceId: null,
      },
    })
    return lastCreate.paymentSource
  }
  const request = runSetPaymentSource(params).finally(() => {
    inFlightPaymentSourceRequests.delete(key)
  })
  inFlightPaymentSourceRequests.set(key, request)
  return request
}

async function runSetPaymentSource({
  config,
  dispatch,
  getOrder,
  attributes,
  order,
  paymentResource,
  customerPaymentSourceId,
  paymentSourceId,
  updateOrder,
  errors: currentErrors,
}: SetPaymentSourceParams): Promise<PaymentSourceType | undefined | null> {
  try {
    const isAlreadyPlaced = order?.status === "placed"
    if (config && order && !isAlreadyPlaced) {
      let paymentSource: PaymentSourceType
      const sdk = getSdk({ accessToken: config.accessToken!, interceptors: config.interceptors })
      if (!customerPaymentSourceId) {
        if (!paymentSourceId) {
          // biome-ignore lint/suspicious/noExplicitAny: Multiple types
          const attrs: any = {
            ...attributes,
            order: sdk.orders.relationship(order.id),
          }
          paymentSource = await sdk[paymentResource].create(attrs)
          const readBack = getOrder ? await getOrder(order.id) : undefined
          // A read-back that loaded the payment source and found it gone, or found
          // another one, shows the API already dropped this create — a shipping method
          // change landing while it was in flight does that (#941). Remembering it would
          // hand that dead source to every later create at this revision, and PayPal
          // would then redirect to its stale `approval_url`. `undefined` only means the
          // payment source was not included in the read, which says nothing either way.
          const droppedByApi =
            readBack?.payment_source !== undefined &&
            readBack.payment_source?.id !== paymentSource.id
          const key = createKey(order.id, paymentResource)
          if (droppedByApi) {
            lastPaymentSourceCreates.delete(key)
          } else if (readBack?.updated_at != null) {
            lastPaymentSourceCreates.set(key, {
              paymentSource,
              orderUpdatedAt: readBack.updated_at,
            })
          }
        } else {
          const attrs = {
            id: paymentSourceId,
            ...attributes,
          }
          paymentSource =
            attributes != null
              ? await sdk[paymentResource].update(attrs)
              : await sdk[paymentResource].retrieve(paymentSourceId)
        }
        if (paymentSourceId != null) getOrder && (await getOrder(order.id))
        if (dispatch) {
          dispatch({
            type: "setPaymentSource",
            payload: {
              paymentSource,
              errors: [],
              currentCustomerPaymentSourceId: null,
            },
          })
        }
        return paymentSource
      }
      if (updateOrder != null) {
        const { order: orderUpdated } = await updateOrder({
          id: order.id,
          attributes: {
            _customer_payment_source_id: customerPaymentSourceId,
          },
        })
        if (dispatch != null && orderUpdated != null) {
          dispatch({
            type: "setPaymentSource",
            payload: {
              paymentSource: orderUpdated.payment_source,
              currentCustomerPaymentSourceId: orderUpdated.payment_source?.id,
            },
          })
        }
      }
    }
  } catch (error: any) {
    const errors = getErrors({
      error,
      resource: "payment_methods",
      field: paymentResource,
    })
    console.error("Set payment source:", errors)
    if (errors != null && errors?.length > 0) {
      const expiredErrors = errors.filter((v) => v?.meta?.error === "expired")
      if (expiredErrors.length > 0 && order && config) {
        console.error("Set payment source - expired:", expiredErrors)
        // Awaited for ordering: today this only dispatches, but the caller's result
        // depends on the source being gone, so it should not be left in flight.
        await destroyPaymentSource({
          paymentSourceId: order.payment_source?.id || "",
          paymentResource,
          dispatch,
        })
      }
      const [error] = errors
      if (error?.status === "401" && getOrder != null && order != null) {
        /**
         * A 401 here has one benign reading: the order was placed or approved
         * while this request was in flight, so the token can no longer write to
         * it and the checkout is over regardless. Every other 401 is a write
         * that did not happen — the API refuses to update an Adyen payment
         * source for the second leg of a partial payment, for one — and saying
         * nothing leaves the caller believing it landed: the card details never
         * reach the payment source and the order records the gift card as the
         * payment method.
         *
         * So stay quiet for the benign case only. When the order cannot be read
         * back at all, assume the worst rather than the best.
         */
        const currentOrder = await getOrder(order?.id)
        const checkoutIsOver =
          currentOrder?.status != null && ["placed", "approved"].includes(currentOrder.status)
        if (!checkoutIsOver) {
          setErrors({
            currentErrors,
            newErrors: errors,
            dispatch,
          })
        }
      } else {
        setErrors({
          currentErrors,
          newErrors: errors,
          dispatch,
        })
      }
    } else {
      setErrors({
        currentErrors,
        newErrors: errors,
        dispatch,
      })
    }
  }
  return undefined
}

export type UpdatePaymentSource = (args: {
  id: string
  attributes: Record<string, any>
  paymentResource: PaymentResource
  config?: CommerceLayerConfig
  dispatch?: Dispatch<PaymentMethodAction>
}) => Promise<void>

export const updatePaymentSource: UpdatePaymentSource = async ({
  id,
  attributes,
  config,
  dispatch,
  paymentResource,
}) => {
  if (config) {
    try {
      const sdk = getSdk({ accessToken: config.accessToken!, interceptors: config.interceptors })
      const paymentSource = await sdk[paymentResource].update({
        id,
        ...attributes,
      })
      if (dispatch) {
        dispatch({
          type: "setPaymentSource",
          payload: { paymentSource },
        })
      }
    } catch (err) {
      console.error("Update payment source:", err)
    }
  }
}

export type DestroyPaymentSource = (args: {
  paymentSourceId: string
  paymentResource: PaymentResource
  dispatch?: Dispatch<PaymentMethodAction>
  updateOrder?: typeof updateOrder
  orderId?: string
}) => Promise<void>

export const destroyPaymentSource: DestroyPaymentSource = async ({
  paymentSourceId,
  paymentResource,
  dispatch,
}) => {
  if (paymentSourceId && paymentResource) {
    dispatch?.({
      type: "setPaymentSource",
      payload: { paymentSource: undefined },
    })
  }
}

export interface PaymentMethodConfig {
  adyenPayment?: AdyenPaymentConfig
  braintreePayment?: BraintreeConfig
  checkoutComPayment?: CheckoutComConfig
  externalPayment?: ExternalPaymentConfig
  klarnaPayment?: Pick<AdyenPaymentConfig, "placeOrderCallback"> &
    Pick<StripeConfig, "containerClassName">
  paypalPayment?: PaypalConfig
  stripePayment?: StripeConfig
  wireTransfer?: Partial<WireTransferConfig>
}

type SetPaymentMethodConfig = (
  config: PaymentMethodConfig,
  dispatch: Dispatch<PaymentMethodAction>
) => void

export const setPaymentMethodConfig: SetPaymentMethodConfig = (config, dispatch) => {
  dispatch({
    type: "setPaymentMethodConfig",
    payload: { config },
  })
}

export function getPaymentConfig<
  R extends PaymentResource = PaymentResource,
  K extends PaymentMethodConfig = PaymentMethodConfig,
>(paymentResource: R, config: K): Pick<K, ResourceKeys<R>> {
  const resourceKeys = replace(
    replace(paymentResource, "payments", "payment"),
    "transfers",
    "transfer"
  )
  const resource = snakeToCamelCase(resourceKeys)
  return pick(config, [resource])
}

const type: PaymentMethodActionType[] = [
  "setErrors",
  "setPaymentMethodConfig",
  "setPaymentMethods",
  "setPaymentSource",
  "setPaymentRef",
  "setLoading",
]

const paymentMethodReducer = (
  state: PaymentMethodState,
  reducer: PaymentMethodAction
): PaymentMethodState =>
  baseReducer<PaymentMethodState, PaymentMethodAction, PaymentMethodActionType[]>(
    state,
    reducer,
    type
  )

export default paymentMethodReducer
