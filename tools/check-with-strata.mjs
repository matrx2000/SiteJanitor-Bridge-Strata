/**
 * Checks the tool server against the very client Strata's assistant uses for tool servers: the Model
 * Context Protocol client that comes with an installed Strata (in its "harness" folder), set up as Strata
 * sets it up. The server is started as Strata starts it; a stand-in plays the add-in. Nothing of Strata's
 * settings is read or changed, and no model is asked anything.
 *
 *   node tools/check-with-strata.mjs [--harness <folder>]
 *
 *   --harness <folder>   the "harness" folder of a Strata install. Left out: the environment variable
 *                        STRATA_HARNESS_DIR, else where the Windows installer puts it
 *                        (%LOCALAPPDATA%\Programs\Strata\harness).
 *
 * It ends with "all checks passed", or with what did not hold and a code other than 0.
 */
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { connect } from "../src/websocket.mjs"

const args = process.argv.slice(2)
const value = (name) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? args[at + 1] : undefined
}

const harness = value("harness") ?? process.env.STRATA_HARNESS_DIR ?? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs", "Strata", "harness") : "")
const modules = join(harness, "node_modules")
if (!harness || !existsSync(join(modules, "@modelcontextprotocol", "client"))) {
  console.error(`No Strata assistant component found${harness ? ` in ${harness}` : ""}. Name its "harness" folder with --harness <folder>.`)
  process.exit(2)
}
const take = (...parts) => import(pathToFileURL(join(modules, ...parts)).href)

const { Client, specTypeSchemas } = await take("@modelcontextprotocol", "client", "dist", "index.mjs")
const { StdioClientTransport } = await take("@modelcontextprotocol", "client", "dist", "stdio.mjs")
/** Strata's own check of a tool's schema, when this version of it has one to take. */
const { assertSupportedJsonSchema } = await take("@deepseek-ai", "dsh-tools", "lib", "index.js").catch(() => ({}))

const bundle = JSON.parse(readFileSync(join(harness, "BUNDLE.json"), "utf8"))
const client_ = JSON.parse(readFileSync(join(modules, "@modelcontextprotocol", "client", "package.json"), "utf8"))
console.log(`Strata's assistant component ${bundle.version}, MCP client ${client_.version}`)

const passed = (text) => console.log(`  ok  ${text}`)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check, what, ms = 5000) {
  const end = Date.now() + ms
  for (;;) {
    const got = await check()
    if (got) return got
    if (Date.now() > end) throw new Error(`waited in vain for ${what}`)
    await sleep(20)
  }
}
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

const folder = mkdtempSync(join(tmpdir(), "sitejanitor-bridge-check-"))
const file = join(folder, "strata.json")
const port = await freePort()
const token = "a-token-for-the-check-with-strata-0123456789"
writeFileSync(file, JSON.stringify({ port, token }))

// As in Strata's dsh-mcp-client: no capabilities of its own, the version settled between the two.
const client = new Client({ name: "dsh-mcp-client", version: "0.0.1" }, { capabilities: {}, versionNegotiation: { mode: "auto" } })
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL("../server.mjs", import.meta.url)), "--config", file, "--port", String(port)],
  env: { ...process.env },
  stderr: "pipe",
})
let errors = ""
transport.stderr?.on("data", (chunk) => (errors += chunk))

let failed = false
try {
  await client.connect(transport)
  const info = client.getServerVersion()
  assert.equal(info?.name, "sitejanitor-bridge")
  passed(`connected: ${info.name} ${info.version}, protocol ${client.getNegotiatedProtocolVersion?.() ?? "(not told)"}`)

  const instructions = client.getInstructions() ?? ""
  assert.match(instructions, /sitejanitor_search/)
  assert.ok(Buffer.byteLength(instructions) < 32768)
  passed(`instructions for the system prompt: ${Buffer.byteLength(instructions)} bytes (Strata takes up to 32768)`)

  assert.ok(client.getServerCapabilities()?.tools, "the server says it has tools")
  const { tools } = await client.listTools(undefined, { cacheMode: "refresh" })
  assert.equal(tools.length, 12)
  for (const tool of tools) {
    const shown = `mcp__custom-sitejanitor__${tool.name}`
    assert.ok(shown.length <= 64 && /^[A-Za-z0-9_-]+$/.test(shown), `${shown} is a name Strata shows as it is`)
    assert.notEqual(tool.execution?.taskSupport, "required")
    assertSupportedJsonSchema?.(tool.inputSchema)
  }
  passed(`12 tools listed, every name and schema one that Strata takes${assertSupportedJsonSchema ? "" : " (schemas not checked: this Strata has no check to borrow)"}`)

  const call = async (name, input = {}, options = {}) => {
    const raw = await client.callTool({ name, arguments: input }, { timeout: 60_000, ...options })
    // What Strata does with every result before the model sees it.
    const checked = specTypeSchemas.CallToolResult["~standard"].validate(raw)
    assert.equal(checked.issues, undefined, `the result of ${name} is a valid MCP result`)
    return checked.value
  }

  const before = await call("sitejanitor_status")
  assert.match(before.content[0].text, /^disconnected: /)
  passed("sitejanitor_status without a browser: disconnected, with what to do")

  const early = await call("sitejanitor_search", { query: "x" })
  assert.equal(early.isError, true)
  passed("a tool without a browser fails as a tool result (Strata shows it as a failed step)")

  // The stand-in for the add-in.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]).toString("base64")
  const requests = []
  const cancels = []
  const line = await connect(`ws://127.0.0.1:${port}/`, { origin: "moz-extension://2f6c1a3e-7a55-4c0e-9d52-0c8f3f1b9a10" })
  let welcomed = false
  line.on("message", (text) => {
    const message = JSON.parse(text)
    if (message.type === "welcome") welcomed = true
    if (message.type === "cancel") cancels.push(message.id)
    if (message.type !== "request") return
    requests.push(message)
    const answer = (result) => line.send(JSON.stringify({ type: "response", id: message.id, ok: true, result }))
    if (message.action === "status") answer({ protocol: 1, browser: "firefox", allSites: true, tabs: [] })
    else if (message.action === "search") answer({ tabId: 4, engine: "DuckDuckGo", query: message.args.query, results: [{ title: "Example", url: "https://example.com/", snippet: "An example." }] })
    else if (message.action === "snapshot") answer({ tabId: 4, url: "https://example.com/", title: "Example", mime: "image/jpeg", data: jpeg, width: 4, height: 3 })
    else if (message.action === "act") line.send(JSON.stringify({ type: "response", id: message.id, ok: false, error: { code: "STALE_ELEMENT", message: "The element no longer holds. List the elements again (elements)." } }))
    // "read" is not answered: it is the call that is given up below.
  })
  line.send(JSON.stringify({ type: "hello", version: 1, token, browser: "firefox" }))
  await until(() => welcomed, "the welcome")

  assert.match((await call("sitejanitor_status")).content[0].text, /^connected: /)
  passed("the add-in connects with the token: connected")

  const found = await call("sitejanitor_search", { query: "an example" })
  assert.match(found.content[0].text, /1 result:[\s\S]*https:\/\/example\.com\//)
  passed("sitejanitor_search: the request reaches the add-in and the results come back")

  const shot = await call("sitejanitor_snapshot")
  assert.deepEqual(shot.content[1], { type: "image", data: jpeg, mimeType: "image/jpeg" })
  assert.equal(Buffer.from(shot.content[1].data, "base64").toString("base64"), shot.content[1].data)
  passed("sitejanitor_snapshot: the picture comes as an image Strata takes (JPEG, base64 in the usual spelling)")

  const stale = await call("sitejanitor_act", { action: "click", elementId: "e7" })
  assert.equal(stale.isError, true)
  assert.match(stale.content[0].text, /STALE_ELEMENT[\s\S]*sitejanitor_elements/)
  passed("an error of the add-in comes back as a failed tool result, in the tools' names")

  // Stop in Strata aborts the call's signal: the add-in must be told.
  const stop = new AbortController()
  const reading = client.callTool({ name: "sitejanitor_read", arguments: { tabId: 4 } }, { timeout: 60_000, signal: stop.signal })
  reading.catch(() => {})
  const sent = await until(() => requests.find((request) => request.action === "read"), "the read request")
  stop.abort()
  await until(() => cancels.includes(sent.id), "the cancel for the add-in")
  await assert.rejects(reading)
  passed("a call that is stopped tells the add-in to stop")

  await client.close()
  await until(async () => !(await portTaken(port)), "the port to be free again")
  passed("the server ends when the client lets go of it, and the port is free again")

  assert.ok(!errors.includes(token))
  passed("the token is in nothing the server wrote to its error output")
  console.log("all checks passed")
} catch (error) {
  failed = true
  console.error(`\nFAILED: ${error?.stack ?? error}`)
  if (errors) console.error(`\nWhat the server wrote:\n${errors}`)
} finally {
  await client.close().catch(() => {})
  rmSync(folder, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)

/** Whether something still listens on the port. */
function portTaken(wanted) {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.once("error", () => resolve(true))
    probe.listen(wanted, "127.0.0.1", () => probe.close(() => resolve(false)))
  })
}
