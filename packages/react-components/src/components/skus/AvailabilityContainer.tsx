import { useAvailability } from "@commercelayer/react-hooks-components"
import { type JSX, type ReactNode, useContext, useEffect, useMemo } from "react"
import AvailabilityContext from "#context/AvailabilityContext"
import CommerceLayerContext from "#context/CommerceLayerContext"
import LineItemChildrenContext from "#context/LineItemChildrenContext"
import SkuChildrenContext from "#context/SkuChildrenContext"
import { availabilitySku } from "#utils/availabilitySku"
import useCustomContext from "#utils/hooks/useCustomContext"
import { useDeprecatedContainer } from "#utils/useDeprecatedContainer"

interface Props {
  /**
   * The children component
   */
  children: ReactNode
  /**
   * The sku code
   */
  skuCode?: string
  /**
   * The sku id. If you use this prop, the skuCode will be ignored and the sku will be fetched by id improving the performance
   */
  skuId?: string
  /**
   * Callback called when the quantity is updated
   */
  getQuantity?: (quantity: number) => void
}

/**
 * Main container for the Availability components.
 * It stores - in its context - the sku quantity returned from the `inventory_model` and the `delivery_lead_time` for the first shipping method found in the inventory model.
 *
 * It can be used to fetch the quantities for a specific `sku_code` passed as prop.
 * <span title='Requirements' type='warning'>
 * Must be a child of the `<CommerceLayer>` component. <br/>
 * Can be a child of the `<SkusContainer>` component and receive the `sku_code` from its context.
 * </span>
 * <span title='Children' type='info'>
 * `<AvailabilityTemplate>`
 * </span>
 *
 * @deprecated Use `<Availability>` instead. It provides the same functionality
 * without requiring a "container" wrapper. `AvailabilityContainer` remains
 * functional for backwards compatibility.
 */
export function AvailabilityContainer({
  children,
  skuCode,
  skuId,
  getQuantity,
}: Props): JSX.Element {
  useDeprecatedContainer("AvailabilityContainer", "`<Availability>`")
  const { lineItem } = useContext(LineItemChildrenContext)
  const { sku } = useContext(SkuChildrenContext)
  const { accessToken, interceptors } = useCustomContext({
    context: CommerceLayerContext,
    contextComponentName: "CommerceLayer",
    currentComponentName: "AvailabilityContainer",
    key: "accessToken",
  })
  const { availability, fetchAvailability, clearAvailability } = useAvailability(
    accessToken ?? "",
    interceptors
  )
  const { skuCode: sCode, skuId: sId } = availabilitySku({ skuCode, skuId }, lineItem, sku)

  useEffect(() => {
    if (accessToken != null && accessToken !== "" && (sCode != null || sId != null)) {
      fetchAvailability({ skuCode: sCode, skuId: sId })
    }
    return () => {
      clearAvailability()
    }
  }, [accessToken, sCode, sId, clearAvailability, fetchAvailability])

  useEffect(() => {
    if (getQuantity != null && availability?.quantity != null) {
      getQuantity(availability.quantity)
    }
  }, [availability?.quantity, getQuantity])

  const contextValue = useMemo(() => ({ ...availability, parent: true }), [availability])

  return (
    <AvailabilityContext.Provider value={contextValue}>{children}</AvailabilityContext.Provider>
  )
}

export default AvailabilityContainer
