/**
 * The Model Context Protocol side: the messages by themselves, what the program makes of a tool's answer,
 * and the whole server started as Strata starts it, with a stand-in for the add-in on the other end.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createInterface } from "node:readline"
import { PassThrough } from "node:stream"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { pictured, readArguments, toListing, toResult, VERSION } from "../src/app.mjs"
import { createMcpServer } from "../src/mcp.mjs"
import { createTools } from "../src/tools.mjs"
import { createWebSocketServer } from "../src/websocket.mjs"
import { addon, freePort, sleep, tempFolder, until } from "./helpers.mjs"

const SERVER = fileURLToPath(new URL("../server.mjs", import.meta.url))

function server(call = async () => ({ content: [{ type: "text", text: "done" }] })) {
  return createMcpServer({
    name: "sitejanitor-bridge",
    version: "9.9.9",
    instructions: "Use the user's browser.",
    tools: () => [{ name: "sitejanitor_status", description: "Says whether the browser is connected.", inputSchema: { type: "object", properties: {} } }],
    call,
  })
}

test("initialize: who the server is, that it has tools, its instructions, and the caller's version given back", async () => {
  const answer = await server().handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } })
  assert.deepEqual(answer, {
    jsonrpc: "2.0",
    id: 1,
    result: {
      protocolVersion: "2025-11-25",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "sitejanitor-bridge", version: "9.9.9" },
      instructions: "Use the user's browser.",
    },
  })
  const odd = await server().handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: 7 } })
  assert.match(odd.result.protocolVersion, /^\d{4}-\d{2}-\d{2}$/)
})

test("tools/list and ping are answered, a notification is not, and an unknown method is refused", async () => {
  const mcp = server()
  assert.equal((await mcp.handle({ jsonrpc: "2.0", id: "a", method: "tools/list" })).result.tools[0].name, "sitejanitor_status")
  assert.deepEqual(await mcp.handle({ jsonrpc: "2.0", id: 3, method: "ping" }), { jsonrpc: "2.0", id: 3, result: {} })
  assert.equal(await mcp.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), undefined)
  assert.equal((await mcp.handle({ jsonrpc: "2.0", id: 4, method: "resources/list" })).error.code, -32601)
  assert.equal((await mcp.handle("nonsense")).error.code, -32600)
  // An answer to a question this server never asked.
  assert.equal(await mcp.handle({ jsonrpc: "2.0", id: 5, result: {} }), undefined)
})

test("tools/call: the tool gets its arguments, an unknown tool is an error of the protocol, a tool that breaks is an answer", async () => {
  const seen = []
  const mcp = server(async (name, args) => {
    seen.push([name, args])
    if (name === "missing") return null
    if (name === "broken") throw new Error("it broke")
    return { content: [{ type: "text", text: "fine" }] }
  })
  assert.deepEqual((await mcp.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "sitejanitor_read", arguments: { tabId: 7 } } })).result, { content: [{ type: "text", text: "fine" }] })
  assert.deepEqual(seen[0], ["sitejanitor_read", { tabId: 7 }])
  // Arguments that are left out, or are no object, are none.
  await mcp.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "sitejanitor_status", arguments: "x" } })
  assert.deepEqual(seen[1], ["sitejanitor_status", {}])
  assert.equal((await mcp.handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "missing" } })).error.code, -32602)
  assert.equal((await mcp.handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: {} })).error.code, -32602)
  const broken = await mcp.handle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "broken" } })
  assert.equal(broken.result.isError, true)
  assert.match(broken.result.content[0].text, /broken failed: it broke/)
})

test("a call that is given up is told to stop, and only that one", async () => {
  const signals = {}
  const mcp = server(
    (name, args, signal) =>
      new Promise((resolve) => {
        signals[args.which] = signal
        signal.addEventListener("abort", () => resolve({ content: [{ type: "text", text: "stopped" }], isError: true }))
        if (args.which === "quick") resolve({ content: [{ type: "text", text: "quick" }] })
      }),
  )
  const slow = mcp.handle({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "x", arguments: { which: "slow" } } })
  const other = mcp.handle({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "x", arguments: { which: "other" } } })
  await mcp.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 10, reason: "the user stopped it" } })
  assert.equal((await slow).result.content[0].text, "stopped")
  assert.equal(signals.other.aborted, false)
  // A cancellation for a call that is over, or was never made, does nothing.
  await mcp.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 999 } })
  await mcp.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 11 } })
  assert.equal((await other).result.content[0].text, "stopped")
})

test("served over a stream: one message a line, calls side by side, and what is no JSON is said so", async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  const lines = []
  createInterface({ input: output }).on("line", (line) => lines.push(JSON.parse(line)))
  let release
  const mcp = server((name) => (name === "slow" ? new Promise((resolve) => (release = () => resolve({ content: [{ type: "text", text: "slow" }] }))) : Promise.resolve({ content: [{ type: "text", text: "quick" }] })))
  const served = mcp.serve(input, output)
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slow" } })}\n`)
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "quick" } })}\n\n`)
  input.write("{ not json\n")
  await until(() => lines.length === 2)
  // The quick one did not wait for the slow one.
  assert.equal(lines.find((line) => line.id === 2).result.content[0].text, "quick")
  assert.equal(lines.find((line) => line.id === null).error.code, -32700)
  release()
  await until(() => lines.length === 3)
  assert.equal(lines[2].id, 1)
  input.end()
  await served
})

test("the command line: a port, a settings file, and nothing it does not know", () => {
  assert.deepEqual(readArguments([]), {})
  assert.deepEqual(readArguments(["--port", "9100", "--config", "C:/x/y.json"]), { port: 9100, file: "C:/x/y.json" })
  assert.deepEqual(readArguments(["--port=9100", "--config=/x/y=z.json"]), { port: 9100, file: "/x/y=z.json" })
  assert.throws(() => readArguments(["--port", "80"]), /1024 to 65535/)
  assert.throws(() => readArguments(["--port"]), /needs a value/)
  assert.throws(() => readArguments(["--token", "x"]), /Unknown option/)
})

test("a tool's answer as a result: words, a failure marked as one, and a picture beside its words and in a file", () => {
  assert.deepEqual(toResult({ text: "fine" }), { content: [{ type: "text", text: "fine" }] })
  assert.deepEqual(toResult({ text: "it failed", failed: true }), { content: [{ type: "text", text: "it failed" }], isError: true })

  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
  // Base64 without its padding, as some senders write it: the caller gets it in the one usual spelling.
  const result = pictured({ text: "Picture of tab 7", picture: { tabId: 7, mime: "image/jpeg", data: jpeg.toString("base64").replace(/=+$/, "") } })
  assert.equal(result.isError, undefined)
  assert.deepEqual(result.content[1], { type: "image", data: jpeg.toString("base64"), mimeType: "image/jpeg" })
  const file = /also in the file (.+?tab-7\.jpg):/.exec(result.content[0].text)?.[1]
  assert.ok(file, result.content[0].text)
  assert.deepEqual(readFileSync(file), jpeg)
})

test("what is said of each tool: its name, its schema, and which ones only look", () => {
  const listings = createTools(async () => ({}), () => ({ connected: false, text: "" })).map(toListing)
  assert.equal(listings.length, 12)
  for (const listing of listings) {
    assert.match(listing.name, /^sitejanitor_[a-z_]+$/)
    // Strata shows the model each tool as mcp__<server>__<name>, and a name may have 64 characters.
    assert.ok(`mcp__custom-sitejanitor__${listing.name}`.length <= 64, listing.name)
    assert.equal(listing.inputSchema.type, "object")
    assert.equal(typeof listing.annotations.readOnlyHint, "boolean")
  }
  const looking = listings.filter((listing) => listing.annotations.readOnlyHint).map((listing) => listing.name.replace("sitejanitor_", ""))
  assert.deepEqual(looking, ["status", "elements", "extract", "snapshot", "research"])
})

/** The server as a program, spoken to over its standard input and output. */
function startServer(context, args) {
  const child = spawn(process.execPath, [SERVER, ...args], { stdio: ["pipe", "pipe", "pipe"] })
  const answers = new Map()
  const waiting = new Map()
  let errors = ""
  child.stderr.on("data", (chunk) => (errors += chunk))
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line)
    answers.set(message.id, message)
    waiting.get(message.id)?.(message)
  })
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)))
  context.after(() => child.kill())
  let nextId = 1
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`)
  const ask = (method, params) => {
    const id = nextId++
    send({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })
    return { id, answer: new Promise((resolve) => (answers.has(id) ? resolve(answers.get(id)) : waiting.set(id, resolve))) }
  }
  return { child, exited, send, ask, call: (name, args = {}) => ask("tools/call", { name, arguments: args }), errors: () => errors }
}

test("the whole server, started as a program: the model's call reaches the add-in and its answer comes back", async (context) => {
  const temp = tempFolder()
  context.after(temp.remove)
  const port = await freePort()
  const token = "a-token-for-the-whole-server-0123456789"
  writeFileSync(temp.file, JSON.stringify({ port: 1024, token }))
  // The port on the command line wins over the file's.
  const mcp = startServer(context, ["--config", temp.file, "--port", String(port)])

  const hello = await mcp.ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }).answer
  assert.equal(hello.result.serverInfo.name, "sitejanitor-bridge")
  assert.equal(hello.result.serverInfo.version, VERSION)
  assert.match(hello.result.instructions, /sitejanitor_search/)
  mcp.send({ jsonrpc: "2.0", method: "notifications/initialized" })

  const listed = await mcp.ask("tools/list").answer
  assert.equal(listed.result.tools.length, 12)

  // No browser yet: the status says so, and a tool fails with what to do.
  const before = await mcp.call("sitejanitor_status").answer
  assert.match(before.result.content[0].text, new RegExp(`^disconnected: .*127\\.0\\.0\\.1:${port}`))
  assert.ok(before.result.content[0].text.includes(temp.file))
  assert.ok(!before.result.content[0].text.includes(token))
  const early = await mcp.call("sitejanitor_search", { query: "x" }).answer
  assert.equal(early.result.isError, true)
  assert.match(early.result.content[0].text, /failed \(NOT_CONNECTED\)/)

  // The add-in connects.
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 9]).toString("base64")
  const browser = await addon(port, token, {
    answer(request) {
      if (request.action === "status") return { ok: true, result: { protocol: 1, browser: "firefox", allSites: true, tabs: [] } }
      if (request.action === "search") return { ok: true, result: { tabId: 4, engine: "DuckDuckGo", query: request.args.query, results: [{ title: "Example", url: "https://example.com/", snippet: "An example." }] } }
      if (request.action === "snapshot") return { ok: true, result: { tabId: request.args.tabId, url: "https://example.com/", title: "Example", mime: "image/jpeg", data: jpeg, width: 4, height: 3 } }
      if (request.action === "act") return { ok: false, error: { code: "STALE_ELEMENT", message: "The element no longer holds. List the elements again (elements)." } }
      // "read" is left without an answer: it is the call that gets cancelled below.
      return undefined
    },
  })
  assert.deepEqual(await browser.next(), { type: "welcome" })

  const after = await mcp.call("sitejanitor_status").answer
  assert.match(after.result.content[0].text, /^connected: the SiteJanitor add-in in Firefox is connected/)

  const found = await mcp.call("sitejanitor_search", { query: "an example" }).answer
  assert.equal(found.result.isError, undefined)
  assert.match(found.result.content[0].text, /Search for "an example" with DuckDuckGo.*1 result:/)
  assert.match(found.result.content[0].text, /https:\/\/example\.com\//)

  // The tab the search used is the one a picture is taken of when none is named.
  const shot = await mcp.call("sitejanitor_snapshot").answer
  assert.deepEqual(shot.result.content[1], { type: "image", data: jpeg, mimeType: "image/jpeg" })
  assert.match(shot.result.content[0].text, /^Picture of tab 4: Example/)

  const stale = await mcp.call("sitejanitor_act", { action: "click", elementId: "e7" }).answer
  assert.equal(stale.result.isError, true)
  assert.match(stale.result.content[0].text, /failed \(STALE_ELEMENT\).*\(sitejanitor_elements\)/)

  // A call the model's program gives up: the add-in is told to stop.
  const reading = mcp.call("sitejanitor_read", { tabId: 4 })
  const sent = await until(() => browser.got.find((message) => message.type === "request" && message.action === "read"))
  mcp.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: reading.id } })
  await until(() => browser.got.find((message) => message.type === "cancel" && message.id === sent.id))
  const given = await reading.answer
  assert.equal(given.result.isError, true)
  assert.match(given.result.content[0].text, /failed \(CANCELLED\)/)

  // The program that started the server lets go of it: it ends by itself and the port is free again.
  mcp.child.stdin.end()
  assert.equal(await mcp.exited, 0)
  assert.equal((await browser.closed).code, 1006)
  const other = createWebSocketServer({ host: "127.0.0.1", connection() {} })
  assert.equal((await other.listen(port)).ok, true)
  await other.close()
  // Nothing of the token in what the server wrote to its error output.
  assert.ok(!mcp.errors().includes(token))
  assert.match(mcp.errors(), /\[sitejanitor-bridge\] listening on 127\.0\.0\.1:/)
})

test("a second server on the same port says so in its status, and takes the port when the first is gone", async (context) => {
  const temp = tempFolder()
  context.after(temp.remove)
  const port = await freePort()
  writeFileSync(temp.file, JSON.stringify({ port, token: "a-token-for-two-servers-0123456789" }))
  const first = startServer(context, ["--config", temp.file])
  assert.match((await first.call("sitejanitor_status").answer).result.content[0].text, /^disconnected: /)
  const second = startServer(context, ["--config", temp.file])
  assert.match((await second.call("sitejanitor_status").answer).result.content[0].text, /^not listening: Port \d+ on 127\.0\.0\.1 is in use/)

  first.child.stdin.end()
  await first.exited
  await sleep(50)
  assert.match((await second.call("sitejanitor_status").answer).result.content[0].text, /^disconnected: /)
  assert.ok(existsSync(temp.file))
})
