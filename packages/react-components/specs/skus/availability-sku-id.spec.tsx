// #1020: inside <Skus> or a line item, <Availability> sent only the code, so
// `getSkuAvailability` listed the SKU by code and then retrieved it: two requests per item.
// The id in context saves the lookup.
import { render } from "@testing-library/react"
import { Availability } from "#components/skus/Availability"
import { AvailabilityContainer } from "#components/skus/AvailabilityContainer"
import CommerceLayerContext from "#context/CommerceLayerContext"
import LineItemChildrenContext from "#context/LineItemChildrenContext"
import SkuChildrenContext from "#context/SkuChildrenContext"

const fetchAvailability = vi.hoisted(() => vi.fn())

vi.mock("@commercelayer/react-hooks-components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@commercelayer/react-hooks-components")>()
  return {
    ...actual,
    useAvailability: () => ({
      availability: null,
      fetchAvailability,
      clearAvailability: () => undefined,
      isLoading: false,
    }),
  }
})

const SKU = { id: "sku-1", code: "CODE-1" }

function inSku(children: React.ReactNode) {
  return (
    <CommerceLayerContext.Provider value={{ accessToken: "token" }}>
      {/* biome-ignore lint/suspicious/noExplicitAny: test cast */}
      <SkuChildrenContext.Provider value={{ sku: SKU as any }}>
        {children}
      </SkuChildrenContext.Provider>
    </CommerceLayerContext.Provider>
  )
}

function inLineItem(lineItem: Record<string, unknown>, children: React.ReactNode) {
  return (
    <CommerceLayerContext.Provider value={{ accessToken: "token" }}>
      {/* biome-ignore lint/suspicious/noExplicitAny: test cast */}
      <LineItemChildrenContext.Provider value={{ lineItem: lineItem as any }}>
        {children}
      </LineItemChildrenContext.Provider>
    </CommerceLayerContext.Provider>
  )
}

beforeEach(() => {
  fetchAvailability.mockReset()
})

describe.each([
  ["Availability", Availability],
  ["AvailabilityContainer", AvailabilityContainer],
])("%s", (_, Component) => {
  it("sends the id of the SKU in context", () => {
    render(inSku(<Component>{null}</Component>))

    expect(fetchAvailability).toHaveBeenCalledWith({ skuCode: "CODE-1", skuId: "sku-1" })
  })

  it("sends the item id of a SKU line item", () => {
    render(
      inLineItem(
        { sku_code: "CODE-2", item_type: "skus", item: { id: "sku-2", type: "skus" } },
        <Component>{null}</Component>
      )
    )

    expect(fetchAvailability).toHaveBeenCalledWith({ skuCode: "CODE-2", skuId: "sku-2" })
  })

  it("sends only the code of a line item that is not a SKU", () => {
    render(
      inLineItem(
        { sku_code: "CODE-3", item_type: "bundles", item: { id: "bundle-1", type: "bundles" } },
        <Component>{null}</Component>
      )
    )

    expect(fetchAvailability).toHaveBeenCalledWith({ skuCode: "CODE-3", skuId: undefined })
  })

  it("lets a skuCode prop win over the SKU in context, without its id", () => {
    render(inSku(<Component skuCode="OTHER">{null}</Component>))

    expect(fetchAvailability).toHaveBeenCalledWith({ skuCode: "OTHER", skuId: undefined })
  })
})
