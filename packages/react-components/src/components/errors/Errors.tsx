import { type JSX, useContext, useMemo } from "react"
import Parent from "#components/utils/Parent"
import getAllErrors from "#components-utils/getAllErrors"
import AddressContext from "#context/AddressContext"
import CustomerContext from "#context/CustomerContext"
import GiftCardContext from "#context/GiftCardContext"
import InStockSubscriptionContext from "#context/InStockSubscriptionContext"
import LineItemChildrenContext from "#context/LineItemChildrenContext"
import LineItemContext from "#context/LineItemContext"
import OrderContext from "#context/OrderContext"
import PaymentMethodChildrenContext from "#context/PaymentMethodChildrenContext"
import ShipmentContext from "#context/ShipmentContext"
import { usePaymentMethodStateContext } from "#hooks/usePaymentMethodStateContext"
import type { BaseError, CodeErrorType } from "#typings/errors"
import type { ChildrenFunction } from "#typings/index"

export type TResourceError =
  | "addresses"
  | "billing_address"
  | "gift_cards"
  | "gift_card_or_coupon_code"
  | "line_items"
  | "orders"
  | "payment_methods"
  | "prices"
  | "shipments"
  | "shipping_address"
  | "customer_address"
  | "sku_options"
  | "variant"
  | "in_stock_subscriptions"
type ErrorChildrenComponentProps = ChildrenFunction<
  Omit<TErrorComponent, "children"> & { errors: string[] }
>

export interface TErrorComponent extends Omit<JSX.IntrinsicElements["span"], "children"> {
  /**
   * Resource which get the error
   */
  resource: TResourceError
  children?: ErrorChildrenComponentProps
  /**
   * Field which get the error
   */
  field?: string
  /**
   * Error message which you can translate
   */
  messages?: Array<{
    code: CodeErrorType
    message: string
    resource?: TResourceError
    field?: string
    id?: string
  }>
}

type Props = TErrorComponent

/** The same error reached through two contexts. The code alone is not enough: a 422 can carry one per field (#1008). */
const sameError = (a: BaseError, b: BaseError): boolean =>
  a.code === b.code &&
  a.message === b.message &&
  a.resource === b.resource &&
  a.field === b.field &&
  a.id === b.id &&
  a.title === b.title &&
  a.detail === b.detail &&
  a.status === b.status &&
  a.meta?.error === b.meta?.error

export function Errors(props: Props): JSX.Element {
  const { children, messages = [], resource, field, ...p } = props
  const { payment } = useContext(PaymentMethodChildrenContext)
  const { errors: orderErrors } = useContext(OrderContext)
  const { errors: giftCardErrors } = useContext(GiftCardContext)
  const { errors: lineItemErrors } = useContext(LineItemContext)
  const { errors: addressErrors } = useContext(AddressContext)
  const { errors: customerErrors } = useContext(CustomerContext)
  const { errors: shipmentErrors } = useContext(ShipmentContext)
  const { errors: inStockSubscriptionErrors } = useContext(InStockSubscriptionContext)
  const {
    paymentMethodContext: {
      errors: paymentMethodErrors,
      currentPaymentMethodType,
      currentPaymentMethodId,
    },
  } = usePaymentMethodStateContext()
  const { lineItem } = useContext(LineItemChildrenContext)
  const allErrors = useMemo(
    () => [
      ...(giftCardErrors || []),
      ...(orderErrors || []),
      ...(lineItemErrors || []),
      ...(customerErrors || []),
      ...(shipmentErrors || []),
      ...(inStockSubscriptionErrors || []),
      ...(paymentMethodErrors?.filter(
        (v) => v.field === currentPaymentMethodType && payment?.id === currentPaymentMethodId
      ) || []),
    ],
    [
      giftCardErrors,
      orderErrors,
      lineItemErrors,
      customerErrors,
      shipmentErrors,
      inStockSubscriptionErrors,
      paymentMethodErrors,
      payment?.id,
      currentPaymentMethodType,
      currentPaymentMethodId,
    ]
  ).filter((v, k, a) => a.findIndex((w) => sameError(w, v)) === k)
  const addressesErrors = useMemo(() => [...(addressErrors || [])], [addressErrors])
  const msgErrors = getAllErrors({
    allErrors: [...allErrors, ...addressesErrors],
    field,
    messages,
    props: p,
    lineItem,
    resource,
    returnHtml: !children,
  })
  const parentProps = { messages, resource, field, errors: msgErrors, ...p }
  return children ? <Parent {...parentProps}>{children}</Parent> : <>{msgErrors}</>
}

export default Errors
