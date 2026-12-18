# Affirm through Adyen: Klarna's route, with the form hidden

**Date:** 2026-12-07
**Status:** accepted, not yet verified end to end.
**Scope:**
- Affirm offered inside the Adyen Drop-in by `<PaymentSettingAdyenPayment>`.
- Orders on the `payment_sessions` model.
- Out of scope: Affirm promotional messaging, and partial captures, which Affirm does not support and which belong to the Core API.

## Context

The legacy `<AdyenPayment>` offers every method `/paymentMethods` returns, so Affirm already works on `adyen_payments` wherever the merchant account has it enabled. `<PaymentSettingAdyenPayment>` passes Adyen an allowlist (`ADYEN_TX_VARIANTS`), and Affirm was not on it.

The Core API needs nothing. The Adyen session it creates already carries what Affirm requires, built from the order: `shopperName`, `shopperEmail`, `telephoneNumber` (from the tax address), `billingAddress` and `deliveryAddress` with `stateOrProvince`, `lineItems` and `countryCode`.

Affirm is a redirect, like Klarna: US, CA and GB, in USD, CAD and GBP, carts of USD 35–30,000 in the US and CAD 50–30,000 in Canada. What sets it apart is its component. In `adyen-web` 6.48.1 `Affirm` extends `OpenInvoiceContainer`, a form with personal details, a billing address and a delivery address, all `editable` by default, and the personal details all required.

`adyen-web` prefills none of it from the Adyen Session. `sanitizeSession` keeps only `id`, `sessionData`, `shopperLocale`, `shopperEmail` and `telephoneNumber` from what the integration passes as `session`, and this component passes only the first two. So, left at its defaults, the shopper would retype their name, phone and both addresses, and what they typed would be sent with the payment, possibly different from the order.

## Decision

**Every fieldset of Affirm's form is `hidden`**, through `paymentMethodsConfiguration.affirm.visibility`.

In `OpenInvoice`, a hidden fieldset is not active (`getInitialActiveFieldsets`). It does not count towards `isValid` (`checkFieldsets` skips inactive fieldsets), and it is left out of the component's data (`getActiveFieldsData`). The form is therefore always valid and submits only `paymentMethod: { type: "affirm" }`. Adyen pays with the shopper data the session carries, so there is one source for it: the order, as Commerce Layer sent it.

What is left behaves as Klarna does, and takes the card's route:
- **Collector:** `<PlaceOrderButton>`, with the Core's `showPayButton: false`. Its `submit` is a navigation to Affirm's page, which needs no user gesture.
- **Gift cards:** authorized first, as for a card.
- **Return:** through `useAdyenRedirectResume`, as for Klarna and a 3DS redirect.

**One difference from Klarna: readiness.** Klarna has no state, so readiness comes from `onSelect` alone. Affirm's form calls `onChange` once, on its first render, with `isValid: true`. The Drop-in calls `onSelect` before that render, so its `isValid` can still be false there, and the `onChange` that follows settles it. The Drop-in renders a method's component only once it has been selected (`PaymentMethodDetails`), so that `onChange` cannot fire while the shopper has another method open.

**Affirm is offered by default**, like Klarna. Adyen lists it in the session only for a market and currency the merchant account has it enabled for, so being offered is evidence it can work.

### Considered: prefilling the form, read-only

`visibility: "readOnly"` with `data` built from the order would show the shopper what Affirm receives. It was rejected for two reasons:
- **The address mapping would exist twice.** `data` would have to repeat the Core API's split of a Commerce Layer address into Adyen's `street` and `houseNumberOrName` (`street_nbr_and_name`), and the copy would drift.
- **A gap would block the payment.** With `readOnly`, a missing value is a field the shopper cannot fix.

The shopper sees the same details on Affirm's own page after the redirect.

## Consequences

- **One line of chrome stays.** `OpenInvoice` always renders `FormInstruction` ("All fields are required unless marked otherwise"), even with no field to show. A checkout that minds it can hide `.adyen-checkout__open-invoice .adyen-checkout-form-instruction`.
- **`Pending` is not new.** Affirm can answer `Pending` after the redirect and send the verdict later with the `AUTHORISATION` webhook. On the Sessions Flow every authorization already stays `pending` until that webhook. The order is placed either way, and `lastResultCode` carries `Pending` for an application that wants to say so.
- **Captures are all or nothing.** Affirm doesn't support capturing less than the authorized amount. Adyen asks to capture it all and refund the difference. That is the Core API's and the OMS's concern, not this component's.

### Assumptions this design rests on

1. **Adyen fills the payment from the session when the component sends no shopper data.** It is how Klarna already works, since its component sends none either. Not yet verified with Affirm: the first sandbox payment confirms it.
2. **The order's addresses have a phone and a state.** The phone comes from the tax address, and `stateOrProvince` from `state_code`. The Core API does not guarantee either: `Address` requires `phone` only when the organization sets `addresses_phone_required`, and nothing requires `state_code`. With the fields hidden, a shopper whose address lacks one cannot add it, and the payment fails at Affirm. The checkout's own address form is what covers it. mfe-checkout asks for both on a US address, and an application that does not has to.
