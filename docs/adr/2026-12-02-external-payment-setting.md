# The external payment setting: the flow without the UI

**Date:** 2026-12-02
**Status:** accepted — unit-tested; not yet run against a merchant gateway on staging
**Scope:** `<PaymentSettingExternalPayment>`, `useExternalRedirectResume` and
`authorizeExternalPaymentSession`, for `payment_setting_externals` on the `payment_sessions` model
(issue #983). The `payment_source` model's `<ExternalGateway>` and `<ExternalPayment>` are
untouched.

## Context

An external setting is a gateway the merchant runs: the API calls the merchant's URLs for every
step, signed with the setting's shared secret, and never talks to a payment provider itself.
Verified against the API (`app/models/payment/session/external.rb`,
`app/lib/response/external_data.rb`, `app/models/payment_setting_external.rb`) and against the
Mollie gateway in the payments playground (`src/gateways/mollie`):

- **The session.** With a `session_url`, the API sends it the **order** — not the session, so
  `client_data` never reaches the gateway — and stores the gateway's whole body in
  `response_data`: `{ success, data: { id, expires_at, … } }`. `data.id` becomes the session's
  `token`, and `data.expires_at` its expiry. Without a `session_url`, the session is created with a
  random token and an empty `response_data`, and no gateway is called.
- **What a storefront token reads.** `response_data` on the session, and `session_url`,
  `token_url` and `auto_place` on the setting. There is no derived "vaultable" flag.
- **The authorization.** `POST payment_authorizations` answers `pending` and a background job
  relays it to `authorization_url`. The answer decides the status: HTTP 202 with `data.action_id`
  is `processing`, `success` true is `succeeded`, anything else is `failed`. The synchronous path
  never produces `declined`, and a network error leaves it `pending`.
- **`processing` places nothing.** The session stays `unpaid` until the authorization succeeds, so
  it does not count toward coverage and `_place` is refused. The gateway reports the outcome later
  to `/webhook_callbacks/payment_setting_externals/:id`; on success the session is authorized and,
  with `auto_place` on, the order is placed.
- **Storing the instrument.** `vaulting: true` is refused unless the setting has a `token_url`. A
  `payment_source_token` in a synchronously successful authorization's answer is linked as a
  payment wallet; never on the webhook path, and silently not on an order without a customer.
- **The return URL is the gateway's.** The playground's `session_url` builds it, and puts
  `mollie_return=1` in it. Nothing of ours can ride along.

## Decision

### The library exposes the flow, the application renders it

The gateway decides what `response_data.data` holds: a redirect URL, a client secret, anything. So
the component renders nothing of its own. It hands the application `responseData`, `expiresAt`,
`callsSessionUrl`, `isProcessing` and an `authorize()` through `children`, and takes an `onSubmit`
callback for the place button's click.

### The place button is the pay button

`<PaymentSettingExternalPayment>` registers a host collection, so the place button's click runs the
privacy-and-terms gate and charges the gift cards before anything else, as for a card. Its
`submit` then:

- skips the gateway when the session already carries a live authorization: `processing` is
  reported as such, anything else as collected;
- calls `onSubmit` with the gateway's answer, when there is one, and acts on what it returns:
  `redirect` leaves the page to the gateway, `collected` authorizes now, `incomplete` stops
  without a word. The return value is required, not defaulted: an application that forgot to
  return `collected` would otherwise leave a handoff behind for the next load to authorize;
- without `onSubmit`, authorizes straight away. That is the flow for a setting without a
  `session_url`, which this decides is supported: the gateway hears of the payment only at the
  authorization.

`authorize()` is the same authorization for an application that completes the payment through its
own control. It checks the terms gate itself, charges the gift cards with the refetch rule from
#912 (`authorizeWalletGiftCards`), and reports through the **Out-of-Band Collection** like
PayPal's button.

### Gift cards before the redirect, not on the return

The issue, and the playground, charge the gift cards when the shopper comes back. Then a refused
card, once the shopper has paid on the gateway's page, leaves a paid order that cannot be placed.
Every other setting charges them before the gateway takes the money, and so does this one: on the
place button's click, before `onSubmit`. `authorize()` on the return still charges any card not
yet charged, which on a redirect is none.

### The return is recognised from a handoff in `sessionStorage`

Without a parameter of ours in the URL, a return cannot be told from a reload by the order alone:
in both the session is `unpaid` with no authorization. Authorizing on every load would turn a
reload before paying into a refused authorization and a burnt session. So the component writes
`{ orderId → sessionId }` to `sessionStorage` before calling `onSubmit`, and
`useExternalRedirectResume` — a hook in `<PaymentSetting>`, like the other gateways' resumes —
reads it on the next load, clears it, and authorizes that session if it is still `unpaid` with no
live authorization and the order is still a draft or pending. A missing session, or one already
authorized, is left alone without an error.

Considered and rejected:

- **A marker in the session's `client_data`.** Survives across tabs, but costs a write per attempt
  and reaches `authorization_url`.
- **A `resume()` for the application to call.** Pushes the detection — usually the gateway's own
  parameter — onto every checkout.

`sessionStorage` and not `localStorage`: a redirect comes back to the tab it left from, and a
marker every tab shares would make a second checkout tab authorize a payment the first is still
making. The cost is a gateway that comes back in a new tab: the payment is not finished by the
library, and the shopper pays again.

### `processing` is an outcome, not money taken

`authorizePaymentSession` reads `processing` as money taken, which is right for a card gateway's
charge under `auto_capture`. For an external gateway it would start a place that waits out its
budget and reports a coverage error on a payment still in flight. So
`authorizeExternalPaymentSession` reports it on its own, the handoff's `submit` gains a
`processing` outcome, and `<PlaceOrderButton>` stops on it without an error. The component reads
`isProcessing` back from the session's authorization, so it survives a reload, and warns in
development when the setting has no `auto_place`, since then nobody places the order.

### Storing the instrument

The external setting joins the settings whose consent is the application's, and only when it has a
`token_url`; `canSaveCard` is false for a guest, as everywhere.

## Consequences

- An external setting is now offered by `<PaymentSetting>` instead of being skipped.
- The handoff's `submit` has five outcomes. A gateway component that never returns `processing`
  is unaffected.
- A shopper who comes back without paying gets the gateway's refusal, reported at the place button,
  and the burnt session is cleared for them to pick the setting again.
- Not covered: a gateway that returns in another tab, and paying with a stored external wallet.
- mfe-checkout needs its own change to render the setting on `payment_sessions` orders.
