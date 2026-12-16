import { render, screen } from "@testing-library/react"
import { Errors } from "#components/errors/Errors"
import OrderContext, { defaultOrderContext } from "#context/OrderContext"
import type { BaseError } from "#typings/errors"

const validation = (field: string, detail: string): BaseError => ({
  code: "VALIDATION_ERROR" as BaseError["code"],
  message: detail,
  detail,
  field,
  resource: "orders",
})

const renderWith = (errors: BaseError[], field: string) =>
  render(
    <OrderContext.Provider value={{ ...defaultOrderContext, errors }}>
      <Errors resource="orders" field={field} />
    </OrderContext.Provider>
  )

// #1008: an error was dropped whenever the one before it in the list had the same code.
describe("Errors", () => {
  it("shows an error that shares its code with the one before it", () => {
    renderWith(
      [
        validation("shipping_address", "shipping address is invalid"),
        validation("billing_address", "billing address is invalid"),
      ],
      "billing_address"
    )

    expect(screen.getByText("billing address is invalid")).toBeTruthy()
  })

  it("still shows the same error once when it comes twice", () => {
    const error = validation("billing_address", "billing address is invalid")
    renderWith([error, { ...error }], "billing_address")

    expect(screen.getAllByText("billing address is invalid")).toHaveLength(1)
  })

  it("shows two errors that differ only in their title", () => {
    const error = validation("billing_address", "billing address is invalid")
    render(
      <OrderContext.Provider
        value={{
          ...defaultOrderContext,
          errors: [
            { ...error, title: "first" },
            { ...error, title: "second" },
          ],
        }}
      >
        <Errors resource="orders" field="billing_address" />
      </OrderContext.Provider>
    )

    expect(screen.getAllByText(/billing address is invalid/)).toHaveLength(2)
  })
})
