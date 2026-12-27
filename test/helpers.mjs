/**
 * What the tests share: a settings file of their own, a free port, and a stand-in for the add-in that
 * connects as the add-in would and answers as it is told.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createBridge } from "../src/bridge.mjs"
import { createSettings } from "../src/settings.mjs"
import { connect } from "../src/websocket.mjs"

export const FIREFOX = "moz-extension://2f6c1a3e-7a55-4c0e-9d52-0c8f3f1b9a10"
export const CHROME = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"

/** A port nothing listens on right now. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

/** A folder for one test's settings file, and how to throw it away. */
export function tempFolder() {
  const folder = mkdtempSync(join(tmpdir(), "sitejanitor-bridge-test-"))
  return { folder, file: join(folder, "strata.json"), remove: () => rmSync(folder, { recursive: true, force: true }) }
}

/**
 * A bridge that listens on a free port, with settings in a folder of its own.
 * @param {{ after(fn: () => unknown): void }} [context] The test: the bridge is stopped when it ends, however it ends.
 */
export async function startBridge(context) {
  const temp = tempFolder()
  const port = await freePort()
  const loadSettings = createSettings({ file: temp.file, port, env: {}, openCodeFile: null })
  const logs = []
  const bridge = createBridge({ loadSettings, log: (text) => logs.push(text) })
  await bridge.start()
  let stopped = false
  const stop = async () => {
    if (stopped) return
    stopped = true
    await bridge.stop()
    temp.remove()
  }
  context?.after(stop)
  return {
    bridge,
    port,
    file: temp.file,
    logs,
    loadSettings,
    token: () => JSON.parse(readFileSync(temp.file, "utf8")).token,
    stop,
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Waits until `check` gives something, looking every few milliseconds. */
export async function until(check, ms = 3000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error("waited in vain")
    await sleep(10)
  }
}

/**
 * A stand-in for the add-in. It says hello (unless told not to) and answers each request with what
 * `answer` gives for it: { ok: true, result } or { ok: false, error }; nothing means no answer.
 * @param {number} port
 * @param {string} token
 * @param {{ origin?: string, browser?: string, version?: number, hello?: boolean, answer?(request: any): any }} [options]
 */
export async function addon(port, token, options = {}) {
  const line = await connect(`ws://127.0.0.1:${port}/`, { origin: options.origin ?? FIREFOX })
  const got = []
  let read = 0
  const waiting = []
  const closed = new Promise((resolve) => line.on("close", (code, reason) => resolve({ code, reason })))
  line.on("message", (text) => {
    const message = JSON.parse(text)
    got.push(message)
    if (message.type === "request" && options.answer) {
      const answer = options.answer(message)
      if (answer !== undefined) line.send(JSON.stringify({ type: "response", id: message.id, ...answer }))
    }
    for (const wake of waiting.splice(0)) wake()
  })
  /** The next message from the server that has not been taken yet. */
  const next = async (ms = 3000) => {
    const end = Date.now() + ms
    while (read >= got.length) {
      const left = end - Date.now()
      if (left <= 0) throw new Error("no message from the server")
      await Promise.race([new Promise((resolve) => waiting.push(resolve)), sleep(left)])
    }
    return got[read++]
  }
  if (options.hello !== false) {
    line.send(JSON.stringify({ type: "hello", version: options.version ?? 1, token, browser: options.browser ?? "firefox" }))
  }
  return { line, got, next, closed, send: (message) => line.send(JSON.stringify(message)) }
}
