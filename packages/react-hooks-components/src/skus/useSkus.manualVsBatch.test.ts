/**
 * @vitest-environment jsdom
 */

// #962: an instance that only fetched by hand (the deprecated containers) followed the shared
// batch as soon as another instance registered a code, and lost its own results.
import { act, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { SWRConfig } from "swr"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { usePrices } from "../prices/usePrices"
import { useSkus } from "./useSkus"

const mockGetSkus = vi.fn()
const mockGetPrices = vi.fn()

vi.mock("@commercelayer/core-components", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@commercelayer/core-components")>()
  return {
    ...actual,
    getSkus: (...args: unknown[]) => mockGetSkus(...args),
    getPrices: (...args: unknown[]) => mockGetPrices(...args),
  }
})

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(SWRConfig, { value: { provider: () => new Map() } }, children)

function echo(key: "code_in" | "sku_code_in") {
  return async ({ params }: { params: { filters: Record<string, string> } }) =>
    (params.filters[key] ?? "").split(",").map((code) => ({ id: code, code, sku_code: code }))
}

beforeEach(() => {
  mockGetSkus.mockReset().mockImplementation(echo("code_in"))
  mockGetPrices.mockReset().mockImplementation(echo("sku_code_in"))
})

describe("a manual fetch next to the shared batch", () => {
  it("keeps the SKUs it fetched when another instance registers a code", async () => {
    const { result } = renderHook(
      () => ({ manual: useSkus("token-skus"), standalone: useSkus("token-skus") }),
      { wrapper }
    )

    act(() => result.current.manual.fetchSkus({ filters: { code_in: "A,B" } }))
    await waitFor(() => expect(result.current.manual.skus).toHaveLength(2))
    act(() => result.current.standalone.registerSku("Z"))

    await waitFor(() => expect(result.current.standalone.skus.map((s) => s.code)).toEqual(["Z"]))
    expect(result.current.manual.skus.map((s) => s.code)).toEqual(["A", "B"])
  })

  it("keeps the prices it fetched when another instance registers a code", async () => {
    const { result } = renderHook(
      () => ({ manual: usePrices("token-prices"), standalone: usePrices("token-prices") }),
      { wrapper }
    )

    act(() => result.current.manual.fetchPrices({ filters: { sku_code_in: "A,B" } }))
    await waitFor(() => expect(result.current.manual.prices).toHaveLength(2))
    act(() => result.current.standalone.registerSku("Z"))

    await waitFor(() =>
      expect(result.current.standalone.prices.map((p) => p.sku_code)).toEqual(["Z"])
    )
    expect(result.current.manual.prices.map((p) => p.sku_code)).toEqual(["A", "B"])
  })
})
