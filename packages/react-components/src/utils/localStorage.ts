import { deleteLocalOrder, getLocalOrder, setLocalOrder } from "@commercelayer/core-components"

export type {
  DeleteLocalOrder,
  GetLocalOrder,
  SetLocalOrder,
} from "@commercelayer/core-components"
export { deleteLocalOrder, getLocalOrder, setLocalOrder }

export const getSavePaymentSourceToCustomerWallet = (): boolean => {
  return localStorage.getItem("_save_payment_source_to_customer_wallet") === "true"
}

export const getSaveBillingAddressToAddressBook = (): boolean => {
  return localStorage.getItem("_save_billing_address_to_customer_address_book") === "true"
}

export const getSaveShippingAddressToAddressBook = (): boolean => {
  return localStorage.getItem("_save_shipping_address_to_customer_address_book") === "true"
}

export type CustomerOrderParams =
  | "_save_payment_source_to_customer_wallet"
  | "_save_billing_address_to_customer_address_book"
  | "_save_shipping_address_to_customer_address_book"

export function setCustomerOrderParam<T extends CustomerOrderParams>(key: T, value: string): void {
  setLocalOrder(key, value)
}

const customerOrderParams: CustomerOrderParams[] = [
  "_save_payment_source_to_customer_wallet",
  "_save_billing_address_to_customer_address_book",
  "_save_shipping_address_to_customer_address_book",
]
const customerOrderParamsOwner = "_customer_order_params_order_id"

/**
 * Ties the save flags to one order. They are stored without an order id, so a flag ticked on
 * an abandoned checkout would arm the next one in the same browser, for another order or
 * another customer (#1010): a different order clears them.
 */
export function bindCustomerOrderParams(orderId: string): void {
  if (localStorage.getItem(customerOrderParamsOwner) === orderId) return
  for (const key of customerOrderParams) localStorage.removeItem(key)
  localStorage.setItem(customerOrderParamsOwner, orderId)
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
