/**
 * @vitest-environment jsdom
 */

// #1019: a manual fetch filtered by a list of codes stopped at the API's default page of 10.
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

const codes = Array.from({ length: 30 }, (_, i) => `CODE-${i}`)

/** Answers each request with one record per code it asked for. */
function echo(key: "code_in" | "sku_code_in") {
  return async ({ params }: { params: { filters: Record<string, string> } }) =>
    (params.filters[key] ?? "").split(",").map((code) => ({ id: code, code, sku_code: code }))
}

beforeEach(() => {
  mockGetSkus.mockReset().mockImplementation(echo("code_in"))
  mockGetPrices.mockReset().mockImplementation(echo("sku_code_in"))
})

describe("useSkus fetchSkus with a list of codes", () => {
  it("reads every code, 25 per request, keeping the other params", async () => {
    const { result } = renderHook(() => useSkus("token"), { wrapper })

    act(() => {
      result.current.fetchSkus({ filters: { code_in: codes.join(","), name_cont: "x" } })
    })

    await waitFor(() => expect(result.current.skus).toHaveLength(30))
    expect(mockGetSkus).toHaveBeenCalledTimes(2)
    const [first, second] = mockGetSkus.mock.calls.map(([{ params }]) => params)
    expect(first).toEqual({
      filters: { code_in: codes.slice(0, 25).join(","), name_cont: "x" },
      pageSize: 25,
    })
    expect(second.filters.code_in).toBe(codes.slice(25).join(","))
  })

  it("sends one request when the caller asks for a page", async () => {
    const { result } = renderHook(() => useSkus("token"), { wrapper })

    act(() => {
      result.current.fetchSkus({ filters: { code_in: codes.join(",") }, pageSize: 5 })
    })

    await waitFor(() => expect(mockGetSkus).toHaveBeenCalledTimes(1))
    expect(mockGetSkus.mock.calls[0]?.[0].params.pageSize).toBe(5)
  })
})

describe("usePrices fetchPrices with a list of codes", () => {
  it("reads every code, 25 per request", async () => {
    const { result } = renderHook(() => usePrices("token"), { wrapper })

    act(() => {
      result.current.fetchPrices({ filters: { sku_code_in: codes.join(",") } })
    })

    await waitFor(() => expect(result.current.prices).toHaveLength(30))
    expect(mockGetPrices).toHaveBeenCalledTimes(2)
  })

  it("sends one request when the caller asks for a page", async () => {
    const { result } = renderHook(() => usePrices("token"), { wrapper })

    act(() => {
      result.current.fetchPrices({ filters: { sku_code_in: codes.join(",") }, pageSize: 10 })
    })

    await waitFor(() => expect(mockGetPrices).toHaveBeenCalledTimes(1))
  })
})
