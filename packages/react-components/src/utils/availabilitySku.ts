import type { LineItem, Sku } from "@commercelayer/sdk"

/**
 * The SKU to read availability for: the props, else the line item or the SKU in context.
 * From context the id goes too, so `getSkuAvailability` retrieves the SKU straight away
 * instead of listing it by code first: one request per item instead of two (#1020).
 */
export function availabilitySku(
  props: { skuCode?: string; skuId?: string },
  lineItem?: Pick<LineItem, "sku_code" | "item_type" | "item"> | null,
  sku?: Pick<Sku, "code" | "id"> | null
): { skuCode?: string; skuId?: string } {
  if (props.skuCode != null || props.skuId != null) return props
  if (lineItem?.sku_code != null) {
    return {
      skuCode: lineItem.sku_code,
      // The order includes `line_items.item`; the API has no `item_id` attribute.
      skuId: lineItem.item_type === "skus" ? lineItem.item?.id : undefined,
    }
  }
  return { skuCode: sku?.code ?? undefined, skuId: sku?.id }
}
