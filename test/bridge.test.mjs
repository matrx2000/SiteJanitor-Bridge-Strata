/**
 * The line to the browser against a stand-in for the add-in: who is let in, how requests and their
 * answers travel, and what the status says in each state.
 */
import assert from "node:assert/strict"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { request as httpRequest } from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { createBridge, describeStatus } from "../src/bridge.mjs"
import { BridgeError, DEFAULT_PORT } from "../src/protocol.mjs"
import { createSettings } from "../src/settings.mjs"
import { connect, createWebSocketServer } from "../src/websocket.mjs"
import { addon, CHROME, freePort, sleep, startBridge, tempFolder, until } from "./helpers.mjs"

const said = (bridge) => describeStatus(bridge.status())

test("the token is made once, kept in the file, and long enough", () => {
  const temp = tempFolder()
  const load = createSettings({ file: temp.file, env: {}, openCodeFile: null })
  const first = load()
  assert.equal(first.port, DEFAULT_PORT)
  assert.ok(first.token.length >= 32)
  assert.ok(!/\s/.test(first.token))
  assert.equal(load().token, first.token)
  const stored = JSON.parse(readFileSync(temp.file, "utf8"))
  assert.equal(stored.token, first.token)
  assert.equal(stored.port, DEFAULT_PORT)
  assert.equal(stored.allowActing, true)
  assert.equal(stored.allowJavaScript, true)
  assert.ok(statSync(temp.file).isFile())
  temp.remove()
})

test("the token of the OpenCode plugin is taken over on the first start, and only then", () => {
  const temp = tempFolder()
  const openCodeFile = join(temp.folder, "opencode.json")
  writeFileSync(openCodeFile, JSON.stringify({ port: 8765, token: "the-token-opencode-holds-0123456789" }))
  const load = createSettings({ file: temp.file, env: {}, openCodeFile })
  assert.equal(load().token, "the-token-opencode-holds-0123456789")
  // Its port is not: both may run on one computer.
  assert.equal(load().port, DEFAULT_PORT)
  // Later changes of the other file change nothing here.
  writeFileSync(openCodeFile, JSON.stringify({ token: "another-token-altogether-0123456789" }))
  assert.equal(load().token, "the-token-opencode-holds-0123456789")
  temp.remove()
})

test("the port: the command line before the environment before the file", () => {
  const temp = tempFolder()
  writeFileSync(temp.file, JSON.stringify({ port: 9001, token: "a-token-of-sixteen-or-more" }))
  assert.equal(createSettings({ file: temp.file, env: {}, openCodeFile: null })().port, 9001)
  assert.equal(createSettings({ file: temp.file, env: { SITEJANITOR_BRIDGE_PORT: "9002" }, openCodeFile: null })().port, 9002)
  assert.equal(createSettings({ file: temp.file, port: 9003, env: { SITEJANITOR_BRIDGE_PORT: "9002" }, openCodeFile: null })().port, 9003)
  // A port a program may not take is not one.
  assert.equal(createSettings({ file: temp.file, env: { SITEJANITOR_BRIDGE_PORT: "80" }, openCodeFile: null })().port, 9001)
  temp.remove()
})

test("clicking and JavaScript are allowed unless the file says false", () => {
  const temp = tempFolder()
  const load = createSettings({ file: temp.file, env: {}, openCodeFile: null })
  assert.equal(load().allowActing, true)
  assert.equal(load().allowJavaScript, true)
  const stored = JSON.parse(readFileSync(temp.file, "utf8"))
  writeFileSync(temp.file, JSON.stringify({ ...stored, allowActing: false, allowJavaScript: "no" }))
  assert.equal(load().allowActing, false)
  // Nothing else than false counts.
  assert.equal(load().allowJavaScript, true)
  temp.remove()
})

test("a settings file that is not JSON lets nobody in and says so", () => {
  const temp = tempFolder()
  writeFileSync(temp.file, "{ not json")
  const settings = createSettings({ file: temp.file, env: {}, openCodeFile: null })()
  assert.equal(settings.token, "")
  assert.match(settings.problem, /not valid JSON/)
  assert.equal(readFileSync(temp.file, "utf8"), "{ not json")
  temp.remove()
})

test("listening, and disconnected while no add-in is there", async (context) => {
  const t = await startBridge(context)
  const status = t.bridge.status()
  assert.equal(status.state, "disconnected")
  assert.equal(status.listening, true)
  assert.equal(status.port, t.port)
  const text = said(t.bridge)
  assert.match(text, /^disconnected: /)
  assert.ok(text.includes(`127.0.0.1:${t.port}`))
  assert.ok(text.includes(t.file))
  assert.ok(!text.includes(t.token()))
  await t.stop()
})

test("a request while nothing is connected fails at once", async (context) => {
  const t = await startBridge(context)
  await assert.rejects(t.bridge.request("status"), (error) => error instanceof BridgeError && error.code === "NOT_CONNECTED" && /sitejanitor_status/.test(error.message))
  await t.stop()
})

test("a plain web request is not served", async (context) => {
  const t = await startBridge(context)
  const status = await new Promise((resolve, reject) => {
    httpRequest({ host: "127.0.0.1", port: t.port, path: "/" }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
      .on("error", reject)
      .end()
  })
  assert.equal(status, 426)
  await t.stop()
})

test("a connection that is not a browser extension is refused", async (context) => {
  const t = await startBridge(context)
  for (const origin of ["https://example.com", "http://127.0.0.1:3000", undefined]) {
    await assert.rejects(connect(`ws://127.0.0.1:${t.port}/`, { origin }), (error) => error.status === 403)
  }
  assert.equal(t.bridge.status().state, "disconnected")
  assert.match(said(t.bridge), /did not come from a browser add-in/)
  await t.stop()
})

test("the right token is welcomed: connected", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, t.token())
  assert.deepEqual(await a.next(), { type: "welcome" })
  assert.equal(t.bridge.status().state, "connected")
  assert.match(said(t.bridge), /^connected: the SiteJanitor add-in in Firefox is connected/)
  await t.stop()
})

test("Chrome is welcomed as Firefox is", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, t.token(), { origin: CHROME, browser: "chrome" })
  assert.deepEqual(await a.next(), { type: "welcome" })
  assert.match(said(t.bridge), /add-in in Chrome is connected/)
  await t.stop()
})

test("a request is sent and its answer comes back", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, t.token(), { answer: (request) => ({ ok: true, result: { action: request.action, args: request.args } }) })
  await a.next()
  const result = await t.bridge.request("read", { tabId: 7 })
  assert.deepEqual(result, { action: "read", args: { tabId: 7 } })
  const sent = a.got.find((message) => message.type === "request")
  assert.equal(sent.timeoutMs, 30_000)
  assert.equal(typeof sent.id, "string")
  await t.stop()
})

test("an error from the add-in comes back with its code", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, t.token(), { answer: () => ({ ok: false, error: { code: "NEEDS_USER", message: "A check for robots is in the way." } }) })
  await a.next()
  await assert.rejects(t.bridge.request("search", { query: "x" }), (error) => error instanceof BridgeError && error.code === "NEEDS_USER" && error.message === "A check for robots is in the way.")
  await t.stop()
})

test("a keepalive from the add-in is taken without an answer", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, t.token())
  await a.next()
  a.send({ type: "ping" })
  await sleep(50)
  assert.equal(a.got.length, 1)
  assert.equal(t.bridge.status().state, "connected")
  await t.stop()
})

test("cancelling the tool call tells the add-in to stop", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, t.token())
  await a.next()
  const stop = new AbortController()
  const asked = t.bridge.request("read", { tabId: 1 }, { signal: stop.signal })
  const sent = await a.next()
  assert.equal(sent.type, "request")
  stop.abort()
  await assert.rejects(asked, (error) => error.code === "CANCELLED")
  assert.deepEqual(await a.next(), { type: "cancel", id: sent.id })
  assert.equal(t.bridge.status().waiting, 0)
  await t.stop()
})

test("a request that is not answered in time fails with TIMEOUT", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, t.token())
  await a.next()
  await assert.rejects(t.bridge.request("read", { tabId: 1 }, { timeoutMs: 1000 }), (error) => error.code === "TIMEOUT" && /within 1 seconds/.test(error.message))
  // The add-in is told to stop too.
  await until(() => a.got.some((message) => message.type === "cancel"))
  await t.stop()
})

test("a second browser is turned away while one is connected", async (context) => {
  const t = await startBridge(context)
  const first = await addon(t.port, t.token())
  await first.next()
  const second = await addon(t.port, t.token(), { origin: CHROME, browser: "chrome" })
  const turned = await second.next()
  assert.equal(turned.type, "rejected")
  assert.equal(turned.code, "BUSY")
  assert.equal((await second.closed).code, 4409)
  assert.equal(t.bridge.status().state, "connected")
  assert.match(said(t.bridge), /A second browser \(Chrome\) tried to connect/)
  await t.stop()
})

test("when the browser closes, waiting requests fail at once", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, t.token())
  await a.next()
  const asked = t.bridge.request("read", { tabId: 1 })
  await a.next()
  const began = Date.now()
  a.line.terminate()
  await assert.rejects(asked, (error) => error.code === "DISCONNECTED")
  assert.ok(Date.now() - began < 1000)
  assert.equal(t.bridge.status().state, "disconnected")
  assert.match(said(t.bridge), /was connected until/)
  await t.stop()
})

test("the browser is opened again: connected again", async (context) => {
  const t = await startBridge(context)
  const first = await addon(t.port, t.token())
  await first.next()
  first.line.close()
  await until(() => t.bridge.status().state === "disconnected")
  const again = await addon(t.port, t.token())
  assert.deepEqual(await again.next(), { type: "welcome" })
  assert.equal(t.bridge.status().state, "connected")
  await t.stop()
})

test("a wrong token is turned away: wrong token", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, "wrong-token-0123456789-wrong-token")
  const turned = await a.next()
  assert.equal(turned.type, "rejected")
  assert.equal(turned.code, "BAD_TOKEN")
  assert.equal((await a.closed).code, 4401)
  assert.equal(t.bridge.status().state, "wrong-token")
  const text = said(t.bridge)
  assert.match(text, /^wrong token: /)
  assert.ok(text.includes(t.file))
  assert.ok(!text.includes(t.token()))
  // Nothing of the token in what the server writes down either.
  assert.ok(!t.logs.join("\n").includes(t.token()))
  assert.ok(!t.logs.join("\n").includes("wrong-token-0123456789"))
  await t.stop()
})

test("another version of the messages is turned away", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, t.token(), { version: 2 })
  const turned = await a.next()
  assert.equal(turned.code, "BAD_VERSION")
  assert.equal((await a.closed).code, 4400)
  assert.equal(t.bridge.status().state, "disconnected")
  assert.match(said(t.bridge), /another version of the messages/)
  await t.stop()
})

test("a token changed in the file counts from the next connection on", async (context) => {
  const t = await startBridge(context)
  const old = t.token()
  const stored = JSON.parse(readFileSync(t.file, "utf8"))
  writeFileSync(t.file, JSON.stringify({ ...stored, token: "a-token-pasted-from-the-add-in-0123" }))
  const withOld = await addon(t.port, old)
  assert.equal((await withOld.next()).code, "BAD_TOKEN")
  const withNew = await addon(t.port, "a-token-pasted-from-the-add-in-0123")
  assert.deepEqual(await withNew.next(), { type: "welcome" })
  await t.stop()
})

test("a token that is too short lets nobody in, and is not replaced", async (context) => {
  const t = await startBridge(context)
  const stored = JSON.parse(readFileSync(t.file, "utf8"))
  writeFileSync(t.file, JSON.stringify({ ...stored, token: "short" }))
  const a = await addon(t.port, "short")
  const turned = await a.next()
  assert.equal(turned.code, "NO_TOKEN")
  assert.equal(JSON.parse(readFileSync(t.file, "utf8")).token, "short")
  assert.match(said(t.bridge), /too short or has spaces/)
  await t.stop()
})

test("a port held by another program is reported, not thrown, and taken once it is free", async () => {
  const temp = tempFolder()
  const port = await freePort()
  const other = createWebSocketServer({ host: "127.0.0.1", connection() {} })
  assert.equal((await other.listen(port)).ok, true)

  const bridge = createBridge({ loadSettings: createSettings({ file: temp.file, port, env: {}, openCodeFile: null }), log() {} })
  await bridge.start()
  assert.equal(bridge.status().state, "not-listening")
  assert.match(describeStatus(bridge.status()), /^not listening: Port \d+ on 127\.0\.0\.1 is in use/)

  await other.close()
  await bridge.refresh()
  assert.equal(bridge.status().state, "disconnected")
  await bridge.stop()
  temp.remove()
})

test("a port changed in the file is followed at the next look at the status", async () => {
  const temp = tempFolder()
  const first = await freePort()
  writeFileSync(temp.file, JSON.stringify({ port: first, token: "a-token-of-sixteen-or-more" }))
  const bridge = createBridge({ loadSettings: createSettings({ file: temp.file, env: {}, openCodeFile: null }), log() {} })
  await bridge.start()
  assert.equal(bridge.status().port, first)
  const a = await addon(first, "a-token-of-sixteen-or-more")
  await a.next()

  const second = await freePort()
  writeFileSync(temp.file, JSON.stringify({ port: second, token: "a-token-of-sixteen-or-more" }))
  await bridge.refresh()
  assert.equal(bridge.status().port, second)
  assert.equal(bridge.status().state, "disconnected")
  // The line on the old port is gone with it.
  assert.equal((await a.closed).code, 1006)
  const b = await addon(second, "a-token-of-sixteen-or-more")
  assert.deepEqual(await b.next(), { type: "welcome" })
  await bridge.stop()
  temp.remove()
})

test("stopping releases the port and fails what waits", async (context) => {
  const t = await startBridge(context)
  const a = await addon(t.port, t.token())
  await a.next()
  const asked = t.bridge.request("read", { tabId: 1 })
  await a.next()
  const failing = assert.rejects(asked, (error) => error.code === "DISCONNECTED")
  await t.bridge.stop()
  await failing
  const other = createWebSocketServer({ host: "127.0.0.1", connection() {} })
  assert.equal((await other.listen(t.port)).ok, true)
  await other.close()
  assert.ok(existsSync(t.file))
  await t.stop()
})
