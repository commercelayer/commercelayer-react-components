import { hasLiveAuthorization, isExternalSession } from "@commercelayer/core-components"
import type { Order, PaymentSession } from "@commercelayer/sdk"
import { useContext, useEffect, useRef } from "react"
import CommerceLayerContext from "#context/CommerceLayerContext"
import OrderContext from "#context/OrderContext"
import type { BaseError } from "#typings/errors"
import {
  authorizeExternal,
  clearExternalHandoff,
  externalPaymentError,
  readExternalHandoff,
  warnIfNotAutoPlaced,
} from "#utils/externalPayment"
import { setCollecting, setOutOfBandCollection } from "#utils/paymentGatewayStore"
import { reportAuthorizedWhileAway } from "#utils/redirectResume"
import type { GiftCardReconciliation } from "#utils/walletGiftCards"

/**
 * Handoffs already acted on, process-wide: two `<PaymentSetting>` trees, or a
 * remount before the refetch lands, would otherwise authorize the same session
 * twice.
 */
const handled = new Set<string>()

/** Test-only: forget the handoffs acted on. */
export function resetExternalRedirectResume(): void {
  handled.clear()
}

/**
 * Finish an external payment the shopper has come back to the checkout from.
 *
 * An external gateway's `session_url` answers with whatever the merchant's
 * gateway needs — most often a page to send the shopper to. The shopper pays
 * there and comes back to a URL the gateway chose, with nothing of ours in it.
 * So `<PaymentSettingExternalPayment>` writes the session down before handing
 * off (`markExternalHandoff`), and this reads it back on the next load.
 *
 * The session is authorized only while it is still `unpaid` with no live
 * authorization: authorizing it again would ask the gateway for the money
 * twice. One already authorized was authorized by the API, from the gateway's
 * webhook, while the shopper was on the way back; the collection is then
 * reported `done` so the order still gets placed, unless the authorization is
 * still `processing`, which the API settles and places on its own. The
 * gateway's `authorization_url` is what checks that the shopper really paid,
 * so a shopper who came back without paying gets a refused authorization, and
 * the place button clears the burnt session for them to pick again.
 *
 * The outcomes go where every out-of-band collection's go: `done` makes
 * `<PlaceOrderButton>` place the order, and a refusal is reported there. A
 * `processing` authorization places nothing: the API places the order when the
 * gateway reports back, and `<PaymentSettingExternalPayment>` says so.
 *
 * A hook in `<PaymentSetting>`, like the other gateways' resumes, because it
 * needs no DOM: inside the payment component it would depend on which step the
 * application happens to render.
 */
export function useExternalRedirectResume(): void {
  const { order, getOrder, setOrderErrors } = useContext(OrderContext)
  const { accessToken, interceptors } = useContext(CommerceLayerContext)

  // Rebuilt on every render of their providers, so depending on them would
  // re-run this effect constantly. Only the order itself should.
  const latestRef = useRef({ getOrder, setOrderErrors, accessToken, interceptors })
  latestRef.current = { getOrder, setOrderErrors, accessToken, interceptors }
  const reconciliationRef = useRef<GiftCardReconciliation>({ pending: false })

  useEffect(() => {
    if (typeof window === "undefined" || order == null) return
    const paymentSessionId = readExternalHandoff(order.id)
    if (paymentSessionId == null) return

    // The order has not arrived with its sessions, each with its setting and
    // authorization, yet. Both includes come in the same request, so a session
    // with its setting also carries its authorization. Leave the handoff for a
    // later render rather than reading an authorization that is not there.
    if (order.payment_sessions == null) return
    const session = order.payment_sessions.find(({ id }) => id === paymentSessionId)
    if (session != null && session.payment_setting == null) return

    const key = `${order.id}:${paymentSessionId}`
    if (handled.has(key)) return
    // Claimed and cleared either way: with nothing to resume the check must not
    // repeat on every render, and a reload must not authorize a second time.
    handled.add(key)
    clearExternalHandoff(order.id)

    if (session != null && isExternalSession(session) && hasLiveAuthorization(session)) {
      reportAuthorizedWhileAway(order, session)
      return
    }
    if (!isResumable(order, session)) return

    const { accessToken: token, interceptors: requestInterceptors } = latestRef.current
    if (token == null) return

    void resume({
      order,
      session,
      accessToken: token,
      interceptors: requestInterceptors,
      reconciliation: reconciliationRef.current,
      getOrder: (id) => latestRef.current.getOrder(id),
      reportGiftCardErrors: (errors) => {
        latestRef.current.setOrderErrors(errors)
      },
    })
  }, [order])
}

/**
 * Whether the handed-off session can still be authorized.
 *
 * Not when the order has moved on — placed by `auto_place` while the shopper
 * was away, for one — nor when the session is gone, paid, or already carries
 * an authorization that has not failed.
 */
function isResumable(order: Order, session?: PaymentSession): session is PaymentSession {
  if (order.status !== "draft" && order.status !== "pending") return false
  if (session == null || !isExternalSession(session)) return false
  if (session.status !== "unpaid") return false
  return !hasLiveAuthorization(session)
}

interface ResumeParams {
  order: Order
  session: PaymentSession
  accessToken: string
  interceptors?: Parameters<typeof authorizeExternal>[0]["interceptors"]
  reconciliation: GiftCardReconciliation
  getOrder: Parameters<typeof authorizeExternal>[0]["getOrder"]
  reportGiftCardErrors: (errors: BaseError[]) => void
}

async function resume({
  order,
  session,
  accessToken,
  interceptors,
  reconciliation,
  getOrder,
  reportGiftCardErrors,
}: ResumeParams): Promise<void> {
  const orderId = order.id
  // A payment is being finished on this session: the method stays locked, and
  // the place button shows it is busy, until the outcome is in.
  setCollecting(orderId, true)
  setOutOfBandCollection(orderId, "in-progress")
  let refetch = true
  try {
    const result = await authorizeExternal({
      accessToken,
      interceptors,
      order,
      getOrder,
      paymentSessionId: session.id,
      reconciliation,
    })

    switch (result.status) {
      case "authorized":
        // The place button refetches before it places.
        refetch = false
        setOutOfBandCollection(orderId, "done")
        return
      case "processing":
        warnIfNotAutoPlaced(session.payment_setting)
        setOutOfBandCollection(orderId, "no")
        return
      case "gift_card_refused":
        // No authorization was created, so the session is not burnt and must
        // not be cleared as a refusal would: it is the record of what the
        // shopper paid on the gateway's page.
        setOutOfBandCollection(orderId, "no")
        reportGiftCardErrors(result.errors)
        return
      case "refused":
        setOutOfBandCollection(orderId, "failed", [
          externalPaymentError(result.code, "The payment was declined."),
        ])
        return
      case "unknown":
        setOutOfBandCollection(orderId, "failed", [
          externalPaymentError(result.code, "The payment could not be confirmed."),
        ])
        return
    }
  } catch (error) {
    setOutOfBandCollection(orderId, "failed", [
      externalPaymentError(
        "payment_not_confirmed",
        error instanceof Error && error.message !== ""
          ? error.message
          : "The payment could not be confirmed."
      ),
    ])
  } finally {
    setCollecting(orderId, false)
    if (refetch) {
      try {
        await getOrder(orderId)
      } catch {
        // The outcome is what matters; a failed refetch must not replace it.
      }
    }
  }
}

export default useExternalRedirectResume
