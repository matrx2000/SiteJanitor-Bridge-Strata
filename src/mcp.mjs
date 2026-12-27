/**
 * The Model Context Protocol, as far as a tool server needs it: JSON-RPC 2.0 messages, one a line, on
 * standard input and output (the "stdio" transport, which a program uses that starts its tool server itself).
 *
 *   initialize                 who the server is, that it has tools, and its instructions for the model
 *   tools/list                 the tools, each with a name, a description and the JSON Schema of its arguments
 *   tools/call                 runs one; the answer is text, with a picture beside it when there is one
 *   notifications/cancelled    the caller gave a call up: the tool is told to stop
 *   ping                       answered with nothing
 *
 * Nothing but messages may go to standard output. What the server has to say for itself goes to standard error.
 */
import { createInterface } from "node:readline"

/** The version answered to a caller that names none that looks like one. Callers name theirs, and it is given back. */
const FALLBACK_PROTOCOL = "2025-06-18"

const ERROR = Object.freeze({ parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 })

/**
 * @typedef {{ name: string, title?: string, description: string, inputSchema: Record<string, unknown>, annotations?: Record<string, unknown> }} ToolListing
 * @typedef {{ content: Array<{ type: "text", text: string } | { type: "image", data: string, mimeType: string }>, isError?: boolean }} ToolResult
 */

/**
 * @param {{
 *   name: string,
 *   version: string,
 *   instructions?: string,
 *   tools(): ToolListing[],
 *   call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult | null>,
 *   log?(text: string): void,
 * }} options `call` gives null for a tool it does not know.
 */
export function createMcpServer(options) {
  const log = options.log ?? (() => {})
  /** The calls under way, by the id of their request: what a cancellation stops. */
  const running = new Map()

  /**
   * Takes one message and gives the answer to it, or nothing for a notification.
   * @param {unknown} message
   * @returns {Promise<Record<string, unknown> | undefined>}
   */
  async function handle(message) {
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      return { jsonrpc: "2.0", id: null, error: { code: ERROR.invalidRequest, message: "Not a JSON-RPC message." } }
    }
    const { id, method, params } = message
    const hasId = typeof id === "string" || typeof id === "number"

    // An answer to something this server never asks: let it go by.
    if (typeof method !== "string") return undefined

    if (!hasId) {
      if (method === "notifications/cancelled") {
        const key = params?.requestId
        running.get(typeof key === "string" || typeof key === "number" ? key : undefined)?.abort()
      }
      return undefined
    }

    const result = (value) => ({ jsonrpc: "2.0", id, result: value })
    const error = (code, text) => ({ jsonrpc: "2.0", id, error: { code, message: text } })

    try {
      switch (method) {
        case "initialize": {
          const asked = params?.protocolVersion
          return result({
            protocolVersion: typeof asked === "string" && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : FALLBACK_PROTOCOL,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: options.name, version: options.version },
            ...(options.instructions ? { instructions: options.instructions } : {}),
          })
        }
        case "ping":
          return result({})
        case "tools/list":
          return result({ tools: options.tools() })
        case "tools/call": {
          const name = params?.name
          if (typeof name !== "string" || !name) return error(ERROR.invalidParams, "tools/call needs the name of a tool.")
          const args = params?.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {}
          const stop = new AbortController()
          running.set(id, stop)
          try {
            const answer = await options.call(name, args, stop.signal)
            if (!answer) return error(ERROR.invalidParams, `Unknown tool: ${name}`)
            return result(answer)
          } catch (failure) {
            // A tool that broke is an answer for the model, not a fault of the protocol.
            log(`the tool ${name} broke: ${failure?.stack ?? failure}`)
            return result({ content: [{ type: "text", text: `${name} failed: ${failure?.message ?? String(failure)}` }], isError: true })
          } finally {
            running.delete(id)
          }
        }
        default:
          return error(ERROR.methodNotFound, `Method not found: ${method}`)
      }
    } catch (failure) {
      log(`could not answer ${method}: ${failure?.stack ?? failure}`)
      return error(ERROR.internal, String(failure?.message ?? failure))
    }
  }

  /**
   * Reads messages from `input`, one a line, and writes the answers to `output`. Calls may run side by side:
   * a line is not waited for before the next is read.
   * @param {NodeJS.ReadableStream} input
   * @param {NodeJS.WritableStream} output
   * @returns {Promise<void>} Resolves when the input ends: the caller has let go of the server.
   */
  function serve(input, output) {
    const send = (message) => {
      if (message) output.write(`${JSON.stringify(message)}\n`)
    }
    return new Promise((resolve) => {
      const lines = createInterface({ input, crlfDelay: Infinity })
      lines.on("line", (line) => {
        if (!line.trim()) return
        let parsed
        try {
          parsed = JSON.parse(line)
        } catch {
          return send({ jsonrpc: "2.0", id: null, error: { code: ERROR.parse, message: "Not valid JSON." } })
        }
        // Several messages in one line, as older callers may send them.
        if (Array.isArray(parsed)) {
          void Promise.all(parsed.map(handle)).then((answers) => {
            const given = answers.filter(Boolean)
            if (given.length) output.write(`${JSON.stringify(given)}\n`)
          })
          return
        }
        void handle(parsed).then(send)
      })
      lines.on("close", () => {
        // Nobody is left to read an answer.
        for (const stop of running.values()) stop.abort()
        resolve()
      })
    })
  }

  return { handle, serve }
}
