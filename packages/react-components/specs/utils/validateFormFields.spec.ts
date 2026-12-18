// `fields` is an HTMLFormControlsCollection, which also yields buttons, fieldsets
// and outputs. The implementation used to assert `(v: FormField)` on the callback
// parameter instead of checking, so a named <button> was collected as if it were
// a field, while <textarea> was missing from the FormField union even though
// MetadataInput, CustomerInput and GiftCardOrCouponInput all render one.
import type { AddressCreate } from "@commercelayer/sdk"
import validateFormFields, { fieldsExist } from "#utils/validateFormFields"

function formWith(html: string): HTMLFormControlsCollection {
  const form = document.createElement("form")
  form.innerHTML = html
  document.body.appendChild(form)
  return form.elements
}

describe("validateFormFields", () => {
  afterEach(() => {
    document.body.innerHTML = ""
  })

  it("collects textarea values", () => {
    const fields = formWith(`<textarea name="notes">leave at the door</textarea>`)

    const { values } = validateFormFields(fields, [], "addresses")

    expect(values).toMatchObject({ notes: "leave at the door" })
  })

  it("collects select values", () => {
    const fields = formWith(`
      <select name="country_code">
        <option value="IT" selected>Italy</option>
      </select>
    `)

    const { values } = validateFormFields(fields, [], "addresses")

    expect(values).toMatchObject({ country_code: "IT" })
  })

  it("ignores buttons, which are form controls but not fields", () => {
    const fields = formWith(`
      <textarea name="notes">hi</textarea>
      <button name="action" value="save">Save</button>
    `)

    const { values } = validateFormFields(fields, [], "addresses")

    expect(values).toMatchObject({ notes: "hi" })
    expect(values).not.toHaveProperty("action")
  })

  it("still reports a required field left empty", () => {
    const fields = formWith(`<textarea name="notes"></textarea>`)

    const { errors } = validateFormFields(fields, ["notes"], "addresses")

    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ field: "notes", resource: "addresses" })
  })

  // #966: `"checked" in v` was true for every input, so text fields were collected as `true`.
  it("collects a text input as its value", () => {
    const fields = formWith(`<input name="first_name" value="Bruce" />`)

    const { values } = validateFormFields(fields, [], "addresses")

    expect(values).toMatchObject({ first_name: "Bruce" })
  })

  it("collects a checkbox as whether it is checked", () => {
    const fields = formWith(
      `<input type="checkbox" name="on" checked /><input type="checkbox" name="off" />`
    )

    const { values } = validateFormFields(fields, [], "addresses")

    expect(values).toMatchObject({ on: true, off: false })
  })

  it("reports a required text input left empty", () => {
    const fields = formWith(`<input name="balanceCents" value="" />`)

    const { errors } = validateFormFields(fields, ["balanceCents"], "gift_cards")

    expect(errors).toHaveLength(1)
  })
})

// A cleared optional field is now sent as "" (#956); a field present only as ""
// must not count as filled, or the save button would open on a blank phone.
describe("fieldsExist", () => {
  const filled = {
    city: "Milano",
    country_code: "IT",
    first_name: "Jane",
    last_name: "Doe",
    line_1: "Via Roma 1",
    phone: "555",
    zip_code: "20100",
  }

  it("treats an empty-string required field as missing", () => {
    expect(fieldsExist({ ...filled, phone: "" } as AddressCreate)).toBe(true)
  })

  it("accepts empty-string optional fields", () => {
    expect(fieldsExist({ ...filled, line_2: "", company: "" } as AddressCreate)).toBe(false)
  })
})
