import { act, render, screen, waitFor } from "@testing-library/react"
import { useContext } from "react"
import { Customer, useCustomerProviderValue } from "#components/customers/Customer"
import CommerceLayerContext from "#context/CommerceLayerContext"
import CustomerContext, { defaultCustomerContext } from "#context/CustomerContext"
import OrderContext, { defaultOrderContext } from "#context/OrderContext"

const core = vi.hoisted(() => ({
  getCustomerInfo: vi.fn(),
  getCustomerAddresses: vi.fn(),
  getCustomerPayments: vi.fn(),
  getCustomerPaymentSources: vi.fn(),
  deleteCustomerPayment: vi.fn(),
  deleteCustomerAddress: vi.fn(),
  createCustomerAddress: vi.fn(),
  getCustomerOrders: vi.fn(),
  getCustomerSubscriptions: vi.fn(),
  saveCustomerUser: vi.fn(),
  setResourceTrigger: vi.fn(),
}))

vi.mock("@commercelayer/core-components", () => ({
  getCustomerInfo: core.getCustomerInfo,
  getCustomerAddresses: core.getCustomerAddresses,
  getCustomerPayments: core.getCustomerPayments,
  getCustomerPaymentSources: core.getCustomerPaymentSources,
  deleteCustomerPayment: core.deleteCustomerPayment,
  deleteCustomerAddress: core.deleteCustomerAddress,
  createCustomerAddress: core.createCustomerAddress,
  getCustomerOrders: core.getCustomerOrders,
  getCustomerSubscriptions: core.getCustomerSubscriptions,
  saveCustomerUser: core.saveCustomerUser,
  setResourceTrigger: core.setResourceTrigger,
}))

const jwtMock = vi.hoisted(() => ({ jwt: vi.fn() }))
vi.mock("#utils/jwt", () => ({ jwt: jwtMock.jwt }))

const isGuestMock = vi.hoisted(() => ({ isGuestToken: vi.fn() }))
vi.mock("#utils/isGuestToken", () => ({ isGuestToken: isGuestMock.isGuestToken }))

// A probe that reads from CustomerContext and renders its state
function ContextProbe(): JSX.Element {
  const ctx = useContext(CustomerContext)
  return (
    <div>
      <div data-testid="customer-email">{ctx.customerEmail ?? "none"}</div>
      <div data-testid="addresses">{JSON.stringify(ctx.addresses ?? null)}</div>
      <div data-testid="is-guest">{String(ctx.isGuest)}</div>
    </div>
  )
}

const VALID_TOKEN = "valid-customer-token"
const CUSTOMER_ID = "cust-123"
const CUSTOMER_INFO = {
  customer: { id: CUSTOMER_ID, email: "user@example.com" },
  customerEmail: "user@example.com",
}
const MOCK_ADDRESSES = [{ id: "addr-1", full_name: "Alice", reference: "ref-1" }]
const MOCK_PAYMENTS: never[] = []

function renderCustomer(
  overrides: {
    accessToken?: string | null
    isGuest?: boolean
    orderOverrides?: Record<string, unknown>
    props?: Partial<React.ComponentProps<typeof Customer>>
  } = {}
) {
  const addResourceToInclude = vi.fn()
  const accessToken =
    overrides.accessToken === null ? undefined : (overrides.accessToken ?? VALID_TOKEN)
  const orderContext = {
    ...defaultOrderContext,
    addResourceToInclude,
    ...overrides.orderOverrides,
  }

  const result = render(
    // biome-ignore lint/suspicious/noExplicitAny: test provider cast
    <CommerceLayerContext.Provider value={{ accessToken, interceptors: undefined } as any}>
      {/* biome-ignore lint/suspicious/noExplicitAny: test provider cast */}
      <OrderContext.Provider value={orderContext as any}>
        <Customer isGuest={overrides.isGuest} {...overrides.props}>
          <ContextProbe />
        </Customer>
      </OrderContext.Provider>
    </CommerceLayerContext.Provider>
  )

  return { ...result, addResourceToInclude }
}

beforeEach(() => {
  vi.clearAllMocks()
  jwtMock.jwt.mockReturnValue({ owner: { id: CUSTOMER_ID } })
  isGuestMock.isGuestToken.mockReturnValue(false)
  core.getCustomerInfo.mockResolvedValue(CUSTOMER_INFO)
  core.getCustomerAddresses.mockResolvedValue(MOCK_ADDRESSES)
  core.getCustomerPayments.mockResolvedValue(MOCK_PAYMENTS)
  core.getCustomerPaymentSources.mockReturnValue([])
})

describe("Customer (standalone)", () => {
  it("renders children inside the CustomerContext provider", async () => {
    renderCustomer()
    expect(screen.getByTestId("customer-email")).toBeDefined()
  })

  it("does not fetch data when no accessToken is provided", async () => {
    renderCustomer({ accessToken: null })
    await act(async () => {})
    expect(core.getCustomerInfo).not.toHaveBeenCalled()
  })

  it("does not fetch data when isGuest is true", async () => {
    isGuestMock.isGuestToken.mockReturnValue(false)
    renderCustomer({ isGuest: true })
    await act(async () => {})
    expect(core.getCustomerInfo).not.toHaveBeenCalled()
  })

  it("does not fetch data when access token is a guest token", async () => {
    isGuestMock.isGuestToken.mockReturnValue(true)
    renderCustomer()
    await act(async () => {})
    expect(core.getCustomerInfo).not.toHaveBeenCalled()
  })

  it("fetches customer info and addresses on mount", async () => {
    renderCustomer()
    await waitFor(() => {
      expect(screen.getByTestId("customer-email").textContent).toBe("user@example.com")
    })
    expect(core.getCustomerInfo).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: VALID_TOKEN, customerId: CUSTOMER_ID })
    )
    expect(core.getCustomerAddresses).toHaveBeenCalled()
  })

  it("exposes addresses in context after fetch", async () => {
    renderCustomer()
    await waitFor(() => {
      const raw = screen.getByTestId("addresses").textContent ?? ""
      const parsed = JSON.parse(raw)
      expect(parsed).toHaveLength(1)
      expect(parsed[0].id).toBe("addr-1")
    })
  })

  it("sets isGuest in context", async () => {
    isGuestMock.isGuestToken.mockReturnValue(false)
    renderCustomer({ isGuest: false })
    expect(screen.getByTestId("is-guest").textContent).toBe("false")
  })

  it("adds resource includes when order context is present and not loaded", async () => {
    const include: string[] = []
    const includeLoaded: Record<string, boolean> = {}
    const addResourceToInclude = vi.fn()
    render(
      // biome-ignore lint/suspicious/noExplicitAny: test provider cast
      <CommerceLayerContext.Provider value={{ accessToken: VALID_TOKEN } as any}>
        <OrderContext.Provider
          value={
            {
              ...defaultOrderContext,
              include,
              includeLoaded,
              addResourceToInclude,
            } as any
          }
        >
          <Customer>
            <div />
          </Customer>
        </OrderContext.Provider>
      </CommerceLayerContext.Provider>
    )

    await waitFor(() => {
      expect(addResourceToInclude).toHaveBeenCalledWith(
        expect.objectContaining({
          newResource: expect.arrayContaining([
            "available_customer_payment_sources.payment_source",
          ]),
        })
      )
    })
  })

  it("marks includes as loaded when already present", async () => {
    const include = [
      "available_customer_payment_sources.payment_source",
      "available_customer_payment_sources.payment_method",
    ]
    const includeLoaded: Record<string, boolean> = {}
    const addResourceToInclude = vi.fn()
    render(
      // biome-ignore lint/suspicious/noExplicitAny: test provider cast
      <CommerceLayerContext.Provider value={{ accessToken: VALID_TOKEN } as any}>
        <OrderContext.Provider
          value={
            {
              ...defaultOrderContext,
              include,
              includeLoaded,
              addResourceToInclude,
            } as any
          }
        >
          <Customer>
            <div />
          </Customer>
        </OrderContext.Provider>
      </CommerceLayerContext.Provider>
    )

    await waitFor(() => {
      expect(addResourceToInclude).toHaveBeenCalledWith(
        expect.objectContaining({
          newResourceLoaded: expect.objectContaining({
            "available_customer_payment_sources.payment_source": true,
          }),
        })
      )
    })
  })

  it("uses payment sources from order when available", async () => {
    const paymentSources = [{ id: "ps-1" }]
    core.getCustomerPaymentSources.mockReturnValue(paymentSources)
    renderCustomer({
      orderOverrides: {
        order: { id: "ord-1", available_customer_payment_sources: paymentSources },
      },
    })
    await waitFor(() => expect(core.getCustomerPaymentSources).toHaveBeenCalled())
  })

  it("does not fetch payments when order context is available with includes", async () => {
    renderCustomer({
      orderOverrides: {
        order: { id: "ord-1" },
        include: ["some_include"],
        includeLoaded: { some_include: true },
      },
    })
    await act(async () => {})
    expect(core.getCustomerPayments).not.toHaveBeenCalled()
  })
})

// #964: the loader re-runs on every include and order change, several times before the first
// response lands, and each run sent the same requests again.
describe("Customer (standalone) loads the customer once at mount", () => {
  function tree(order: Record<string, unknown>) {
    return (
      // biome-ignore lint/suspicious/noExplicitAny: test provider cast
      <CommerceLayerContext.Provider value={{ accessToken: VALID_TOKEN } as any}>
        <OrderContext.Provider
          // biome-ignore lint/suspicious/noExplicitAny: test provider cast
          value={{ ...defaultOrderContext, addResourceToInclude: vi.fn(), ...order } as any}
        >
          <Customer>
            <ContextProbe />
          </Customer>
        </OrderContext.Provider>
      </CommerceLayerContext.Provider>
    )
  }

  it("sends one customer and one addresses request while the order settles", async () => {
    let release!: () => void
    const held = new Promise<void>((r) => {
      release = r
    })
    core.getCustomerInfo.mockImplementation(async () => {
      await held
      return CUSTOMER_INFO
    })
    core.getCustomerAddresses.mockImplementation(async () => {
      await held
      return MOCK_ADDRESSES
    })

    const { rerender } = render(tree({ include: ["line_items"] }))
    rerender(tree({ include: ["line_items", "available_customer_payment_sources"] }))
    rerender(
      tree({
        include: ["line_items", "available_customer_payment_sources"],
        order: { id: "order-1" },
      })
    )
    await act(async () => {
      release()
    })

    await waitFor(() => {
      expect(screen.getByTestId("customer-email").textContent).toBe("user@example.com")
    })
    expect(core.getCustomerInfo).toHaveBeenCalledTimes(1)
    expect(core.getCustomerAddresses).toHaveBeenCalledTimes(1)
  })
})

describe("Customer (standalone) order refresh", () => {
  it("refreshes the order from OrderContext when the customer is saved", async () => {
    core.saveCustomerUser.mockResolvedValue(undefined)
    const getOrder = vi.fn().mockResolvedValue(undefined)
    let saveCustomerUser: ((email: string) => Promise<void>) | undefined

    function SaveProbe(): JSX.Element {
      const ctx = useContext(CustomerContext)
      saveCustomerUser = ctx.saveCustomerUser
      return <div />
    }

    render(
      // biome-ignore lint/suspicious/noExplicitAny: test provider cast
      <CommerceLayerContext.Provider value={{ accessToken: VALID_TOKEN } as any}>
        <OrderContext.Provider
          value={
            {
              ...defaultOrderContext,
              addResourceToInclude: vi.fn(),
              order: { id: "ord-9" },
              getOrder,
              // biome-ignore lint/suspicious/noExplicitAny: test provider cast
            } as any
          }
        >
          <Customer>
            <SaveProbe />
          </Customer>
        </OrderContext.Provider>
      </CommerceLayerContext.Provider>
    )

    await waitFor(() => expect(saveCustomerUser).toBeDefined())

    await act(async () => {
      await saveCustomerUser?.("new@example.com")
    })

    expect(core.saveCustomerUser).toHaveBeenCalledWith(
      expect.objectContaining({ customerEmail: "new@example.com", orderId: "ord-9" })
    )
    expect(getOrder).toHaveBeenCalledWith("ord-9")
  })
})

describe("useCustomerProviderValue", () => {
  function HookConsumer(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
    const value = useCustomerProviderValue(params)
    return (
      <CustomerContext.Provider value={value}>
        <ContextProbe />
      </CustomerContext.Provider>
    )
  }

  const addResourceToInclude = vi.fn()

  it("saveCustomerUser updates email in context", async () => {
    core.saveCustomerUser.mockResolvedValue(undefined)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(
      <Capture
        accessToken={VALID_TOKEN}
        addResourceToInclude={addResourceToInclude}
        order={{ id: "ord-1" } as any}
      />
    )

    await waitFor(() => expect(contextRef).toBeDefined())

    await act(async () => {
      await contextRef?.saveCustomerUser?.("new@example.com")
    })

    await waitFor(() => {
      expect(screen.getByTestId("customer-email").textContent).toBe("new@example.com")
    })
  })

  // `saveCustomerUser` writes `customer_email` on the order itself, so the order
  // held by `OrderContext` has to be refetched — same class of bug as #867.
  it("saveCustomerUser refreshes the order", async () => {
    core.saveCustomerUser.mockResolvedValue(undefined)
    const getOrder = vi.fn().mockResolvedValue(undefined)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(
      <Capture
        accessToken={VALID_TOKEN}
        addResourceToInclude={addResourceToInclude}
        getOrder={getOrder}
        order={{ id: "ord-1" } as any}
      />
    )

    await waitFor(() => expect(contextRef).toBeDefined())

    await act(async () => {
      await contextRef?.saveCustomerUser?.("new@example.com")
    })

    expect(getOrder).toHaveBeenCalledWith("ord-1")
  })

  it("saves the email before refreshing the order", async () => {
    const calls: string[] = []
    core.saveCustomerUser.mockImplementationOnce(async () => {
      calls.push("save")
    })
    const getOrder = vi.fn().mockImplementation(async () => {
      calls.push("getOrder")
      return undefined
    })
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(
      <Capture
        accessToken={VALID_TOKEN}
        addResourceToInclude={addResourceToInclude}
        getOrder={getOrder}
        order={{ id: "ord-1" } as any}
      />
    )

    await waitFor(() => expect(contextRef).toBeDefined())

    await act(async () => {
      await contextRef?.saveCustomerUser?.("new@example.com")
    })

    expect(calls).toEqual(["save", "getOrder"])
  })

  it("does not refresh the order when there is no order to save onto", async () => {
    const getOrder = vi.fn().mockResolvedValue(undefined)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(
      <Capture
        accessToken={VALID_TOKEN}
        addResourceToInclude={addResourceToInclude}
        getOrder={getOrder}
      />
    )

    await waitFor(() => expect(contextRef).toBeDefined())

    await act(async () => {
      await contextRef?.saveCustomerUser?.("new@example.com")
    })

    expect(core.saveCustomerUser).not.toHaveBeenCalled()
    expect(getOrder).not.toHaveBeenCalled()
  })

  it("saveCustomerUser is a no-op when accessToken is missing", async () => {
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={undefined} addResourceToInclude={addResourceToInclude} />)

    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.saveCustomerUser?.("new@example.com")
    })

    expect(core.saveCustomerUser).not.toHaveBeenCalled()
  })

  it("deleteCustomerAddress removes from state", async () => {
    core.deleteCustomerAddress.mockResolvedValue(undefined)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)

    await waitFor(() => {
      const raw = screen.getByTestId("addresses").textContent ?? ""
      const parsed = JSON.parse(raw)
      expect(parsed).toHaveLength(1)
    })

    await act(async () => {
      await contextRef?.deleteCustomerAddress?.({ customerAddressId: "ref-1" })
    })

    await waitFor(() => {
      const raw = screen.getByTestId("addresses").textContent ?? ""
      const parsed = JSON.parse(raw)
      expect(parsed).toHaveLength(0)
    })
  })

  it("deleteCustomerAddress is a no-op when accessToken is missing", async () => {
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={undefined} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.deleteCustomerAddress?.({ customerAddressId: "ref-1" })
    })
    expect(core.deleteCustomerAddress).not.toHaveBeenCalled()
  })

  it("createCustomerAddress adds a new address to state", async () => {
    const newAddress = { id: "addr-2", full_name: "Bob", reference: "ref-2" }
    core.createCustomerAddress.mockResolvedValue(newAddress)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)

    await waitFor(() => {
      const raw = screen.getByTestId("addresses").textContent ?? ""
      const parsed = JSON.parse(raw)
      expect(parsed).toHaveLength(1)
    })

    await act(async () => {
      await contextRef?.createCustomerAddress?.({ full_name: "Bob" })
    })

    await waitFor(() => {
      const raw = screen.getByTestId("addresses").textContent ?? ""
      const parsed = JSON.parse(raw)
      expect(parsed).toHaveLength(2)
    })
  })

  it("createCustomerAddress updates existing address in state", async () => {
    const updatedAddress = { id: "addr-1", full_name: "Alice Updated", reference: "ref-1" }
    core.createCustomerAddress.mockResolvedValue(updatedAddress)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)

    await waitFor(() => {
      const raw = screen.getByTestId("addresses").textContent ?? ""
      const parsed = JSON.parse(raw)
      expect(parsed).toHaveLength(1)
    })

    await act(async () => {
      await contextRef?.createCustomerAddress?.({ id: "addr-1", full_name: "Alice Updated" })
    })

    await waitFor(() => {
      const raw = screen.getByTestId("addresses").textContent ?? ""
      const parsed = JSON.parse(raw)
      expect(parsed[0].full_name).toBe("Alice Updated")
    })
  })

  it("createCustomerAddress is a no-op when accessToken is missing", async () => {
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={undefined} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.createCustomerAddress?.({ full_name: "Bob" })
    })
    expect(core.createCustomerAddress).not.toHaveBeenCalled()
  })

  it("deleteCustomerPayment refetches payments", async () => {
    const updatedPayments = [{ id: "pay-2" }]
    core.deleteCustomerPayment.mockResolvedValue(undefined)
    core.getCustomerPayments.mockResolvedValue(updatedPayments)

    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.deleteCustomerPayment?.({ customerPaymentSourceId: "ps-1" })
    })
    expect(core.deleteCustomerPayment).toHaveBeenCalled()
    expect(core.getCustomerPayments).toHaveBeenCalled()
  })

  it("deleteCustomerPayment is a no-op when accessToken is missing", async () => {
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={undefined} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.deleteCustomerPayment?.({ customerPaymentSourceId: "ps-1" })
    })
    expect(core.deleteCustomerPayment).not.toHaveBeenCalled()
  })

  it("setCustomerErrors updates errors in context", async () => {
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined
    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div data-testid="errors">{JSON.stringify(value.errors)}</div>
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={undefined} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      contextRef?.setCustomerErrors?.([
        { code: "VALIDATION_ERROR", message: "error", resource: "orders", field: "email" },
      ])
    })
    expect(screen.getByTestId("errors").textContent).toContain("VALIDATION_ERROR")
  })

  it("setCustomerEmail updates customerEmail in context", async () => {
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined
    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div data-testid="email">{value.customerEmail ?? "none"}</div>
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={undefined} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      contextRef?.setCustomerEmail?.("updated@example.com")
    })
    expect(screen.getByTestId("email").textContent).toBe("updated@example.com")
  })

  it("getCustomerOrders fetches and updates orders in state", async () => {
    const mockOrders = [{ id: "ord-1" }]
    core.getCustomerOrders.mockResolvedValue(mockOrders)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div data-testid="orders">{JSON.stringify(value.orders)}</div>
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.getCustomerOrders?.({ pageNumber: 1, pageSize: 10 })
    })
    expect(screen.getByTestId("orders").textContent).toContain("ord-1")
  })

  it("getCustomerOrders is a no-op when accessToken or customerId is missing", async () => {
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined
    jwtMock.jwt.mockReturnValue({ owner: null })

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.getCustomerOrders?.({ pageNumber: 1, pageSize: 10 })
    })
    expect(core.getCustomerOrders).not.toHaveBeenCalled()
  })

  it("getCustomerSubscriptions fetches and updates subscriptions", async () => {
    const mockSubs = [{ id: "sub-1" }]
    core.getCustomerSubscriptions.mockResolvedValue(mockSubs)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div data-testid="subs">{JSON.stringify(value.subscriptions)}</div>
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.getCustomerSubscriptions?.({ pageNumber: 1, pageSize: 10 })
    })
    expect(screen.getByTestId("subs").textContent).toContain("sub-1")
  })

  it("getCustomerSubscriptions is a no-op without accessToken", async () => {
    jwtMock.jwt.mockReturnValue({ owner: null })
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={undefined} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.getCustomerSubscriptions?.({ pageNumber: 1, pageSize: 10 })
    })
    expect(core.getCustomerSubscriptions).not.toHaveBeenCalled()
  })

  it("getCustomerAddresses refetches addresses", async () => {
    const refreshedAddresses = [{ id: "addr-999", full_name: "Refreshed", reference: "ref-999" }]
    core.getCustomerAddresses
      .mockResolvedValueOnce(MOCK_ADDRESSES)
      .mockResolvedValue(refreshedAddresses)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)

    await waitFor(() => {
      const raw = screen.getByTestId("addresses").textContent ?? ""
      const parsed = JSON.parse(raw)
      expect(parsed).toHaveLength(1)
    })

    await act(async () => {
      await contextRef?.getCustomerAddresses?.()
    })

    await waitFor(() => {
      const raw = screen.getByTestId("addresses").textContent ?? ""
      const parsed = JSON.parse(raw)
      expect(parsed[0].id).toBe("addr-999")
    })
  })

  it("getCustomerAddresses is a no-op without accessToken", async () => {
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={undefined} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.getCustomerAddresses?.()
    })
    expect(core.getCustomerAddresses).not.toHaveBeenCalled()
  })

  it("reloadCustomerAddresses is an alias for getCustomerAddresses", async () => {
    const refreshed = [{ id: "addr-reload", full_name: "Reloaded", reference: "r" }]
    core.getCustomerAddresses.mockResolvedValueOnce(MOCK_ADDRESSES).mockResolvedValue(refreshed)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <ContextProbe />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId("addresses").textContent ?? "null")).toHaveLength(1)
    )
    await act(async () => {
      await contextRef?.reloadCustomerAddresses?.()
    })
    await waitFor(() => {
      expect(JSON.parse(screen.getByTestId("addresses").textContent ?? "null")[0].id).toBe(
        "addr-reload"
      )
    })
  })

  it("reloadCustomerAddresses is a no-op without accessToken", async () => {
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={undefined} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.reloadCustomerAddresses?.()
    })
    expect(core.getCustomerAddresses).not.toHaveBeenCalled()
  })

  it("setResourceTrigger returns false when accessToken is missing", async () => {
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={undefined} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())

    let result: boolean | undefined
    await act(async () => {
      result = await contextRef?.setResourceTrigger?.({
        resource: "orders",
        attribute: "_reactivate",
        reloadList: false,
      })
    })
    expect(result).toBe(false)
  })

  it("setResourceTrigger triggers resource and reloads orders when requested", async () => {
    core.setResourceTrigger.mockResolvedValue(true)
    core.getCustomerOrders.mockResolvedValue([{ id: "ord-r" }])
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div data-testid="orders">{JSON.stringify(value.orders)}</div>
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.setResourceTrigger?.({
        resource: "orders",
        attribute: "_reactivate",
        reloadList: true,
      })
    })
    expect(core.setResourceTrigger).toHaveBeenCalled()
    expect(core.getCustomerOrders).toHaveBeenCalled()
  })

  it("setResourceTrigger triggers resource and reloads subscriptions when requested", async () => {
    core.setResourceTrigger.mockResolvedValue(true)
    core.getCustomerSubscriptions.mockResolvedValue([{ id: "sub-r" }])
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div data-testid="subs">{JSON.stringify(value.subscriptions)}</div>
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.setResourceTrigger?.({
        resource: "subscriptions",
        attribute: "_cancel",
        reloadList: true,
      })
    })
    expect(core.setResourceTrigger).toHaveBeenCalled()
    expect(core.getCustomerSubscriptions).toHaveBeenCalled()
  })

  it("setResourceTrigger does not reload when trigger returns false", async () => {
    core.setResourceTrigger.mockResolvedValue(false)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div />
        </CustomerContext.Provider>
      )
    }

    render(<Capture accessToken={VALID_TOKEN} addResourceToInclude={addResourceToInclude} />)
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      await contextRef?.setResourceTrigger?.({
        resource: "orders",
        attribute: "_cancel",
        reloadList: true,
      })
    })
    expect(core.getCustomerOrders).not.toHaveBeenCalled()
  })

  it("getCustomerPaymentSources calls the core function and updates state", async () => {
    const paymentSources = [{ id: "ps-1" }]
    core.getCustomerPaymentSources.mockReturnValue(paymentSources)
    let contextRef: ReturnType<typeof useCustomerProviderValue> | undefined

    function Capture(params: Parameters<typeof useCustomerProviderValue>[0]): JSX.Element {
      const value = useCustomerProviderValue(params)
      contextRef = value
      return (
        <CustomerContext.Provider value={value}>
          <div />
        </CustomerContext.Provider>
      )
    }

    render(
      <Capture
        accessToken={VALID_TOKEN}
        addResourceToInclude={addResourceToInclude}
        order={{ id: "ord-1", available_customer_payment_sources: paymentSources } as any}
      />
    )
    await waitFor(() => expect(contextRef).toBeDefined())
    await act(async () => {
      contextRef?.getCustomerPaymentSources?.()
    })
    expect(core.getCustomerPaymentSources).toHaveBeenCalled()
  })
})

// #880: the email written on the way out of `saveCustomerUser` landed after both awaits —
// the PATCH and, since #869, the order refetch — so it undid anything that happened while
// the request was in flight. A shopper correcting a typo mid-request had the old address
// put back, which re-enabled <SaveAddressesButton> under a visible validation error.
describe("Customer (standalone) email published while a save is in flight", () => {
  /** A save that only resolves when the test says so, plus the context it is called from. */
  function renderWithPendingSave() {
    let releaseSave: () => void = () => {}
    core.saveCustomerUser.mockImplementation(
      async () =>
        await new Promise<void>((resolve) => {
          releaseSave = resolve
        })
    )
    const getOrder = vi.fn().mockResolvedValue(undefined)
    const ctx: {
      saveCustomerUser?: (email: string) => Promise<void>
      setCustomerEmail?: (email: string) => void
    } = {}

    function Probe(): JSX.Element {
      const value = useContext(CustomerContext)
      ctx.saveCustomerUser = value.saveCustomerUser
      ctx.setCustomerEmail = value.setCustomerEmail
      return <div data-testid="customer-email">{value.customerEmail ?? "none"}</div>
    }

    render(
      // biome-ignore lint/suspicious/noExplicitAny: test provider cast
      <CommerceLayerContext.Provider value={{ accessToken: VALID_TOKEN } as any}>
        <OrderContext.Provider
          value={
            {
              ...defaultOrderContext,
              addResourceToInclude: vi.fn(),
              order: { id: "ord-880" },
              getOrder,
              // biome-ignore lint/suspicious/noExplicitAny: test provider cast
            } as any
          }
        >
          <Customer>
            <Probe />
          </Customer>
        </OrderContext.Provider>
      </CommerceLayerContext.Provider>
    )

    return { ctx, getOrder, release: () => releaseSave() }
  }

  const email = () => screen.getByTestId("customer-email").textContent

  it("does not put the saved email back over a newer one", async () => {
    const { ctx, getOrder, release } = renderWithPendingSave()
    await waitFor(() => expect(ctx.saveCustomerUser).toBeDefined())

    // The shopper blurs a valid address: the PATCH goes out and does not resolve yet.
    let saving: Promise<void> | undefined
    await act(async () => {
      saving = ctx.saveCustomerUser?.("valid@example.com")
    })

    // Then corrects it to something the form rejects, which only goes through
    // `setCustomerEmail` — there is no save for an address that does not validate.
    await act(async () => {
      ctx.setCustomerEmail?.("john@gmail")
    })
    expect(email()).toBe("john@gmail")

    // The first save lands now, and must not speak for an address already replaced.
    await act(async () => {
      release()
      await saving
    })

    expect(email()).toBe("john@gmail")
    expect(getOrder).toHaveBeenCalledWith("ord-880")
  })

  it("publishes the email as soon as it is asked to save it", async () => {
    const { ctx, release } = renderWithPendingSave()
    await waitFor(() => expect(ctx.saveCustomerUser).toBeDefined())

    let saving: Promise<void> | undefined
    await act(async () => {
      saving = ctx.saveCustomerUser?.("valid@example.com")
    })

    // Still in flight: everything reading the email off the context sees it already.
    expect(email()).toBe("valid@example.com")

    await act(async () => {
      release()
      await saving
    })
    expect(email()).toBe("valid@example.com")
  })
})
