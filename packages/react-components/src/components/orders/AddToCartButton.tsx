/* eslint-disable @typescript-eslint/no-unsafe-argument */
import { type JSX, type PropsWithoutRef, useContext, useState } from "react"
import CommerceLayerContext from "#context/CommerceLayerContext"
import ExternalFunctionContext from "#context/ExternalFunctionContext"
import OrderContext from "#context/OrderContext"
import SkuChildrenContext from "#context/SkuChildrenContext"
import SkuListsContext from "#context/SkuListsContext"
import type { AddToCartReturn, CustomLineItem, LineItemOption } from "#reducers/OrderReducer"
import type { TAPIError } from "#typings/errors"
import type { ChildrenFunction } from "#typings/index"
import { publish } from "#utils/events"
import { getApplicationLink } from "#utils/getApplicationLink"
import getErrors from "#utils/getErrors"
import useCustomContext from "#utils/hooks/useCustomContext"
import { jwt } from "#utils/jwt"
import { getOrganizationConfig } from "#utils/organization"
import Parent from "../utils/Parent"

interface TAddToCartButton extends Omit<Props, "children"> {
  handleClick: () => AddToCartReturn
}

type BuyNowMode =
  | {
      /**
       * Once item has been added, it redirects to the hosted checkout micro-frontend.
       */
      buyNowMode: true
      /**
       * If you have a self-hosted checkout, you can pass the url to redirect to it.
       */
      checkoutUrl?: string
    }
  | {
      buyNowMode?: false
      checkoutUrl?: never
    }

type THostedCart =
  | {
      /**
       * Once item has been added, it redirects to the hosted cart micro-frontend.
       */
      redirectToHostedCart: true
      /**
       * If you have a self-hosted cart, you can pass the url to redirect to it.
       */
      hostedCartUrl?: string
      /**
       * If you have a self-hosted cart, you can pass the protocol to redirect to it.
       */
      protocol?: "http" | "https"
    }
  | {
      redirectToHostedCart?: false
      hostedCartUrl?: never
      protocol?: never
    }

type TButton = PropsWithoutRef<Omit<JSX.IntrinsicElements["button"], "children">>

type Props = {
  /**
   * Code of a bundle
   */
  bundleCode?: string
  children?: ChildrenFunction<TAddToCartButton>
  /**
   * Disable the cart button
   */
  disabled?: boolean
  /**
   * Label to display
   */
  label?: string | JSX.Element
  /**
   * Line item which allow you customize the cart item
   */
  lineItem?: CustomLineItem
  /**
   * Line item option to add to cart
   */
  lineItemOption?: LineItemOption
  /**
   * Quantity of the item
   */
  quantity?: string
  /**
   * SKU code to add to cart
   */
  skuCode?: string
  /**
   * SKU list to add to cart
   */
  skuListId?: string
} & TButton &
  BuyNowMode &
  THostedCart

/**
 * This component adds `line_items` to the cart (aka draft order), see the [how to create a shopping cart](https://docs.commercelayer.io/core/v/how-tos/placing-orders/shopping-cart/create-a-shopping-cart) documentation,
 * for a general understanding of the process.
 *
 * It can be used to add `skus` or `bundle` by receiving `skuCode` or `bundleCode` from props.
 * When `skuListId` is passed as prop , it will add all the `skus` in the `sku_list` to the cart.
 *
 * It's possible to select the quantity of the item to add to cart by passing the `quantity` prop.
 *
 * When this component is used inside a `<Skus>` or `<SkuList>` component, it will automatically get the `skuCode` and quantity from the context,
 * so you don't need to pass it as prop.
 *
 * It can automatically redirect to the cart page of the application using the `redirectToHostedCart` prop and optionally a `hostedCartUrl`.
 *
 * With a similar logic, you can enable a "Buy Now" experience and automatically redirect the customer to the checkout page using the `buyNowMode` prop and optionally a `checkoutUrl`.
 *
 * <span title="Requirement" type="warning">
 * Must be a child of the `<OrderContainer>` component.
 * </span>
 */
export function AddToCartButton(props: Props): JSX.Element {
  const {
    label = "Add to cart",
    children,
    skuCode,
    bundleCode,
    skuListId,
    lineItem,
    buyNowMode = false,
    checkoutUrl,
    redirectToHostedCart,
    hostedCartUrl,
    quantity,
    lineItemOption,
    protocol = "https",
    ...p
  } = props
  const [isLoading, setIsLoading] = useState(false)
  const { accessToken } = useCustomContext({
    context: CommerceLayerContext,
    contextComponentName: "CommerceLayer",
    currentComponentName: "AddToCartButton",
    key: "accessToken",
  })
  const { addToCart, orderId, getOrder, setOrderErrors } = useCustomContext({
    context: OrderContext,
    contextComponentName: "Order",
    currentComponentName: "AddToCartButton",
    key: "addToCart",
  })
  const { url, callExternalFunction } = useContext(ExternalFunctionContext)
  const { skuLists } = useContext(SkuListsContext)
  const { sku } = useContext(SkuChildrenContext)
  const sCode = sku?.code ?? skuCode
  /** `callExternalFunction` throws a plain `Error`, with the function's `errors` when it sent any. */
  const reportExternalError = (error: unknown): undefined => {
    setOrderErrors?.(
      getErrors({ error: error as TAPIError, resource: "orders" }) ?? [
        {
          code: "INTERNAL_SERVER_ERROR",
          message: error instanceof Error ? error.message : String(error),
          resource: "orders",
        },
      ]
    )
    return undefined
  }
  const handleClick = async (): Promise<
    | {
        success: boolean
        orderId?: string
      }
    // biome-ignore lint/suspicious/noExplicitAny: return type must accommodate arbitrary SDK payloads
    | Record<string, any>
    | undefined
  > => {
    setIsLoading(true)
    try {
      const qty: number = quantity != null ? Number.parseInt(quantity, 10) : 1
      if (skuLists != null && skuListId && url) {
        if (skuListId in skuLists) {
          const lineItems = skuLists?.[skuListId]?.map((sku) => {
            return {
              skuCode: sku.code,
              quantity: qty,
              _update_quantity: 1,
            }
          })
          return await callExternalFunction({
            url,
            data: {
              resourceType: "orders",
              inputs: [
                {
                  id: orderId,
                  lineItems,
                },
              ],
            },
          })
            .then(async (res) => {
              getOrder && orderId && (await getOrder(orderId))
              if (!buyNowMode) {
                publish("open-cart", { source: "add-to-cart" })
              }
              return res
            })
            .catch(reportExternalError)
        }
      }
      if (!url && addToCart != null) {
        const res = await addToCart({
          bundleCode,
          skuCode: sCode,
          quantity: qty,
          lineItemOption,
          lineItem,
          buyNowMode,
          checkoutUrl,
        })
        if (redirectToHostedCart && accessToken != null) {
          const { organization } = jwt(accessToken)
          const slug = organization.slug
          const domain = "commercelayer.io"
          const orderId = res?.orderId
          if (hostedCartUrl && orderId) {
            location.href = `${protocol}://${hostedCartUrl}/${orderId}?accessToken=${accessToken}`
          } else if (orderId && slug) {
            const config = await getOrganizationConfig({
              accessToken,
              params: {
                orderId,
                accessToken,
                slug,
                skuListId,
                skuId: sku?.id,
              },
            })
            location.href =
              config?.links?.cart ??
              getApplicationLink({
                orderId,
                slug,
                accessToken,
                domain,
                applicationType: "cart",
              })
          }
        }
        return res
      } else if (url) {
        return await callExternalFunction({
          url,
          data: {
            bundleCode,
            skuCode: sCode,
            quantity: qty,
            lineItemOption,
            lineItem,
            buyNowMode,
            checkoutUrl,
          },
        })
          .then(async (res) => {
            getOrder && orderId && (await getOrder(orderId))
            if (!buyNowMode) {
              publish("open-cart", { source: "add-to-cart" })
            }
            return res
          })
          .catch(reportExternalError)
      }
      return undefined
    } finally {
      setIsLoading(false)
    }
  }
  const parentProps = {
    handleClick,
    label,
    ...props,
    disabled: isLoading || props.disabled,
  }
  return children ? (
    <Parent {...parentProps}>{children}</Parent>
  ) : (
    <button
      {...p}
      disabled={isLoading || p.disabled}
      aria-busy={isLoading || undefined}
      onClick={() => {
        void handleClick()
      }}
    >
      {label}
    </button>
  )
}

export default AddToCartButton
