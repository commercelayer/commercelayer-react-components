import { getSdk } from "#sdk"
import type { RequestConfig } from "#types"
import type { CustomerPaymentSource, QueryPageSize } from "./types"

interface GetCustomerPaymentsParams extends Pick<RequestConfig, "accessToken" | "interceptors"> {
  /** Size of each request; every page is fetched. */
  pageSize?: QueryPageSize
}

/**
 * Retrieve every customer payment source, most recently updated first.
 */
export async function getCustomerPayments({
  accessToken,
  interceptors,
  pageSize = 25,
}: GetCustomerPaymentsParams): Promise<CustomerPaymentSource[]> {
  const sdk = getSdk({ accessToken, interceptors })
  let payments: CustomerPaymentSource[] = []
  let currentPage = 1
  let totalPages = 1
  do {
    const response = await sdk.customer_payment_sources.list({
      include: ["payment_source"],
      sort: { updated_at: "desc" },
      pageNumber: currentPage,
      pageSize,
    })
    payments = payments.concat(response)
    totalPages = response.meta.pageCount
    currentPage++
  } while (currentPage <= totalPages)
  return payments
}
