/**
 * The messages between this tool server and the SiteJanitor add-in, and nothing else.
 *
 * The server listens; the add-in connects and says hello with the token. From then on the server
 * sends requests and the add-in answers them.
 *
 *   add-in -> server   { "type": "hello", "version": 1, "token": "...", "browser": "firefox" }
 *   server -> add-in   { "type": "welcome" }
 *                      { "type": "rejected", "code": "BAD_TOKEN", "message": "..." }   then the line is closed
 *   server -> add-in   { "type": "request", "id": "42", "action": "read", "args": { "tabId": 7 }, "timeoutMs": 30000 }
 *   add-in -> server   { "type": "response", "id": "42", "ok": true, "result": {} }
 *                      { "type": "response", "id": "42", "ok": false, "error": { "code": "TIMEOUT", "message": "..." } }
 *   server -> add-in   { "type": "cancel", "id": "42" }
 *   add-in -> server   { "type": "ping" }      a keepalive, not answered
 *
 * These are the messages of the add-in's "OpenCode mode" (SiteJanitor: docs/opencode-bridge.md, which also
 * lists every action). The add-in cannot tell this server from the OpenCode plugin, and need not.
 * When the add-in's messages change, this is the file to bring in line with them.
 */

export const PROTOCOL_VERSION = 1

/** Only this computer, never the network. Not configurable on purpose. */
export const HOST = "127.0.0.1"
/** One above the OpenCode plugin's 8765, so that both can run on one computer. */
export const DEFAULT_PORT = 8766

/** How long a request may take unless it says otherwise, and the least and most it may ask for. */
export const DEFAULT_TIMEOUT_MS = 30_000
export const MIN_TIMEOUT_MS = 1_000
export const MAX_TIMEOUT_MS = 120_000
/** How much longer than the request's own time the server waits, so the add-in's own TIMEOUT answer can arrive first. */
export const TIMEOUT_GRACE_MS = 1_000
/** How long a new connection has to say hello. */
export const HELLO_TIMEOUT_MS = 10_000

/** Codes the line is closed with. */
export const CLOSE = Object.freeze({ badHello: 4400, wrongToken: 4401, noHello: 4408, busy: 4409 })

/**
 * Something that went wrong with a request. `code` is one of the add-in's codes (TIMEOUT, NEEDS_USER,
 * STALE_ELEMENT, ...) or one of the server's own: NOT_CONNECTED, DISCONNECTED, TIMEOUT, CANCELLED.
 */
export class BridgeError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message)
    this.name = "BridgeError"
    this.code = code
  }
}

const isId = (value) => (typeof value === "string" && value !== "") || (typeof value === "number" && Number.isFinite(value))

/**
 * A message as it came over the line. Null for anything that is none of: hello, response, ping, pong.
 * @param {unknown} raw
 */
export function parseIncoming(raw) {
  if (typeof raw !== "string") return null
  let given
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
    given = parsed
  } catch {
    return null
  }
  switch (given.type) {
    case "hello":
      return {
        type: "hello",
        version: typeof given.version === "number" ? given.version : Number.NaN,
        token: typeof given.token === "string" ? given.token : "",
        browser: typeof given.browser === "string" ? given.browser : "",
      }
    case "response": {
      if (!isId(given.id)) return null
      const id = String(given.id)
      if (given.ok === true) return { type: "response", id, ok: true, result: given.result ?? null }
      const error = given.error && typeof given.error === "object" ? given.error : {}
      return {
        type: "response",
        id,
        ok: false,
        error: {
          code: typeof error.code === "string" && error.code ? error.code : "FAILED",
          message: typeof error.message === "string" && error.message ? error.message : "The add-in could not do it.",
        },
      }
    }
    case "ping":
    case "pong":
      return { type: given.type }
    default:
      return null
  }
}

export const welcome = () => JSON.stringify({ type: "welcome" })
export const rejected = (code, message) => JSON.stringify({ type: "rejected", code, message })
export const request = (id, action, args, timeoutMs) => JSON.stringify({ type: "request", id, action, args, timeoutMs })
export const cancel = (id) => JSON.stringify({ type: "cancel", id })

/** A browser extension's own pages and background script, and nothing else: no web page, no other program. */
export const isExtensionOrigin = (origin) => /^(moz-extension|chrome-extension):\/\/[a-z0-9-]+$/i.test(origin)

/** The time a request gets: what it asks for, within the limits. */
export const timeoutOf = (asked) =>
  Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, typeof asked === "number" && Number.isFinite(asked) ? Math.round(asked) : DEFAULT_TIMEOUT_MS))
