// #969: init and load ran in the render body, so every context update reloaded the Klarna
// widget, and a source with no `payment_methods` threw during render.
import { render } from "@testing-library/react"
import KlarnaPayment from "#components/payment_source/KlarnaPayment"
import OrderContext, { defaultOrderContext } from "#context/OrderContext"
import PaymentMethodContext, { defaultPaymentMethodContext } from "#context/PaymentMethodContext"

vi.mock("#utils/hooks/useExternalScript", () => ({ default: () => true }))

const klarna = { Payments: { init: vi.fn(), load: vi.fn(), authorize: vi.fn() } }

function Klarna({
  order,
  paymentSource,
}: {
  order: Record<string, unknown>
  paymentSource: Record<string, unknown>
}) {
  return (
    // biome-ignore lint/suspicious/noExplicitAny: test cast
    <OrderContext.Provider value={{ ...defaultOrderContext, order: order as any }}>
      <PaymentMethodContext.Provider
        value={{
          ...defaultPaymentMethodContext,
          // biome-ignore lint/suspicious/noExplicitAny: test cast
          paymentSource: paymentSource as any,
          currentPaymentMethodType: "klarna_payments",
          setPaymentRef: vi.fn(),
          setPaymentSource: vi.fn(),
        }}
      >
        <KlarnaPayment clientToken="client-token" />
      </PaymentMethodContext.Provider>
    </OrderContext.Provider>
  )
}

const SOURCE = { id: "kp-1", payment_methods: [{ identifier: "pay_later" }] }

beforeEach(() => {
  vi.clearAllMocks()
  // biome-ignore lint/suspicious/noExplicitAny: test cast
  ;(window as any).Klarna = klarna
})

describe("KlarnaPayment", () => {
  it("loads the widget once, and not again when the order updates", () => {
    const { rerender } = render(<Klarna order={{ id: "o-1" }} paymentSource={SOURCE} />)
    rerender(<Klarna order={{ id: "o-1", updated_at: "later" }} paymentSource={SOURCE} />)

    expect(klarna.Payments.init).toHaveBeenCalledTimes(1)
    expect(klarna.Payments.init).toHaveBeenCalledWith({ client_token: "client-token" })
    expect(klarna.Payments.load).toHaveBeenCalledTimes(1)
    expect(klarna.Payments.load).toHaveBeenCalledWith({
      container: "#klarna-payments-container",
      payment_method_category: "pay_later",
    })
  })

  it("renders a source with no payment_methods", () => {
    expect(() =>
      render(<Klarna order={{ id: "o-1" }} paymentSource={{ id: "kp-1" }} />)
    ).not.toThrow()
  })
})
