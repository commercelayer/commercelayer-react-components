import { createContext } from "react"

interface Context {
  url: string | null
  callExternalFunction: CallExternalFunction
}

type CallExternalFunction = (params: {
  url: string
  data: Record<string, any>
}) => Promise<Record<string, any>>

export const callExternalFunction: CallExternalFunction = async ({ url, data }) => {
  const response = await fetch(url, {
    method: "POST",
    body: JSON.stringify(data),
    headers: {
      "Content-Type": "application/json",
    },
  })

  if (!response.ok) {
    // The function may answer with API-style `errors`; keep them so the caller can show them.
    const body = await response.json().catch(() => undefined)
    const errors = Array.isArray(body?.errors) ? body.errors : undefined
    throw Object.assign(new Error("Failed to call external function"), { errors })
  }

  return await response.json()
}

const ExternalFunctionContext = createContext<Context>({
  url: null,
  callExternalFunction,
})

export default ExternalFunctionContext
