import { deleteLocalOrder, getLocalOrder, setLocalOrder } from "@commercelayer/core-components"

export type {
  DeleteLocalOrder,
  GetLocalOrder,
  SetLocalOrder,
} from "@commercelayer/core-components"
export { deleteLocalOrder, getLocalOrder, setLocalOrder }

/**
 * The order of this tab's `<Order>`. A flag holds the id of the order it was ticked on, not
 * "true", and counts only for that order: one ticked on an abandoned checkout, or in another
 * tab on another order, does not arm this one (#1010). Kept in the module, so per tab.
 *
 * shortcut: one order per page; two `<Order>` on different orders share it, last render wins.
 */
let boundOrderId: string | undefined

export function bindCustomerOrderParams(orderId: string): void {
  boundOrderId = orderId
}

const isSetForThisOrder = (key: CustomerOrderParams): boolean =>
  boundOrderId != null && localStorage.getItem(key) === boundOrderId

export const getSavePaymentSourceToCustomerWallet = (): boolean =>
  isSetForThisOrder("_save_payment_source_to_customer_wallet")

export const getSaveBillingAddressToAddressBook = (): boolean =>
  isSetForThisOrder("_save_billing_address_to_customer_address_book")

export const getSaveShippingAddressToAddressBook = (): boolean =>
  isSetForThisOrder("_save_shipping_address_to_customer_address_book")

export type CustomerOrderParams =
  | "_save_payment_source_to_customer_wallet"
  | "_save_billing_address_to_customer_address_book"
  | "_save_shipping_address_to_customer_address_book"

/** `value` is "true" or "false". "true" is stored as the order id, so only that order reads it. */
export function setCustomerOrderParam<T extends CustomerOrderParams>(key: T, value: string): void {
  setLocalOrder(key, value === "true" && boundOrderId != null ? boundOrderId : "false")
}

/**
 * `onChange` for the element that wraps the save-to-wallet checkbox. The flag follows what the
 * shopper does to the box, not its state at submit: the template can remount unticked between
 * two submits of the same place, and reading it then would drop a "true" the shopper chose.
 */
export function saveToWalletOnChange(e: { target: EventTarget }): void {
  const input = e.target as HTMLInputElement
  if (input.name === "save_payment_source_to_customer_wallet")
    setCustomerOrderParam("_save_payment_source_to_customer_wallet", String(input.checked))
}
