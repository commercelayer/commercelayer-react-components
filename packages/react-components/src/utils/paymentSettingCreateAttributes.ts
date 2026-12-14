import {
  ADYEN_SETTING_TYPE,
  BRAINTREE_SETTING_TYPE,
  buildGatewayReturnUrl,
  CHECKOUT_COM_RETURN_PARAM,
  CHECKOUT_COM_SETTING_TYPE,
  EXTERNAL_SETTING_TYPE,
  isExternalSettingVaultable,
  PAYPAL_SETTING_TYPE,
  readPayPalClientId,
  STRIPE_SETTING_TYPE,
} from "@commercelayer/core-components"
import type { PaymentSetting } from "@commercelayer/sdk"
import { getPublicIP } from "#utils/getPublicIp"
import { isGuestToken } from "#utils/isGuestToken"

/**
 * Extra attributes a Payment Setting needs on the `POST` that creates its
 * Payment Session.
 *
 * Sent at creation and never patched afterwards, because for a gateway like
 * Adyen the gateway-side session is built from them right there — and
 * `PATCH { _refresh: true }` is a no-op for it, so a session created without
 * them cannot be corrected, only replaced.
 */
export interface PaymentSettingCreateAttributes {
  clientData?: Record<string, unknown>
  /**
   * Whether the session must store the instrument. Present only for a setting
   * that decides it on its own; absent where the shopper decides, which is what
   * lets the adopted session carry their earlier choice.
   */
  vaulting?: boolean
}

interface BuilderParams {
  setting: PaymentSetting
  accessToken?: string
  /**
   * Where the gateway should send the shopper back to, when the application has
   * an opinion. Falls back to the current location.
   */
  returnUrl?: string
}

type Builder = (
  params: BuilderParams
) => PaymentSettingCreateAttributes | Promise<PaymentSettingCreateAttributes>

/**
 * Per-setting-type creation attributes, as a table.
 *
 * A table rather than a branch inside `<PaymentSetting>`: that component
 * already carries one condition for gift cards and one for unimplemented types,
 * and a third would start a pattern where every new gateway adds an `if` to a
 * generic component. Keeping the knowledge here means `<PaymentSetting>` stays
 * the thing that creates sessions without knowing what any of them are for.
 *
 * It cannot live in the gateway component either. The selection *is* the
 * session — the order carries no `payment_setting` relationship — so deferring
 * creation to a child would leave nothing for `findCurrentPaymentSession` to
 * read: the radio would not light up and a reload would lose the choice.
 */
const BUILDERS: Record<string, Builder> = {
  [ADYEN_SETTING_TYPE]: async ({ accessToken, returnUrl }) => ({
    ...(await adyenClientData(returnUrl)),
    // Makes the API send Adyen `storePaymentMethodMode: askForConsent`, the
    // customer's `shopperReference` and the matching `recurringProcessingModel`
    // — which is what renders the Drop-in's own save-card checkbox and the cards
    // already stored. On for every signed-in customer and never decided here:
    // the checkbox is where the shopper chooses. A card they tick arrives as a
    // `payment_wallet` from Adyen's `RECURRING_CONTRACT` webhook.
    //
    // Gated on the **token**, not on `order.customer`. Commerce Layer puts a
    // customer on nearly every order that has an email and falls back to that
    // email for `shopper_reference` — so gating on the order would store a card
    // against a guest's address and show it, last four digits and expiry, to
    // the next visitor who typed the same one. `<PlaceOrderButtonPaymentSource>`
    // gates `_save_payment_source_to_customer_wallet` the same way.
    vaulting: isAuthenticatedCustomer(accessToken),
  }),
  [CHECKOUT_COM_SETTING_TYPE]: ({ returnUrl }) => checkoutComClientData(returnUrl),
  [PAYPAL_SETTING_TYPE]: () => ({
    // Required whenever the session stores the PayPal account, and refused
    // without them, though PayPal's window here is a popup that never sends
    // the shopper to either. Sent on every session rather than only on a
    // vaulting one, because whether it vaults is the shopper's choice and is
    // merged in after this runs.
    //
    // The page without its query string, and never the application's
    // `returnUrl`: nobody is sent here, so nothing needs reloading, and a
    // checkout's query string can carry its access token — which has no
    // business reaching PayPal.
    ...(typeof window !== "undefined"
      ? {
          clientData: {
            return_url: window.location.origin + window.location.pathname,
            cancel_url: window.location.origin + window.location.pathname,
          },
        }
      : {}),
  }),
}

/**
 * Settings whose payment form cannot ask for consent to store the instrument,
 * so the application has to.
 *
 * - **Stripe:** its Payment Element, driven by the PaymentIntent's client
 *   secret, has no consent checkbox of its own — that would take a Customer
 *   Session, which only a secret key can create.
 * - **Braintree:** Hosted Fields are bare inputs, with no checkbox to offer.
 *   The choice goes with the session, not with the card fields: a shopper who
 *   ticks it and then pays with Apple Pay on the same setting stores that
 *   instead, so the copy should say "payment method", not "card". PayPal
 *   through Braintree is paid but never stored.
 * - **PayPal:** its window asks the shopper to agree to future payments only
 *   once the session has asked to store the account, so the asking has to
 *   come first, from the application.
 * - **Checkout.com:** its web components store the card when the payment
 *   session says so, without a word to the shopper. The API asks for storage
 *   when the session has `vaulting: true`, so the choice has to be made before
 *   the session exists.
 *
 * - **External:** the merchant's gateway gets `vaulting` with the session and
 *   decides what to do with it; nothing of ours is on screen to ask. Only for a
 *   setting with a `token_url`, the one the API stores an instrument for.
 *
 * Adyen's Drop-in asks on its own, which is why Adyen is not here.
 */
const CONSENT_BY_APPLICATION: readonly string[] = [
  STRIPE_SETTING_TYPE,
  BRAINTREE_SETTING_TYPE,
  PAYPAL_SETTING_TYPE,
  CHECKOUT_COM_SETTING_TYPE,
  EXTERNAL_SETTING_TYPE,
]

/**
 * Whether the application should offer the shopper a "save this card" choice
 * for this setting.
 *
 * Gated on the token for the reason the Adyen builder is: a wallet belongs to a
 * customer, and on a guest order Commerce Layer's customer is just whoever
 * typed that email.
 */
export function offersSaveCard(params: Pick<BuilderParams, "setting" | "accessToken">): boolean {
  // The API refuses `vaulting: true` on an external setting without a
  // `token_url`, so offering the choice there would make the session fail.
  if (
    params.setting.type === EXTERNAL_SETTING_TYPE &&
    !isExternalSettingVaultable(params.setting)
  ) {
    return false
  }
  return (
    CONSENT_BY_APPLICATION.includes(params.setting.type) &&
    isAuthenticatedCustomer(params.accessToken)
  )
}

/**
 * Attributes to add to `createPaymentSession` for this setting. Empty for every
 * setting with nothing to collect.
 */
export async function paymentSettingCreateAttributes(
  params: BuilderParams
): Promise<PaymentSettingCreateAttributes> {
  return (await BUILDERS[params.setting.type]?.(params)) ?? {}
}

/**
 * Adyen's own cap on `returnUrl`, from gateway version 72 onwards.
 *
 * Over the cap, Adyen refuses the session with `Field 'returnUrl' may not
 * exceed 1024 characters`, which Commerce Layer relays alongside `token - can't
 * be blank` — the token is assigned before the gateway call and not persisted
 * when it fails, so the second error is collateral and the pair points at
 * nothing an application recognises. A storefront whose credentials live in the
 * query string blows past it on the JWT alone.
 *
 * Older versions do not validate it, and `payment_setting_adyens` defaults to
 * the newest version it supports — so an existing setting can work for months
 * and a newly created one fail immediately.
 */
export const ADYEN_RETURN_URL_MAX_LENGTH = 1024

/**
 * The `client_data` an Adyen session is created with.
 *
 * - `return_url` is forwarded to Adyen `/sessions`. Derived from the current
 *   location when the application says nothing, which is right for a checkout
 *   whose URL is reloadable as it stands. It is not right for one whose
 *   credentials live in the query string: from gateway version 72 Adyen
 *   refuses a `returnUrl` over 1024 characters, and an access token alone can
 *   exceed that. Such an application passes `returnUrl` and re-authenticates
 *   the return itself.
 * - `shopper_ip` is not forwarded to `/sessions`. It is read when Commerce
 *   Layer authorizes through Adyen `/payments` itself — a stored card, or a
 *   payment method sent in `client_data` — where the request leaves from
 *   Commerce Layer's servers, so the IP Adyen uses for its risk checks has to
 *   be passed along. Sent at creation because that is the only time
 *   `client_data` is set here. Left out when the lookup fails: an empty string
 *   is not an IP.
 */
async function adyenClientData(returnUrl?: string): Promise<PaymentSettingCreateAttributes> {
  if (typeof window === "undefined") return {}
  const url = adyenReturnUrl(returnUrl)
  const shopperIp = await getPublicIP()
  return {
    clientData: {
      return_url: url,
      ...(shopperIp !== "" ? { shopper_ip: shopperIp } : {}),
    },
  }
}

/**
 * The `client_data.return_url` for an Adyen session, with a warning if it
 * cannot be used.
 *
 * The check lives here rather than in the builder because this is where the
 * value is about to be handed to Adyen — so it also covers a `returnUrl` the
 * application supplied, which a check inside the builder would never see.
 */
function adyenReturnUrl(returnUrl?: string): string {
  const url = returnUrl ?? buildGatewayReturnUrl(window.location.href)

  if (url.length > ADYEN_RETURN_URL_MAX_LENGTH && process.env.NODE_ENV !== "production") {
    console.warn(
      `[commercelayer] the Adyen return URL is ${url.length} characters, over Adyen's limit of ` +
        `${ADYEN_RETURN_URL_MAX_LENGTH}. Creating the Payment Session will fail. Pass \`returnUrl\` ` +
        "to <PaymentSetting> with a URL this application can reload — commonly the same one " +
        "without its access token, re-authenticating the return from storage."
    )
  }
  return url
}

/**
 * The `client_data` a Checkout.com session is created with: the URLs
 * Checkout.com sends the shopper back to after a 3DS redirect.
 *
 * Required on every session, not only on one that will redirect: the API
 * creates a Checkout.com payment session for each Payment Session, and
 * Checkout.com refuses one without them. Which of the two the shopper comes
 * back to is the only word on the outcome a browser gets — the payment itself
 * can only be read with the secret key — so each carries
 * `CHECKOUT_COM_RETURN_PARAM` with a different value.
 *
 * Built from the application's `returnUrl` when it has one, for the reason
 * Adyen's is: a checkout whose credentials live in the query string wants them
 * kept out of a URL handed to a gateway.
 */
function checkoutComClientData(returnUrl?: string): PaymentSettingCreateAttributes {
  if (typeof window === "undefined") return {}
  const base = returnUrl ?? buildGatewayReturnUrl(window.location.href)
  return {
    clientData: {
      success_url: withReturnParam(base, "success"),
      failure_url: withReturnParam(base, "failure"),
    },
  }
}

function withReturnParam(base: string, outcome: "success" | "failure"): string {
  try {
    const url = new URL(base)
    url.searchParams.set(CHECKOUT_COM_RETURN_PARAM, outcome)
    return url.toString()
  } catch {
    // Not a URL we can add to. Checkout.com will refuse the session, which is
    // better reported by the API than guessed at here.
    return base
  }
}

/**
 * Why this setting cannot be offered, or `undefined` when it can.
 *
 * The string is a development-only warning, not copy: a setting that fails here
 * is skipped exactly like an unimplemented one, because a radio button that
 * does nothing when clicked is worse for the shopper than no radio button.
 */
export function paymentSettingUnusableReason(setting: PaymentSetting): string | undefined {
  // `available_payment_settings` returns the market's settings with no
  // `.enabled` filter — unlike `available_payment_methods` on the older model —
  // so a gateway an organization has switched off still arrives here.
  if (setting.disabled_at != null) return "the setting is disabled"

  // `public_key` is optional and, unlike `api_key`, not validated for presence,
  // so a setting that charges perfectly well server-side can carry none.
  // Without it the browser has no publishable credential and neither Adyen's
  // Drop-in, Stripe's Elements nor Checkout.com's web components can boot.
  if (
    setting.type === ADYEN_SETTING_TYPE ||
    setting.type === STRIPE_SETTING_TYPE ||
    setting.type === CHECKOUT_COM_SETTING_TYPE
  ) {
    const key = (setting as { public_key?: string | null }).public_key
    if (typeof key !== "string" || key === "") return "the setting has no public_key"
  }

  // PayPal's SDK loads with the setting's `client_id`, which a setting can be
  // read without — a consumer's `fields` allowlist, for one.
  if (setting.type === PAYPAL_SETTING_TYPE && readPayPalClientId(setting) == null) {
    return "the setting has no client_id"
  }

  return undefined
}

/**
 * Whether the access token belongs to a signed-in customer.
 *
 * A malformed token is treated as a guest: the only thing riding on this is
 * whether a card may be saved, and defaulting to "no" is the safe answer.
 */
function isAuthenticatedCustomer(accessToken?: string): boolean {
  if (accessToken == null) return false
  try {
    return !isGuestToken(accessToken)
  } catch {
    return false
  }
}
