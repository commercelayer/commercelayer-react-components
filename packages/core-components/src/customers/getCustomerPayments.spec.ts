import { beforeEach, describe, expect, test, vi } from "vitest"
import { getCustomerPayments } from "./getCustomerPayments.js"

const { mockList } = vi.hoisted(() => ({ mockList: vi.fn() }))

vi.mock("@commercelayer/sdk", () => ({
  CommerceLayer: vi.fn().mockReturnValue({
    addRequestInterceptor: vi.fn(),
    addResponseInterceptor: vi.fn(),
    addRawResponseReader: vi.fn(),
    customer_payment_sources: { list: mockList },
  }),
}))

vi.mock("@commercelayer/js-auth", () => ({
  jwtDecode: vi.fn().mockReturnValue({ payload: { organization: { slug: "my-org" } } }),
}))

function page(ids: string[], pageCount: number) {
  return Object.assign(
    ids.map((id) => ({ id })),
    { meta: { pageCount } }
  )
}

// #1018: a customer with more than one page of saved cards saw only the first page.
describe("getCustomerPayments", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("fetches every page, keeping the API order", async () => {
    mockList
      .mockResolvedValueOnce(page(["cps_1", "cps_2"], 2))
      .mockResolvedValueOnce(page(["cps_3"], 2))

    const result = await getCustomerPayments({ accessToken: "fake-token" })

    expect(mockList).toHaveBeenCalledTimes(2)
    expect(mockList).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ pageNumber: 2, sort: { updated_at: "desc" } })
    )
    expect(result.map((p) => p.id)).toEqual(["cps_1", "cps_2", "cps_3"])
  })

  test("uses pageSize 25 by default and honours a custom pageSize", async () => {
    mockList.mockResolvedValue(page(["cps_1"], 1))

    await getCustomerPayments({ accessToken: "fake-token" })
    await getCustomerPayments({ accessToken: "fake-token", pageSize: 5 })

    expect(mockList).toHaveBeenNthCalledWith(1, expect.objectContaining({ pageSize: 25 }))
    expect(mockList).toHaveBeenNthCalledWith(2, expect.objectContaining({ pageSize: 5 }))
  })
})
