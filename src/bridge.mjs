/**
 * The line to the browser: a WebSocket listener on 127.0.0.1 that the SiteJanitor add-in connects to,
 * and the requests that go over it.
 *
 * One tool server is one process and holds one listener. The program that starts it (Strata's assistant)
 * starts it once, and again after its tool settings changed: the one before may still hold the port for a
 * moment then, so a port that is taken is tried again every few seconds, and at every look at the status.
 *
 * A port held by another program is not an error that is thrown: it is reported by status().
 */
import { createHash, timingSafeEqual } from "node:crypto"
import {
  BridgeError,
  cancel,
  CLOSE,
  HELLO_TIMEOUT_MS,
  HOST,
  isExtensionOrigin,
  parseIncoming,
  PROTOCOL_VERSION,
  rejected,
  request as requestMessage,
  TIMEOUT_GRACE_MS,
  timeoutOf,
  welcome,
} from "./protocol.mjs"
import { createWebSocketServer } from "./websocket.mjs"

/** @typedef {"wrong-token" | "no-token" | "bad-origin" | "bad-version" | "busy" | "no-hello"} TurnedAway Why a connection was turned away. */

/** How often a port that was taken is tried again. */
const RETRY_LISTEN_MS = 3_000
/** A line nothing has come over for this long is taken to be dead. The add-in sends a keepalive every 20 seconds. */
const SILENT_MS = 120_000
const WATCH_MS = 30_000
/** An add-in with a wrong token tries again every 30 seconds at most: older than this, it has given up or been fixed. */
const WRONG_TOKEN_FRESH_MS = 90_000

export const NOT_CONNECTED =
  "The browser is not connected. Call sitejanitor_status for what is missing, and tell the user: you cannot use the browser until it is connected."

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** Compared without telling, by the time it takes, how much of the token was right. */
function sameText(a, b) {
  const digest = (text) => createHash("sha256").update(text).digest()
  return timingSafeEqual(digest(a), digest(b))
}

const browserName = (given) => (given === "firefox" ? "Firefox" : given === "chrome" ? "Chrome" : "a browser")

/**
 * @param {{ loadSettings: () => import("./settings.mjs").Settings, log?: (text: string) => void }} options
 */
export function createBridge({ loadSettings, log = (text) => console.error(`[sitejanitor-bridge] ${text}`) }) {
  const g = {
    started: false,
    /** The listener, once it listens. */
    server: null,
    port: null,
    listenError: null,
    /** The try to listen that is under way. */
    listening: null,
    retry: null,
    watch: null,
    /** @type {{ line: import("./websocket.mjs").Line, browser: string, since: number, heard: number } | null} */
    addon: null,
    /** Requests that wait for their answer, by id. */
    pending: new Map(),
    nextId: 1,
    /** @type {{ at: number, why: TurnedAway, detail?: string } | null} */
    turnedAway: null,
    /** @type {{ at: number, browser: string } | null} */
    dropped: null,
  }

  function noteTurnedAway(why, detail) {
    const before = g.turnedAway
    g.turnedAway = { at: Date.now(), why, ...(detail ? { detail } : {}) }
    // An add-in with a wrong token tries again every 30 seconds: say it once, not every time.
    if (!before || before.why !== why || before.detail !== detail || Date.now() - before.at > 5 * 60_000) {
      log(`turned a connection away: ${why}${detail ? ` (${detail})` : ""}`)
    }
  }

  function failAll(error) {
    for (const waiting of [...g.pending.values()]) waiting.fail(error)
  }

  function refuse(line, why, code, message, closeCode, detail) {
    clearTimeout(line.data.timer)
    noteTurnedAway(why, detail)
    line.send(rejected(code, message))
    line.close(closeCode, why)
  }

  /** A web page can open a WebSocket to this computer too. Its origin gives it away. */
  function verify(req) {
    const origin = String(req.headers.origin ?? "")
    if (isExtensionOrigin(origin)) return null
    noteTurnedAway("bad-origin", origin ? clip(origin, 80) : "no origin given")
    return { status: 403, statusText: "Forbidden", body: "Forbidden." }
  }

  function onMessage(line, raw) {
    const message = parseIncoming(raw)
    if (!message) return

    if (!line.data.welcomed) {
      if (message.type !== "hello") return
      if (message.version !== PROTOCOL_VERSION) {
        return refuse(
          line,
          "bad-version",
          "BAD_VERSION",
          `SiteJanitor Bridge speaks version ${PROTOCOL_VERSION} of the messages, the add-in version ${message.version}. Update the older of the two.`,
          CLOSE.badHello,
          `add-in version ${message.version}`,
        )
      }
      const settings = loadSettings()
      if (!settings.token) return refuse(line, "no-token", "NO_TOKEN", settings.problem ?? "SiteJanitor Bridge has no token yet.", CLOSE.badHello)
      if (!sameText(message.token, settings.token)) {
        return refuse(line, "wrong-token", "BAD_TOKEN", "The token is not the one SiteJanitor Bridge holds. Both sides must hold the same one.", CLOSE.wrongToken)
      }
      if (g.addon && g.addon.line !== line) {
        return refuse(line, "busy", "BUSY", `Another browser (${g.addon.browser}) is connected already. Only one at a time.`, CLOSE.busy, browserName(message.browser))
      }
      clearTimeout(line.data.timer)
      line.data.welcomed = true
      const browser = browserName(message.browser)
      g.addon = { line, browser, since: Date.now(), heard: Date.now() }
      g.turnedAway = null
      line.send(welcome())
      log(`the add-in in ${browser} is connected`)
      return
    }

    if (g.addon?.line !== line) return
    g.addon.heard = Date.now()
    if (message.type !== "response") return
    const waiting = g.pending.get(message.id)
    if (!waiting) return // Answered too late: the request was given up on.
    if (message.ok) waiting.settle(message.result)
    else waiting.fail(new BridgeError(message.error.code, message.error.message))
  }

  function onClose(line) {
    clearTimeout(line.data.timer)
    if (g.addon?.line !== line) return
    g.dropped = { at: Date.now(), browser: g.addon.browser }
    log(`the add-in in ${g.addon.browser} is gone`)
    g.addon = null
    // Nobody is left to answer: every waiting request fails now, not when its time is up.
    failAll(new BridgeError("DISCONNECTED", "The connection to the browser add-in dropped before it answered."))
  }

  function onConnection(line) {
    line.data.welcomed = false
    line.data.timer = setTimeout(() => {
      if (line.data.welcomed) return
      noteTurnedAway("no-hello")
      line.close(CLOSE.noHello, "no hello")
    }, HELLO_TIMEOUT_MS)
    line.on("message", (text) => onMessage(line, text))
    line.on("close", () => onClose(line))
  }

  async function stopListening(why) {
    const server = g.server
    g.server = null
    g.port = null
    if (g.addon) g.dropped = { at: Date.now(), browser: g.addon.browser }
    g.addon = null
    failAll(new BridgeError("DISCONNECTED", why))
    await server?.close()
  }

  /** Listen on the port the settings name. Does nothing when it does already; never throws. */
  function listen() {
    if (g.listening) return g.listening
    g.listening = (async () => {
      const { port } = loadSettings()
      if (g.server && g.port === port) return
      if (g.server) await stopListening("The port in the settings file changed: the server listens on the new one.")
      const server = createWebSocketServer({ host: HOST, verify, connection: onConnection })
      const outcome = await server.listen(port)
      // Stopped while the port was being taken: let it go again.
      if (!g.started) return void (outcome.ok && (await server.close()))
      if (outcome.ok) {
        g.server = server
        g.port = outcome.port
        g.listenError = null
        log(`listening on ${HOST}:${outcome.port}`)
        return
      }
      const before = g.listenError
      g.listenError =
        outcome.code === "EADDRINUSE"
          ? `Port ${port} on ${HOST} is in use by another program: a second copy of SiteJanitor Bridge (another Strata, or the OpenCode plugin set to the same port), or something else. Only one at a time can hold the browser. Close the other one, or set another port in the settings file and in the add-in.`
          : `Could not listen on ${HOST}:${port}: ${outcome.message || "unknown error"}.`
      if (before !== g.listenError) log(g.listenError)
    })().finally(() => {
      g.listening = null
    })
    return g.listening
  }

  /** Starts to listen. Resolves when the port is held, or when it is known that it cannot be had for now. */
  async function start() {
    if (g.started) return
    g.started = true
    await listen()
    // A port that was taken may be free a moment later: the tool server before this one is on its way out.
    g.retry = setInterval(() => {
      if (!g.server) void listen()
    }, RETRY_LISTEN_MS)
    g.retry.unref()
    g.watch = setInterval(() => {
      if (g.addon && Date.now() - g.addon.heard > SILENT_MS) {
        log(`nothing heard from the add-in in ${g.addon.browser} for ${Math.round(SILENT_MS / 1000)} seconds: the line is dropped`)
        g.addon.line.terminate()
      }
    }, WATCH_MS)
    g.watch.unref()
  }

  /** Closes the connection and releases the port. */
  async function stop() {
    if (!g.started) return
    g.started = false
    clearInterval(g.retry)
    clearInterval(g.watch)
    await g.listening
    await stopListening("The tool server stopped listening for the browser add-in.")
    log("stopped listening")
  }

  /** Try again when the port was taken before, and follow a port that was changed in the file. */
  async function refresh() {
    if (g.started) await listen()
  }

  /**
   * Ask the add-in to do something and wait for its answer. Rejects with a BridgeError:
   * NOT_CONNECTED, DISCONNECTED, TIMEOUT, CANCELLED, or what the add-in answered.
   * `signal`: the signal of the tool call; when it aborts, the add-in is told to stop.
   * @param {string} action
   * @param {Record<string, unknown>} [args]
   * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
   * @returns {Promise<unknown>}
   */
  function request(action, args = {}, options = {}) {
    const addon = g.addon
    if (!addon) return Promise.reject(new BridgeError("NOT_CONNECTED", NOT_CONNECTED))
    const { signal } = options
    if (signal?.aborted) return Promise.reject(new BridgeError("CANCELLED", "Cancelled before it was sent."))

    const id = String(g.nextId++)
    const timeoutMs = timeoutOf(options.timeoutMs)
    return new Promise((resolve, reject) => {
      const done = () => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", onAbort)
        g.pending.delete(id)
      }
      const tellAddon = () => {
        if (g.addon?.line === addon.line) addon.line.send(cancel(id))
      }
      const onAbort = () => {
        done()
        tellAddon()
        reject(new BridgeError("CANCELLED", "Cancelled."))
      }
      const timer = setTimeout(() => {
        done()
        tellAddon()
        reject(new BridgeError("TIMEOUT", `The browser add-in did not answer "${action}" within ${Math.round(timeoutMs / 1000)} seconds.`))
      }, timeoutMs + TIMEOUT_GRACE_MS)

      g.pending.set(id, {
        action,
        settle: (result) => {
          done()
          resolve(result)
        },
        fail: (error) => {
          done()
          reject(error)
        },
      })
      signal?.addEventListener("abort", onAbort, { once: true })

      if (!addon.line.send(requestMessage(id, action, args, timeoutMs))) {
        done()
        reject(new BridgeError("DISCONNECTED", "The request could not be sent: the connection to the browser add-in is gone."))
      }
    })
  }

  /** What the line is doing. */
  function status() {
    const settings = loadSettings()
    const now = Date.now()
    const listening = g.server !== null
    const state = !listening
      ? "not-listening"
      : g.addon
        ? "connected"
        : g.turnedAway?.why === "wrong-token" && now - g.turnedAway.at < WRONG_TOKEN_FRESH_MS
          ? "wrong-token"
          : "disconnected"
    return {
      /** @type {"connected" | "disconnected" | "wrong-token" | "not-listening"} */
      state,
      listening,
      /** The port that is listened on, or that would be. */
      port: g.port ?? settings.port,
      listenError: g.listenError,
      settingsFile: settings.file,
      settingsProblem: settings.problem ?? null,
      addon: g.addon ? { browser: g.addon.browser, since: g.addon.since, heard: g.addon.heard } : null,
      turnedAway: g.turnedAway,
      dropped: g.dropped,
      /** Requests that wait for their answer. */
      waiting: g.pending.size,
      now,
    }
  }

  return { start, stop, refresh, request, status }
}

const clock = (at) => new Date(at).toTimeString().slice(0, 8)
const ago = (ms) => (ms < 1500 ? "just now" : ms < 90_000 ? `${Math.round(ms / 1000)} seconds ago` : `${Math.round(ms / 60_000)} minutes ago`)

/**
 * The status in words, for the model and the user. The token is never in it.
 * @param {ReturnType<ReturnType<typeof createBridge>["status"]>} s
 */
export function describeStatus(s) {
  const where = `${HOST}:${s.port}`
  const howTo = `The user has to open Firefox or Chrome with the SiteJanitor add-in and, in its Settings, switch on "OpenCode mode" (the add-in's name for this connection) with port ${s.port} and the token from the file ${s.settingsFile}.`
  const lines = []

  switch (s.state) {
    case "connected":
      lines.push(`connected: the SiteJanitor add-in in ${s.addon.browser} is connected (since ${clock(s.addon.since)}, last heard from ${ago(s.now - s.addon.heard)}).`)
      if (s.waiting) lines.push(`${s.waiting} ${s.waiting === 1 ? "request is" : "requests are"} waiting for the browser's answer.`)
      break
    case "wrong-token":
      lines.push(
        `wrong token: a browser add-in tried to connect ${ago(s.now - s.turnedAway.at)} with a token that is not the one in the settings file, and was turned away. No browser is connected.`,
        `The user has to copy the token from the file ${s.settingsFile} into the add-in (SiteJanitor: Settings, OpenCode mode). The add-in then connects by itself within half a minute.`,
      )
      break
    case "disconnected":
      lines.push(`disconnected: no browser add-in is connected. SiteJanitor Bridge is listening on ${where}.`, howTo)
      break
    case "not-listening":
      lines.push(`not listening: ${s.listenError ?? `SiteJanitor Bridge is not listening on ${where}.`} No browser can connect until this is solved.`)
      break
  }

  if (s.state === "disconnected" || s.state === "not-listening") {
    if (s.dropped) lines.push(`The add-in in ${s.dropped.browser} was connected until ${clock(s.dropped.at)}.`)
    const turned = s.turnedAway
    if (turned) {
      const when = ago(s.now - turned.at)
      const why = {
        "wrong-token": `A browser add-in was turned away ${when} for a wrong token, and has not tried since.`,
        "no-token": `A browser add-in was turned away ${when} because SiteJanitor Bridge has no usable token.`,
        "bad-origin": `A connection that did not come from a browser add-in was refused ${when} (${turned.detail ?? "unknown origin"}).`,
        "bad-version": `A browser add-in was turned away ${when}: it speaks another version of the messages (${turned.detail ?? "unknown"}). The add-in or SiteJanitor Bridge needs an update.`,
        busy: `A second browser (${turned.detail ?? "unknown"}) was turned away ${when}: only one at a time.`,
        "no-hello": `Something connected ${when} and did not say what it is; it was let go.`,
      }
      lines.push(why[turned.why])
    }
  }
  if (s.state === "connected" && s.turnedAway?.why === "busy" && s.now - s.turnedAway.at < WRONG_TOKEN_FRESH_MS) {
    lines.push(`A second browser (${s.turnedAway.detail ?? "unknown"}) tried to connect ${ago(s.now - s.turnedAway.at)} and was turned away: only one at a time.`)
  }
  if (s.settingsProblem) lines.push(s.settingsProblem)
  return lines.join("\n")
}
