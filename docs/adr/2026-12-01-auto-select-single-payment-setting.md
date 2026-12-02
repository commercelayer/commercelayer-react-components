# Selecting the only payment setting: counted on what the order offers, once per order

**Date:** 2026-12-01
**Status:** accepted.
**Scope:**
- `autoSelectSinglePaymentSetting` on `<PaymentSetting>`.
- Orders on the `payment_sessions` model.
- Out of scope: selecting a customer's stored `payment_wallet`, and gift cards.

## Context

`<PaymentMethod autoSelectSinglePaymentMethod>` selects the only payment method an order has. The lifecycle ADR (`2026-08-18-payment-session-lifecycle.md`) left the same prop out of `<PaymentSetting>` on purpose:
- `<PaymentSetting>` renders only the settings this library implements, so "one setting rendered" was not "one option offered".
- Under the right condition it could not fire on any organization that still had unimplemented settings, so it would have shipped untested.

Adyen, Stripe, Braintree, PayPal, Checkout.com and manual settings are now implemented. On the staging organization the `USANEWPAYMENTS-SINGLE` market, created for this, offers a single Stripe setting, so the prop can be tested end to end.

## Decision

### When it selects

All of these must hold:
- **One option offered.** The order's raw `available_payment_settings`, gift cards aside, holds exactly one setting, and this library can offer it: implemented, and nothing in `paymentSettingUnusableReason` against it. A setting the library skips still counts, so an organization with one setting implemented and others not is never committed to the one its shoppers can see.
- **Nothing selected.** `findCurrentPaymentSession` finds no session. A session with a failed authorization doesn't count as a selection there.
- **Something to pay.** The order isn't covered by gift cards.
- **Free to change.** Nothing is collecting, and the component isn't `readonly`.
- **The sessions are loaded.** `payment_sessions` is on the order, each with its `payment_setting`. The SDK leaves a relationship that wasn't included `undefined`. Until the include `<PaymentSetting>` registers has been fetched, an order with a selection would read as one without, and selecting would create a second session.

It selects through `selectSetting`, the radio button's own path. Reuse, `onSelect` and the refetch all behave as for a click.

### Once per order while mounted

The attempt is marked per order id in a ref, at the moment it is made, and before the selection's outcome is known:
- **No loop.** A creation that fails, a 422 for example, is shown as for a click and not retried on the next refetch.
- **After a decline, or a failed selection,** the shopper selects again by hand, as with several settings.
- **The conditions that can change** while the shopper is on the page do not mark the order: the gift cards covering it, a payment collecting, a `readonly` list. The selection is still due once they change.

A reload is a new mount, so an order whose selection was lost to a failed authorization is selected again on the next visit.

### The callback

A function prop is called once the only setting is selected, either by the prop or because the order already had it, after a reload for example. That matches `autoSelectSinglePaymentMethod`, which calls its function whenever the order has a single method.

The callback is read through a ref, and the effect depends on whether the prop is set, not on its identity. An inline function doesn't re-run the effect on every render.

### mfe-checkout

- `CheckoutPaymentSessions` passes `autoSelectSinglePaymentSetting` with no function: the older model's callback only hides a title the newer model doesn't have.
- `onPaymentSessionsChange` now reports to `setPayment` with `background: !isActiveRef.current`, as the older model's auto-select does (#681). A selection the library makes on its own can land after the customer has left the step, and must not move them.

## Consequences

- **One instance per order.** Each `<PaymentSetting>` with the prop selects on its own. Two mounted at once could each create a session, so the prop goes on one of them.
- **The includes have to be registered before the order is fetched.** mfe-checkout mounts `<PaymentSetting>` early for this reason already. An application mounting it later never gets the sessions loaded, and the prop then does nothing rather than duplicating a session.
- **Tests:**
  - Specs in `PaymentSetting.spec.tsx` cover each condition, the callback, waiting for the sessions, and no retry after a failed creation.
  - mfe-checkout's `payment-sessions-auto-select.spec.ts` mints its order in the `USANEWPAYMENTS-SINGLE` market. It checks that the payment step opens with the setting selected, that a reload keeps one session, and that the order is paid with a Stripe card.
