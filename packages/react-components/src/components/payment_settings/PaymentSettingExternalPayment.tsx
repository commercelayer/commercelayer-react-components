import {
  authorizeExternalPaymentSession,
  EXTERNAL_SETTING_TYPE,
  externalSettingCallsSessionUrl,
  hasLiveAuthorization,
  readExternalResponseData,
} from "@commercelayer/core-components"
import type { PaymentSession } from "@commercelayer/sdk"
import { type JSX, useContext, useEffect, useRef, useState } from "react"
import Parent from "#components/utils/Parent"
import CommerceLayerContext from "#context/CommerceLayerContext"
import OrderContext from "#context/OrderContext"
import PaymentSettingChildrenContext from "#context/PaymentSettingChildrenContext"
import { useCollectionPermitted } from "#hooks/useCollectionPermitted"
import { usePaymentSettingLoader } from "#hooks/usePaymentSettingLoader"
import { useStickySessionValue } from "#hooks/useStickySessionValue"
import type { BaseError } from "#typings/errors"
import type { ChildrenFunction, LoaderType } from "#typings/index"
import {
  authorizeExternal,
  clearExternalHandoff,
  type ExternalAuthorizeResult,
  externalPaymentError,
  markExternalHandoff,
  warnIfNotAutoPlaced,
} from "#utils/externalPayment"
import {
  type PaymentGatewaySubmitResult,
  registerHostCollection,
  setCollecting,
  setCollectionReady,
  setOutOfBandCollection,
} from "#utils/paymentGatewayStore"
import type { GiftCardReconciliation } from "#utils/walletGiftCards"

/**
 * What the application did with the gateway's answer when the place button
 * handed it over.
 *
 * - `redirect`: the shopper is being sent to the gateway's page. Nothing more
 *   happens on this page; the payment is finished when they come back.
 * - `collected`: the shopper paid on this page, through the gateway's own SDK.
 *   The payment is authorized and the order placed straight away.
 * - `incomplete`: the shopper has not finished, and the application has said
 *   why. Nothing is charged by the gateway and nothing is reported.
 */
export type PaymentSettingExternalSubmitOutcome = "redirect" | "collected" | "incomplete"

export interface PaymentSettingExternalSubmitParams {
  /**
   * What the merchant's gateway answered when the session was created, as the
   * API stored it: `{ success, data: { … } }`. The gateway decides what `data`
   * holds. `undefined` when the setting has no `session_url`.
   */
  responseData?: Record<string, unknown>
  /** When the gateway said the session expires, if it said. */
  expiresAt?: string | null
  paymentSession: PaymentSession
}

/** How `authorize()` ended. */
export type PaymentSettingExternalAuthorizeResult =
  | ExternalAuthorizeResult
  /** The privacy and terms gate is closed, so nothing was charged. */
  | { status: "not_permitted"; code: "TermsNotAccepted" }

export interface PaymentSettingExternalPaymentChildrenProps {
  /** Whether this setting is the shopper's current choice. */
  isSelected: boolean
  /** Whether the Payment Session is being created right now. */
  isPending: boolean
  /** The Payment Session backing the selection, once it exists. */
  currentPaymentSession?: PaymentSession
  /** See `PaymentSettingExternalSubmitParams.responseData`. */
  responseData?: Record<string, unknown>
  /** When the gateway said the session expires, if it said. */
  expiresAt?: string | null
  /**
   * Whether the API calls the merchant's gateway when it creates the session,
   * through the setting's `session_url`. Without it `responseData` is always
   * empty, and the payment is authorized straight away.
   */
  callsSessionUrl: boolean
  /**
   * Charge the order's gift cards, then authorize the session, for a payment
   * the application completes through its own control rather than through the
   * place button. Gift cards already charged are skipped. An authorized
   * payment places the order through `<PlaceOrderButton>`, as an
   * **Out-of-Band Collection**.
   */
  authorize: () => Promise<PaymentSettingExternalAuthorizeResult>
  /** A payment is being authorized right now. */
  isSubmitting: boolean
  /**
   * The gateway accepted the payment and will report the outcome later. The
   * order cannot be placed until then: the API places it when the outcome
   * arrives, if the setting has `auto_place`. The application's cue to tell
   * the shopper the payment is being processed.
   */
  isProcessing: boolean
  /**
   * The code behind the last failure: `TermsNotAccepted`, `GiftCardRefused`,
   * or the authorization's status (`failed`) when the gateway refused. Map it
   * to copy in the checkout's language; the `message` on `errors` is an
   * English fallback.
   */
  lastErrorCode?: string
  errors: BaseError[]
}

interface Props {
  children?: ChildrenFunction<PaymentSettingExternalPaymentChildrenProps>
  /**
   * Called when the shopper presses the place button, after the privacy and
   * terms gate and after the gift cards are charged, with the gateway's answer.
   * The gateway decides what that answer holds, so what to do with it is the
   * application's: send the shopper to a page, or confirm through the
   * gateway's SDK. Say which, by what it returns.
   *
   * Without it, the place button authorizes the session straight away: right
   * for a setting without a `session_url`, or one whose gateway needs nothing
   * from the browser.
   */
  onSubmit?: (
    params: PaymentSettingExternalSubmitParams
  ) => PaymentSettingExternalSubmitOutcome | Promise<PaymentSettingExternalSubmitOutcome>
  /**
   * Shown while the Payment Session is created, in place of `<PaymentSetting>`'s
   * `loader` for this setting. There is no gateway SDK to wait for after that.
   */
  loader?: LoaderType
}

/**
 * The external Payment Setting (`payment_setting_externals`): a gateway the
 * merchant runs, for an order on the `payment_sessions` model. The API calls
 * the merchant's URLs for every step and never talks to a payment provider
 * itself.
 *
 * The gateway decides what its answer to the session holds — a page to send
 * the shopper to, a client secret, anything — so this component cannot know
 * what to render. It renders nothing of its own and hands the application the
 * flow instead: the answer, through `children` and `onSubmit`, and the
 * authorization.
 *
 * **The place button is the pay button.** Its click runs the privacy and terms
 * gate and charges the gift cards, then hands the gateway's answer to
 * `onSubmit`:
 *
 * - On a `redirect`, the session is written down in this tab before the
 *   shopper leaves. `<PaymentSetting>` finds it when they come back, and
 *   authorizes it — the gateway's `authorization_url` checks they paid — and
 *   the order is placed. The gateway chooses the return URL, so nothing of
 *   ours, and no gateway-specific parameter, is read from it.
 * - On `collected`, or without `onSubmit`, the session is authorized at once.
 *
 * An authorization can succeed, fail, or stay `processing` while the gateway
 * settles it. A `processing` one leaves the session unpaid, so the order is not
 * placed from here: the API places it when the gateway reports the outcome,
 * with the setting's `auto_place` on. `isProcessing` says so.
 *
 * Renders `null` for every setting that is not external, so it can be dropped
 * inside `<PaymentSetting>` alongside other settings' components.
 */
export function PaymentSettingExternalPayment(props: Props): JSX.Element | null {
  const { children, onSubmit } = props
  const loader = usePaymentSettingLoader(props.loader)
  const { setting, currentPaymentSession, isSelected, isPending, readonly } = useContext(
    PaymentSettingChildrenContext
  )
  const { order, getOrder } = useContext(OrderContext)
  const { accessToken, interceptors } = useContext(CommerceLayerContext)
  const collectionPermitted = useCollectionPermitted()

  const isExternal = setting?.type === EXTERNAL_SETTING_TYPE
  // Remembered across a refetch whose `fields` leave `response_data` out, so an
  // application rendering from it does not lose it under the shopper.
  const responseData = useStickySessionValue(currentPaymentSession, readExternalResponseData)

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [processingSessionId, setProcessingSessionId] = useState<string | null>(null)
  const [errors, setErrors] = useState<BaseError[]>([])
  const [lastErrorCode, setLastErrorCode] = useState<string | undefined>(undefined)
  const reconciliationRef = useRef<GiftCardReconciliation>({ pending: false })

  const orderId = order?.id
  const sessionId = currentPaymentSession?.id
  const shouldCollect = isExternal && isSelected === true && readonly !== true && sessionId != null

  // The current values, for `submit`, which the place button calls long after
  // the render that registered it.
  const latestRef = useRef({
    order,
    getOrder,
    accessToken,
    interceptors,
    session: currentPaymentSession,
    responseData,
    onSubmit,
    collectionPermitted,
    setting,
  })
  latestRef.current = {
    order,
    getOrder,
    accessToken,
    interceptors,
    session: currentPaymentSession,
    responseData,
    onSubmit,
    collectionPermitted,
    setting,
  }

  const fail = (code: string, message: string): BaseError => {
    const error = externalPaymentError(code, message)
    setLastErrorCode(code)
    setErrors([error])
    return error
  }

  const reportProcessing = (paymentSessionId: string): void => {
    setProcessingSessionId(paymentSessionId)
    warnIfNotAutoPlaced(latestRef.current.setting)
  }

  /** The place button's click, once the terms gate and the gift cards are behind it. */
  const submit = async (): Promise<PaymentGatewaySubmitResult> => {
    const current = latestRef.current
    const session = current.session
    if (session == null || current.order == null || current.accessToken == null) {
      return { status: "incomplete" }
    }

    // An authorization already on the session is the payment, whatever this
    // click would have done: a second one would ask the gateway twice.
    const authorizationStatus = session.payment_authorization?.status
    if (authorizationStatus === "processing") return { status: "processing" }
    if (hasLiveAuthorization(session)) return { status: "completed" }

    setErrors([])
    setLastErrorCode(undefined)

    if (current.onSubmit != null) {
      // Written before the application is called, not after: once it sends
      // the shopper away, nothing after that call is sure to run.
      markExternalHandoff(current.order.id, session.id)
      let outcome: PaymentSettingExternalSubmitOutcome
      try {
        outcome = await current.onSubmit({
          responseData: current.responseData,
          expiresAt: session.expires_at,
          paymentSession: session,
        })
      } catch {
        // The application's own code broke, and nothing says whether the
        // shopper reached the gateway. Reported, and nothing is undone.
        clearExternalHandoff(current.order.id)
        fail("ExternalSubmitFailed", "The payment could not be started.")
        return { status: "unknown", code: "ExternalSubmitFailed" }
      }
      // The page is leaving. The handoff stays for the return to find.
      if (outcome === "redirect") return { status: "incomplete" }
      clearExternalHandoff(current.order.id)
      if (outcome === "incomplete") return { status: "incomplete" }
    }

    setIsSubmitting(true)
    setCollecting(current.order.id, true)
    try {
      // The gift cards are already charged: the place button did it before
      // calling this.
      const result = await authorizeExternalPaymentSession({
        accessToken: current.accessToken,
        interceptors: current.interceptors,
        paymentSessionId: session.id,
      })
      switch (result.status) {
        case "authorized":
          return { status: "completed" }
        case "processing":
          reportProcessing(session.id)
          return { status: "processing" }
        case "refused":
          setLastErrorCode(result.code)
          return { status: "failed", code: result.code }
        case "unknown":
          setLastErrorCode(result.code)
          return { status: "unknown", code: result.code }
      }
    } finally {
      setCollecting(current.order.id, false)
      setIsSubmitting(false)
    }
  }
  const submitRef = useRef(submit)
  submitRef.current = submit

  // biome-ignore lint/correctness/useExhaustiveDependencies: registered once per session; `submit` is read through its ref
  useEffect(() => {
    if (!shouldCollect) return
    const deregister = registerHostCollection(orderId, () => submitRef.current())
    // Nothing for the shopper to fill in here: the button can submit at once.
    setCollectionReady(orderId, true)
    return deregister
  }, [shouldCollect, orderId, sessionId])

  /** A payment the application completes through its own control. */
  const authorize = async (): Promise<PaymentSettingExternalAuthorizeResult> => {
    const current = latestRef.current
    const session = current.session
    if (!current.collectionPermitted) {
      fail("TermsNotAccepted", "Accept the terms and conditions to continue.")
      return { status: "not_permitted", code: "TermsNotAccepted" }
    }
    if (session == null || current.order == null || current.accessToken == null || isSubmitting) {
      fail("NotReady", "The payment could not be started.")
      return { status: "unknown", code: "NotReady" }
    }
    const currentOrderId = current.order.id

    // As in `submit`: an authorization already on the session is the payment,
    // and a second one would ask the gateway twice.
    if (session.payment_authorization?.status === "processing") {
      reportProcessing(session.id)
      return { status: "processing" }
    }
    if (hasLiveAuthorization(session)) {
      setOutOfBandCollection(currentOrderId, "done")
      return { status: "authorized" }
    }

    setErrors([])
    setLastErrorCode(undefined)
    setIsSubmitting(true)
    // From here a payment is in flight that nothing on the order records yet:
    // the method stays locked, and the place button shows it is busy.
    setCollecting(currentOrderId, true)
    setOutOfBandCollection(currentOrderId, "in-progress")
    try {
      const result = await authorizeExternal({
        accessToken: current.accessToken,
        interceptors: current.interceptors,
        order: current.order,
        getOrder: current.getOrder,
        paymentSessionId: session.id,
        reconciliation: reconciliationRef.current,
      })
      switch (result.status) {
        case "authorized":
          // Money taken and nobody pressed the place button: it takes the
          // order the rest of the way on its own.
          setOutOfBandCollection(currentOrderId, "done")
          break
        case "processing":
          reportProcessing(session.id)
          setOutOfBandCollection(currentOrderId, "no")
          await refetch(currentOrderId)
          break
        case "gift_card_refused":
          // Nothing was asked of the gateway, so the session is not burnt.
          setLastErrorCode(result.code)
          setErrors(result.errors)
          setOutOfBandCollection(currentOrderId, "no")
          break
        case "refused":
          setOutOfBandCollection(currentOrderId, "failed", [
            fail(result.code, "The payment was declined."),
          ])
          break
        case "unknown":
          setOutOfBandCollection(currentOrderId, "failed", [
            fail(result.code, "The payment could not be confirmed."),
          ])
          break
      }
      return result
    } catch (error) {
      // Thrown from somewhere nothing above expected, possibly after the
      // authorization was created: reported, and never rolled back.
      const code = "payment_not_confirmed"
      setOutOfBandCollection(currentOrderId, "failed", [
        fail(
          code,
          error instanceof Error && error.message !== ""
            ? error.message
            : "The payment could not be confirmed."
        ),
      ])
      return { status: "unknown", code }
    } finally {
      setCollecting(currentOrderId, false)
      setIsSubmitting(false)
    }
  }

  const refetch = async (id: string): Promise<void> => {
    try {
      await latestRef.current.getOrder(id)
    } catch {
      // The outcome is what matters; a failed refetch must not replace it.
    }
  }

  if (!isExternal) return null

  // Read from the order, so it survives a reload: the authorization the
  // gateway is settling is on the session until it reports back.
  const isProcessing =
    currentPaymentSession != null &&
    (currentPaymentSession.payment_authorization?.status === "processing" ||
      processingSessionId === currentPaymentSession.id)

  // The session being created is the only wait there is.
  const placeholder = isPending === true && readonly !== true ? loader : null
  if (children == null) return placeholder

  const parentProps: PaymentSettingExternalPaymentChildrenProps = {
    isSelected: isSelected === true,
    isPending: isPending === true,
    currentPaymentSession,
    responseData: isSelected === true ? responseData : undefined,
    expiresAt: currentPaymentSession?.expires_at,
    callsSessionUrl: externalSettingCallsSessionUrl(setting),
    authorize,
    isSubmitting,
    isProcessing,
    lastErrorCode,
    errors,
  }

  return (
    <>
      {placeholder}
      <Parent {...parentProps}>{children}</Parent>
    </>
  )
}

export default PaymentSettingExternalPayment
