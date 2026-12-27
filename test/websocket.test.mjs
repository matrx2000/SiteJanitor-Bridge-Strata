/**
 * The WebSocket server by itself: the handshake, messages whole and in pieces, ping, closing, and what
 * it does with a line that breaks the rules.
 */
import assert from "node:assert/strict"
import { request } from "node:http"
import { test } from "node:test"
import { connect, createWebSocketServer, encodeFrame, FrameReader } from "../src/websocket.mjs"
import { sleep, until } from "./helpers.mjs"

/** A server that gives back every message with "echo: " in front, and keeps what it saw. */
async function echoServer(options = {}) {
  const seen = { lines: [], closed: [] }
  const server = createWebSocketServer({
    host: "127.0.0.1",
    ...options,
    connection(line) {
      seen.lines.push(line)
      line.on("message", (text) => line.send(`echo: ${text}`))
      line.on("close", (code, reason) => seen.closed.push({ code, reason }))
    },
  })
  const listening = await server.listen(0)
  assert.equal(listening.ok, true)
  return { server, seen, port: listening.port, url: `ws://127.0.0.1:${listening.port}/` }
}

const nextMessage = (line) => new Promise((resolve) => line.once("message", resolve))
const closing = (line) => new Promise((resolve) => line.once("close", (code, reason) => resolve({ code, reason })))

test("a line is opened and text goes both ways", async () => {
  const { server, url } = await echoServer()
  const line = await connect(url)
  line.send("hello, ünïcödé")
  assert.equal(await nextMessage(line), "echo: hello, ünïcödé")
  line.close()
  await server.close()
})

test("a message in several frames arrives as one", async () => {
  const { server, url } = await echoServer()
  const line = await connect(url)
  line.sendInPieces("one two three four five", 4)
  assert.equal(await nextMessage(line), "echo: one two three four five")
  line.close()
  await server.close()
})

test("a long message, as a screenshot is, arrives whole", async () => {
  const { server, url } = await echoServer()
  const line = await connect(url)
  const long = "x".repeat(3 * 1024 * 1024) + "end"
  line.send(long)
  const back = await nextMessage(line)
  assert.equal(back.length, long.length + 6)
  assert.ok(back.endsWith("xend"))
  line.close()
  await server.close()
})

test("bytes that come one at a time are put together", () => {
  const texts = []
  const reader = new FrameReader({ expectMasked: true, text: (text) => texts.push(text), close() {}, violation: (code, why) => assert.fail(`${code} ${why}`) })
  const frames = Buffer.concat([
    encodeFrame(1, Buffer.from("first"), Buffer.from([1, 2, 3, 4])),
    encodeFrame(1, Buffer.from("y".repeat(300)), Buffer.from([9, 8, 7, 6])),
    encodeFrame(1, Buffer.from("z".repeat(70_000)), Buffer.from([5, 5, 5, 5])),
  ])
  for (let at = 0; at < 400; at++) reader.push(frames.subarray(at, at + 1))
  reader.push(frames.subarray(400))
  assert.deepEqual(texts.map((text) => text.length), [5, 300, 70_000])
  assert.equal(texts[0], "first")
})

test("a ping is answered with a pong", async () => {
  const { server, url } = await echoServer()
  const line = await connect(url)
  const pong = new Promise((resolve) => line.once("pong", resolve))
  line.ping()
  await pong
  line.close()
  await server.close()
})

test("closing carries its code and its reason to the other side", async () => {
  const { server, seen, url } = await echoServer()
  const line = await connect(url)
  await until(() => seen.lines.length)
  const closed = closing(line)
  seen.lines[0].close(4401, "wrong-token")
  assert.deepEqual(await closed, { code: 4401, reason: "wrong-token" })
  await server.close()
})

test("the server learns of a client that closes, with its code", async () => {
  const { server, seen, url } = await echoServer()
  const line = await connect(url)
  line.close(1000, "done")
  await until(() => seen.closed.length)
  assert.equal(seen.closed[0].code, 1000)
  await server.close()
})

test("a client that does not mask its frames is let go", async () => {
  const { server, url } = await echoServer()
  const line = await connect(url)
  const closed = closing(line)
  line.sendRaw(encodeFrame(1, Buffer.from("not masked")))
  assert.equal((await closed).code, 1002)
  await server.close()
})

test("a message that is too big is refused before it is read", async () => {
  const { server, url } = await echoServer({ maxPayload: 1000 })
  const line = await connect(url)
  const closed = closing(line)
  line.send("x".repeat(5000))
  assert.equal((await closed).code, 1009)
  await server.close()
})

test("text that is not UTF-8 closes the line", async () => {
  const { server, url } = await echoServer()
  const line = await connect(url)
  const closed = closing(line)
  line.sendRaw(encodeFrame(1, Buffer.from([0xff, 0xfe, 0xfd]), Buffer.from([1, 2, 3, 4])))
  assert.equal((await closed).code, 1007)
  await server.close()
})

test("a connection can be turned down before it is opened", async () => {
  const { server, seen, url } = await echoServer({ verify: (req) => (req.headers.origin === "https://example.com" ? { status: 403, statusText: "Forbidden", body: "Forbidden." } : null) })
  await assert.rejects(connect(url, { origin: "https://example.com" }), (error) => error.status === 403)
  assert.equal(seen.lines.length, 0)
  const line = await connect(url, { origin: "moz-extension://abc" })
  line.close()
  await server.close()
})

test("a plain web request is told that this is WebSocket only", async () => {
  const { server, port } = await echoServer()
  const status = await new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path: "/" }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
      .on("error", reject)
      .end()
  })
  assert.equal(status, 426)
  await server.close()
})

test("a port that is taken is an answer, not an error that is thrown", async () => {
  const { server, port } = await echoServer()
  const second = createWebSocketServer({ host: "127.0.0.1", connection() {} })
  const outcome = await second.listen(port)
  assert.equal(outcome.ok, false)
  assert.equal(outcome.code, "EADDRINUSE")
  await server.close()
  // Free again once the first has let go.
  const third = await second.listen(port)
  assert.equal(third.ok, true)
  await second.close()
})

test("closing the server drops the lines that are open", async () => {
  const { server, url } = await echoServer()
  const line = await connect(url)
  const closed = closing(line)
  await server.close()
  assert.equal((await closed).code, 1006)
  await sleep(10)
  assert.equal(line.send("anyone?"), false)
})

test("Node's own WebSocket client, which is not this project's, talks to the server", { skip: typeof WebSocket === "undefined" && "this Node has no WebSocket client built in" }, async () => {
  const { server, seen, url } = await echoServer()
  const socket = new WebSocket(url)
  const messages = []
  socket.addEventListener("message", (event) => messages.push(event.data))
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve)
    socket.addEventListener("error", () => reject(new Error("the line did not open")))
  })
  socket.send("from another client")
  const long = "ä".repeat(200_000)
  socket.send(long)
  await until(() => messages.length === 2)
  assert.equal(messages[0], "echo: from another client")
  assert.equal(messages[1], `echo: ${long}`)
  // The server closes with a code of its own, as it does for a wrong token.
  const closed = new Promise((resolve) => socket.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason })))
  seen.lines[0].close(4401, "wrong-token")
  assert.deepEqual(await closed, { code: 4401, reason: "wrong-token" })
  await server.close()
})
