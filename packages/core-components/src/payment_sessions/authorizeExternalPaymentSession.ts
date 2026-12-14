import type { RequestConfig } from "#types"
import {
  type AuthorizationOutcome,
  createAndPollAuthorization,
  DEFAULT_AUTHORIZATION_ATTEMPTS,
  DEFAULT_AUTHORIZATION_INTERVAL_MS,
} from "./authorizePaymentSession"

interface AuthorizeExternalPaymentSessionParams
  extends Pick<RequestConfig, "accessToken" | "interceptors"> {
  paymentSessionId: string
  /** Polls of the authorization before giving up. */
  attempts?: number
  /** Delay between polls, in milliseconds. */
  intervalMs?: number
}

/**
 * How an external authorization ended.
 *
 * `authorizePaymentSession`'s three outcomes, plus `processing`: the merchant's
 * gateway accepted the payment and will report the outcome later.
 */
export type AuthorizeExternalPaymentSessionResult = AuthorizationOutcome

/**
 * Create the Payment Authorization for a session on an external setting, and
 * wait for the merchant's gateway to answer.
 *
 * The API relays the authorization to the setting's `authorization_url` in a
 * background job, and reads the answer this way:
 *
 * - HTTP 202 with a `data.action_id`: the authorization is `processing`. The
 *   Payment Session stays `unpaid` and does not count toward the order's
 *   coverage, so the order cannot be placed yet. The gateway reports the
 *   outcome later through the setting's webhook, and the API places the order
 *   then if the setting has `auto_place`.
 * - `success` true: `succeeded`, and the session is authorized.
 * - anything else: `failed`. The gateway's reason stays in the authorization's
 *   `response_data`, which a storefront token cannot read.
 *
 * That is why `processing` is reported here rather than read as money taken,
 * which is what `authorizePaymentSession` does for a card gateway's charge.
 */
export async function authorizeExternalPaymentSession({
  attempts = DEFAULT_AUTHORIZATION_ATTEMPTS,
  intervalMs = DEFAULT_AUTHORIZATION_INTERVAL_MS,
  ...params
}: AuthorizeExternalPaymentSessionParams): Promise<AuthorizeExternalPaymentSessionResult> {
  return await createAndPollAuthorization({ ...params, attempts, intervalMs }, "outcome")
}
