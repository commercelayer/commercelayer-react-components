import type { Order } from "@commercelayer/sdk"
import { iframeResizer } from "iframe-resizer"
import {
  type CSSProperties,
  type JSX,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"
import CommerceLayerContext from "#context/CommerceLayerContext"
import OrderContext from "#context/OrderContext"
import OrderStorageContext from "#context/OrderStorageContext"
import { subscribe, type TEventDetail, unsubscribe } from "#utils/events"
import { getApplicationLink } from "#utils/getApplicationLink"
import useCustomContext from "#utils/hooks/useCustomContext"
import { jwt } from "#utils/jwt"
import { getOrganizationConfig } from "#utils/organization"

const DEFAULT_DOMAIN = "commercelayer.io"

interface IframeData {
  message:
    | {
        type: "update"
        payload?: Order
      }
    | {
        type: "close"
      }
    | {
        type: "blur"
      }
}

interface Styles {
  cart?: CSSProperties
  container?: CSSProperties
  background?: CSSProperties
  icon?: CSSProperties
  iconContainer?: CSSProperties
}

const defaultIframeStyle = {
  width: "1px",
  minWidth: "100%",
  minHeight: "100%",
  border: "none",
  paddingLeft: "20px",
  paddingRight: "20px",
  // The horizontal padding has to be drawn inside the 100% width, not added to
  // it. Without this the iframe measures 23rem + 40px and overhangs the mini
  // cart panel it sits in, clipping the right edge of the cart - prices and
  // quantity steppers included - against the edge of the viewport.
  boxSizing: "border-box",
} satisfies CSSProperties

const defaultContainerStyle = {
  position: "fixed",
  top: "0",
  right: "-25rem",
  height: "100%",
  width: "23rem",
  transition: "right 0.5s ease-in-out",
  pointerEvents: "none",
  overflow: "auto",
} satisfies CSSProperties

const defaultBackgroundStyle = {
  opacity: "0",
  position: "fixed",
  top: "0",
  left: "0",
  height: "100%",
  width: "100vw",
  transition: "opacity 0.5s ease-in-out",
  pointerEvents: "none",
  backgroundColor: "black",
} satisfies CSSProperties

const defaultIconStyle = {
  width: "1.25rem",
  height: "1.25rem",
} satisfies CSSProperties

const defaultIconContainer = {
  textAlign: "left",
  paddingLeft: "20px",
  paddingTop: "20px",
  background: "#ffffff",
  color: "#686E6E",
} satisfies CSSProperties

// Strips the native button chrome so the close control looks like the bare icon it replaced.
const closeButtonStyle = {
  background: "none",
  border: 0,
  padding: 0,
  color: "inherit",
  cursor: "pointer",
  lineHeight: 0,
} satisfies CSSProperties

const defaultStyle = {
  cart: defaultIframeStyle,
  container: defaultContainerStyle,
  background: defaultBackgroundStyle,
  icon: defaultIconStyle,
  iconContainer: defaultIconContainer,
} satisfies Styles

interface Props extends Omit<JSX.IntrinsicElements["div"], "children" | "style"> {
  /**
   * The style of the cart.
   */
  style?: Styles
  /**
   * The domain of your forked application.
   */
  customDomain?: string
  /**
   * The type of the cart. Defaults to undefined.
   */
  type?: "mini"
  /**
   * If true, the cart will open when a line item is added to the order clicking the add to cart button. Defaults to false.
   * Works only with the `type` prop set to `mini`.
   */
  openAdd?: boolean
  /**
   * If true, the cart will be open. Defaults to false.
   * Works only with the `type` prop set to `mini`.
   */
  open?: boolean
  /**
   * A function that will be called when the cart is open and the background is clicked.
   * Works only with the `type` prop set to `mini`.
   */
  handleOpen?: () => void
}

/**
 * This component allows to embed the cart application in your page as an `<iframe>`.
 *
 * By default, it will be rendered as inline cart and its content will fit the available container width
 * while the height will be automatically adjusted to the content.
 *
 * Or it can work as mini cart - when `type` prop is set to `mini` - and it will be opened in a modal (popup).
 *
 * <span title="Requirement" type="warning">
 * Must be a child of the `<Order>` component.
 * </span>
 *
 * <span title="Mini cart" type="info">
 * When set as `mini` cart, it requires the `<CartLink type='mini' />` component to be on the same page,
 * to show the cart when clicked. <br />
 * View the `<CartLink />` component documentation for more details and examples.
 * </span>
 *
 * <span title="Refreshing the panel" type="info">
 * The iframe loads once and stays loaded behind the closed panel, so opening it is instant.
 * It is reloaded on the next open only after an item has been added through `<AddToCartButton>`.
 * An order changed by any other means - your own calls, or the line item components on the same
 * page - will not be picked up until the panel is reloaded for some other reason.
 * </span>
 *
 * <span title="One mini cart per document" type="warning">
 * The open signal is broadcast on `document`, so it is not addressed to a particular cart.
 * Render at most one `<HostedCart type="mini">` per document: if there are several, a single
 * `<CartLink type="mini" />` click opens all of them.
 * </span>
 *
 */
export function HostedCart({
  type,
  openAdd = false,
  style,
  open = false,
  handleOpen,
  customDomain,
  ...props
}: Props): JSX.Element | null {
  const [isOpen, setOpen] = useState(false)
  const ref = useRef<HTMLIFrameElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const loadedOrderIdRef = useRef<string | null>(null)
  const prevOpenRef = useRef<boolean | undefined>(undefined)
  // Whether the order has moved on since the iframe last loaded, so that the
  // panel only pays for a reload when there is something new to show.
  const staleRef = useRef(false)
  const { accessToken } = useCustomContext({
    context: CommerceLayerContext,
    contextComponentName: "CommerceLayer",
    currentComponentName: "HostedCart",
    key: "accessToken",
  })
  const { order, createOrder, getOrder } = useContext(OrderContext)
  const { persistKey } = useContext(OrderStorageContext)
  const [src, setSrc] = useState<string | undefined>()

  // Hooks below must run on every render, so the no-token return waits until after them.
  const token: string = accessToken ?? ""
  const slug = accessToken == null ? "" : (jwt(accessToken).organization.slug ?? "")

  async function resolveCartUrl(orderId: string): Promise<string> {
    const config = await getOrganizationConfig({
      accessToken: token,
      params: { orderId, accessToken: token, slug },
    })
    return (
      config?.links?.cart ??
      getApplicationLink({
        slug,
        orderId,
        accessToken: token,
        domain: DEFAULT_DOMAIN,
        applicationType: "cart",
        customDomain,
      })
    )
  }

  async function setOrder(openCart?: boolean): Promise<void> {
    const orderId = localStorage.getItem(persistKey) ?? (await createOrder({}))
    if (orderId != null) {
      loadedOrderIdRef.current = orderId
      setSrc(await resolveCartUrl(order?.id ?? orderId))
      if (openCart) {
        setTimeout(() => {
          if (handleOpen != null) handleOpen()
          else setOpen(true)
        }, 300)
      }
    }
  }

  const onMessage = useCallback(
    (data: IframeData): void => {
      switch (data.message.type) {
        case "update":
          if (data.message.payload != null) {
            getOrder(data.message.payload.id)
          }
          break
        case "close":
          if (type === "mini") {
            if (handleOpen != null) handleOpen()
            else setOpen(false)
          }
          break
        case "blur":
          if (type === "mini" && isOpen) {
            ref.current?.focus()
          }
          break
      }
    },
    [type, isOpen, handleOpen, getOrder]
  )

  useEffect(() => {
    if (accessToken == null) return
    const resolvedOrderId = order?.id ?? localStorage.getItem(persistKey)
    let ignore = false
    if (open != null && prevOpenRef.current !== open) {
      prevOpenRef.current = open
      setOpen(open)
    }
    const openCartHandler = (event: Event): void => {
      // `openAdd` governs only the implicit open that follows adding an item.
      // A deliberate <CartLink type="mini"> click must always open the panel —
      // that pairing is the documented way to use a mini cart, and gating the
      // subscription itself on `openAdd` made it impossible.
      const source = (event as CustomEvent<TEventDetail | undefined>).detail?.source
      // An item was just added, so whatever the iframe is showing is now behind
      // the order. Recorded even when the panel stays shut, so that the next
      // deliberate open still refreshes.
      if (source === "add-to-cart") staleRef.current = true
      if (source === "add-to-cart" && !openAdd) return
      if (src == null && resolvedOrderId == null) {
        setOrder(true)
      } else {
        // The iframe has been loaded and rendered all along, behind the closed
        // panel, so opening is instant unless there is a reason to reload. There
        // used to be no condition here, and reloading on every open threw away a
        // cart that was ready: the drawer finished sliding at ~800ms while the
        // cart's own skeleton stayed up until ~2.4s, measured on the deployed
        // docs, and the products appeared with a jump.
        if (staleRef.current && src != null && ref.current != null) {
          ref.current.src = src
          staleRef.current = false
        }
        setTimeout(() => {
          if (handleOpen != null) handleOpen()
          else setOpen(true)
        }, 300)
      }
    }
    if (type === "mini") {
      subscribe("open-cart", openCartHandler)
    }
    if (src == null && resolvedOrderId == null && !ignore && isOpen) {
      setOrder()
    } else if (
      resolvedOrderId != null &&
      (src == null || loadedOrderIdRef.current !== resolvedOrderId)
    ) {
      resolveCartUrl(resolvedOrderId).then((url) => {
        if (!ignore) {
          loadedOrderIdRef.current = resolvedOrderId
          setSrc(url)
        }
      })
    }
    // Nothing reassigns `src` here. The iframe already carries `src={src}` in the
    // JSX, so React keeps the attribute in sync, and assigning the property again
    // re-navigates the iframe even when the URL is identical. This effect re-runs
    // on every render - `setOrder` and `resolveCartUrl` are redeclared each time
    // and sit in the dependency list - and the cart answers each load with an
    // `update` message, which calls `getOrder`, which renders again. That closed
    // the loop: measured at 9 reloads in 12 seconds on the deployed docs, against
    // none while the panel stayed shut.
    return (): void => {
      ignore = true
      if (type === "mini") {
        unsubscribe("open-cart", openCartHandler)
      }
    }
  }, [
    src,
    open,
    order?.id,
    persistKey,
    // biome-ignore lint/correctness/useExhaustiveDependencies: setOrder is stable enough for this effect
    setOrder,
    // biome-ignore lint/correctness/useExhaustiveDependencies: resolveCartUrl is stable enough for this effect
    resolveCartUrl,
    type,
    isOpen,
    openAdd,
    handleOpen,
    accessToken,
  ])

  useEffect(() => {
    if (ref.current == null) return
    iframeResizer(
      {
        checkOrigin: false,
        onMessage,
      },
      ref.current
    )
  }, [onMessage])

  // Lock the page scroll while the panel is open. Tied to `isOpen`, so every way of
  // closing it releases the lock: the close button, the cart app, `open={false}`, unmount.
  useEffect(() => {
    if (type !== "mini" || !isOpen) return
    window.document.body.style.overflow = "hidden"
    return (): void => {
      window.document.body.style.removeProperty("overflow")
    }
  }, [type, isOpen])

  // Move focus into the panel when it opens and give it back to the opener when it closes.
  useEffect(() => {
    if (type !== "mini" || !isOpen) return
    const opener = document.activeElement as HTMLElement | null
    closeRef.current?.focus()
    return (): void => {
      opener?.focus()
    }
  }, [type, isOpen])

  if (accessToken == null) return null

  /**
   * Close the cart.
   */
  function onCloseCart(): void {
    if (handleOpen != null) handleOpen()
    else setOpen(false)
  }
  return src == null ? null : type === "mini" ? (
    <>
      <div
        aria-hidden="true"
        style={{
          ...defaultStyle.background,
          ...style?.background,
          opacity: isOpen ? "0.5" : defaultStyle.background?.opacity,
          pointerEvents: isOpen ? "initial" : defaultStyle.background?.pointerEvents,
        }}
        onClick={onCloseCart}
      />
      <div
        style={{
          ...defaultStyle.container,
          ...style?.container,
          right: isOpen ? "0" : defaultStyle.container?.right,
          pointerEvents: isOpen ? "initial" : defaultStyle.container?.pointerEvents,
        }}
        role="dialog"
        aria-modal="true"
        aria-label="Cart"
        // Off screen while closed: keep it out of the tab order and the accessibility tree.
        inert={!isOpen}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCloseCart()
        }}
        {...props}
      >
        <div style={{ ...defaultStyle.iconContainer, ...style?.iconContainer }}>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close cart"
            style={closeButtonStyle}
            onClick={onCloseCart}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={1.5}
              stroke="currentColor"
              style={{ ...defaultStyle.icon, ...style?.icon, cursor: "pointer" }}
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <iframe
          title="Cart"
          ref={ref}
          style={{ ...defaultStyle.cart, ...style?.cart }}
          src={src}
          width="100%"
          height="100%"
          allow="payment"
        />
      </div>
    </>
  ) : (
    <iframe
      title="Cart"
      ref={ref}
      style={{ ...defaultStyle.cart, ...style?.cart }}
      src={src}
      width="100%"
      height="100%"
      allow="payment"
    />
  )
}
