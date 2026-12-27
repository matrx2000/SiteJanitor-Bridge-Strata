/**
 * A stand-in for the SiteJanitor add-in, for trying the tool server without a browser.
 * It connects to the server as the add-in would, says hello, and answers the action "status" as an add-in
 * with no tabs and "echo" with its arguments (anything else with BAD_REQUEST). It tries again every second
 * when the line is down.
 *
 *   node tools/standin-addon.mjs [options]
 *
 *   --config <file>    the server's settings file to take port and token from
 *                      (default: ~/.config/sitejanitor-bridge/strata.json)
 *   --port <n>         another port than the file's
 *   --wrong-token      say hello with a token that is not the server's
 *   --origin <text>    another origin than a Firefox extension's
 *   --browser <name>   firefox (default) or chrome
 *
 * The token is never printed.
 */
import { readFileSync } from "node:fs"
import { defaultSettingsFile } from "../src/settings.mjs"
import { connect } from "../src/websocket.mjs"

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const value = (name) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? args[at + 1] : undefined
}

const file = value("config") ?? defaultSettingsFile()
const browser = value("browser") ?? "firefox"
const origin = value("origin") ?? (browser === "chrome" ? "chrome-extension://abcdefghijklmnopabcdefghijklmnop" : "moz-extension://2f6c1a3e-7a55-4c0e-9d52-0c8f3f1b9a10")

const say = (text) => console.log(`[stand-in ${new Date().toTimeString().slice(0, 8)}] ${text}`)

/** Read at every try: the server makes the file on its first start. */
function settings() {
  try {
    const stored = JSON.parse(readFileSync(file, "utf8"))
    return { port: Number(value("port") ?? stored.port), token: String(stored.token ?? "") }
  } catch {
    return null
  }
}

let last = ""
const once = (text) => {
  if (text !== last) say(text)
  last = text
}

async function attempt() {
  const now = settings()
  if (!now) return once(`no settings file yet (${file})`)
  let line
  try {
    line = await connect(`ws://127.0.0.1:${now.port}/`, { origin })
  } catch (error) {
    return once(error?.status ? `turned down before the line was open (HTTP ${error.status})` : `nothing answers on port ${now.port}`)
  }
  let welcomed = false
  line.on("message", (text) => {
    const message = JSON.parse(text)
    if (message.type === "welcome") {
      welcomed = true
      once(`connected on port ${now.port}`)
    } else if (message.type === "rejected") {
      once(`rejected: ${message.code}`)
    } else if (message.type === "request") {
      say(`request ${message.id}: ${message.action}`)
      const answer =
        message.action === "status"
          ? { ok: true, result: { protocol: 1, browser, addon: "stand-in", allSites: true, tabs: [] } }
          : message.action === "echo"
            ? { ok: true, result: message.args }
            : { ok: false, error: { code: "BAD_REQUEST", message: `The stand-in knows no action "${message.action}".` } }
      line.send(JSON.stringify({ type: "response", id: message.id, ...answer }))
    } else if (message.type === "cancel") {
      say(`cancel ${message.id}`)
    }
  })
  line.send(JSON.stringify({ type: "hello", version: 1, token: flag("wrong-token") ? "wrong-token-0123456789-wrong-token" : now.token, browser }))
  // The add-in's keepalive.
  const keepalive = setInterval(() => line.send(JSON.stringify({ type: "ping" })), 20_000)
  const { code } = await new Promise((resolve) => line.on("close", (code) => resolve({ code })))
  clearInterval(keepalive)
  if (welcomed) once(`the line dropped (${code})`)
  else if (last.startsWith("rejected")) once(`${last} (closed with ${code})`)
}

say(`stand-in for the add-in (${browser}), origin ${origin}${flag("wrong-token") ? ", with a wrong token" : ""}`)
for (;;) {
  await attempt()
  await new Promise((resolve) => setTimeout(resolve, 1000))
}
