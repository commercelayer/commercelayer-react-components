import type { PaymentSession, PaymentSetting } from "@commercelayer/sdk"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { authorizeExternalPaymentSession } from "./authorizeExternalPaymentSession"
import { authorizePaymentSession } from "./authorizePaymentSession"
import {
  externalSettingCallsSessionUrl,
  isExternalSession,
  isExternalSettingVaultable,
  readExternalResponseData,
} from "./types"

const { getSdkMock } = vi.hoisted(() => ({ getSdkMock: vi.fn() }))
vi.mock("#sdk", () => ({ getSdk: getSdkMock }))

function stubSdk(statuses: string[]) {
  const create = vi.fn().mockResolvedValue({ id: "auth-1", status: "pending" })
  const retrieve = vi.fn()
  for (const status of statuses) retrieve.mockResolvedValueOnce({ id: "auth-1", status })
  retrieve.mockResolvedValue({ id: "auth-1", status: "pending" })
  getSdkMock.mockReturnValue({
    payment_sessions: {
      relationship: vi.fn((id: string) => ({ id, type: "payment_sessions" })),
    },
    payment_authorizations: { create, retrieve },
  })
  return { create, retrieve }
}

const external = (attributes: Record<string, unknown> = {}) =>
  ({ id: "ps-ext", type: "payment_setting_externals", ...attributes }) as unknown as PaymentSetting

describe("authorizeExternalPaymentSession", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("authorizes the session and waits out the pending authorization", async () => {
    const { create } = stubSdk(["pending", "succeeded"])
    const result = await authorizeExternalPaymentSession({
      accessToken: "token",
      paymentSessionId: "session-ext",
      intervalMs: 0,
    })
    expect(result).toEqual({ status: "authorized" })
    expect(create).toHaveBeenCalledWith({
      payment_session: { id: "session-ext", type: "payment_sessions" },
    })
  })

  // An asynchronous gateway leaves the session unpaid: reading `processing` as
  // money taken would start a place that cannot succeed.
  it("reports a processing authorization as an outcome of its own", async () => {
    stubSdk(["processing"])
    const result = await authorizeExternalPaymentSession({
      accessToken: "token",
      paymentSessionId: "session-ext",
      intervalMs: 0,
    })
    expect(result).toEqual({ status: "processing" })
  })

  it("reports a failed authorization as refused", async () => {
    stubSdk(["failed"])
    const result = await authorizeExternalPaymentSession({
      accessToken: "token",
      paymentSessionId: "session-ext",
      intervalMs: 0,
    })
    expect(result).toEqual({ status: "refused", code: "failed" })
  })

  it("leaves authorizePaymentSession reading processing as money taken", async () => {
    stubSdk(["processing"])
    const result = await authorizePaymentSession({
      accessToken: "token",
      paymentSessionId: "session-card",
      intervalMs: 0,
    })
    expect(result).toEqual({ status: "authorized" })
  })
})

describe("external setting helpers", () => {
  it("tells an external session from the others", () => {
    expect(
      isExternalSession({
        payment_setting: { type: "payment_setting_externals" },
      } as unknown as PaymentSession)
    ).toBe(true)
    expect(
      isExternalSession({
        payment_setting: { type: "payment_setting_manuals" },
      } as unknown as PaymentSession)
    ).toBe(false)
  })

  it("reads whether the API calls a session_url", () => {
    expect(externalSettingCallsSessionUrl(external({ session_url: "https://gw/session" }))).toBe(
      true
    )
    expect(externalSettingCallsSessionUrl(external({ session_url: "" }))).toBe(false)
    expect(externalSettingCallsSessionUrl(external())).toBe(false)
  })

  it("reads vaultability from the token_url", () => {
    expect(isExternalSettingVaultable(external({ token_url: "https://gw/token" }))).toBe(true)
    expect(isExternalSettingVaultable(external({ token_url: null }))).toBe(false)
  })

  it("reads the gateway's answer, and nothing for an empty one", () => {
    const answer = { success: true, data: { checkout_url: "https://pay" } }
    expect(readExternalResponseData({ response_data: answer } as unknown as PaymentSession)).toBe(
      answer
    )
    expect(
      readExternalResponseData({ response_data: {} } as unknown as PaymentSession)
    ).toBeUndefined()
    expect(readExternalResponseData({} as PaymentSession)).toBeUndefined()
  })
})
