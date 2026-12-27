/**
 * A small WebSocket server (RFC 6455) on Node's own HTTP server, and a client to match.
 *
 * Node has no WebSocket server built in, and this project has no dependencies, so the part of the
 * protocol the add-in needs is written out here: the opening handshake, text messages (also in several
 * frames), ping and pong, and closing with a code. Nothing is compressed: the server does not answer the
 * browser's offer of permessage-deflate, which switches it off.
 *
 * The client is for the tests and the stand-in for the add-in (tools/standin-addon.mjs): unlike Node's
 * built-in WebSocket it can name its own Origin, which is what the server tells an add-in by.
 */
import { createHash, randomBytes } from "node:crypto"
import { EventEmitter } from "node:events"
import { createServer, request as httpRequest } from "node:http"

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
const OP = Object.freeze({ continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 })

/** Room for a screenshot. */
export const MAX_PAYLOAD = 32 * 1024 * 1024
/** How long a closed line is given to go away by itself. */
const CLOSE_GRACE_MS = 2_000

const acceptKey = (key) => createHash("sha1").update(key + GUID).digest("base64")

/**
 * One frame, whole (FIN set). A client's frames are masked, a server's are not.
 * @param {number} opcode
 * @param {Buffer} payload
 * @param {Buffer} [mask] Four bytes: the frame is masked with them.
 */
export function encodeFrame(opcode, payload, mask, fin = true) {
  const length = payload.length
  const head = length < 126 ? 2 : length < 65536 ? 4 : 10
  const frame = Buffer.allocUnsafe(head + (mask ? 4 : 0) + length)
  frame[0] = (fin ? 0x80 : 0) | opcode
  if (length < 126) frame[1] = length
  else if (length < 65536) {
    frame[1] = 126
    frame.writeUInt16BE(length, 2)
  } else {
    frame[1] = 127
    frame.writeBigUInt64BE(BigInt(length), 2)
  }
  if (!mask) {
    payload.copy(frame, head)
    return frame
  }
  frame[1] |= 0x80
  mask.copy(frame, head)
  const body = head + 4
  for (let i = 0; i < length; i++) frame[body + i] = payload[i] ^ mask[i & 3]
  return frame
}

/** The payload of a close frame: the code, and why in a few words. */
function closePayload(code, reason) {
  if (!code || code === 1005 || code === 1006) return Buffer.alloc(0)
  const why = Buffer.from(String(reason ?? ""), "utf8").subarray(0, 123)
  const payload = Buffer.allocUnsafe(2 + why.length)
  payload.writeUInt16BE(code, 0)
  why.copy(payload, 2)
  return payload
}

/**
 * Turns the bytes of a line into messages. Bytes come in pieces of any size; a message may be spread
 * over several frames, with ping, pong and close frames in between.
 */
export class FrameReader {
  #chunks = []
  #size = 0
  /** The frame whose head has been read and whose payload is waited for. */
  #frame = null
  /** The message that is being put together. */
  #parts = []
  #partsSize = 0
  #kind = 0
  #dead = false
  #decoder = new TextDecoder("utf-8", { fatal: true })
  #hooks

  /**
   * @param {{ expectMasked: boolean, maxPayload?: number, text(text: string): void, ping?(payload: Buffer): void,
   *   pong?(payload: Buffer): void, close(code: number, reason: string): void, violation(code: number, reason: string): void }} hooks
   */
  constructor(hooks) {
    this.#hooks = { maxPayload: MAX_PAYLOAD, ...hooks }
  }

  /** @param {Buffer} chunk */
  push(chunk) {
    if (this.#dead || !chunk.length) return
    this.#chunks.push(chunk)
    this.#size += chunk.length
    while (!this.#dead && this.#step()) {
      // One frame at a time, for as long as there are whole ones.
    }
  }

  /** The next n bytes, taken off the front. Every byte is copied once at most. */
  #take(n) {
    if (n === 0) return Buffer.alloc(0)
    const first = this.#chunks[0]
    this.#size -= n
    if (first.length === n) {
      this.#chunks.shift()
      return first
    }
    if (first.length > n) {
      this.#chunks[0] = first.subarray(n)
      return first.subarray(0, n)
    }
    const out = Buffer.allocUnsafe(n)
    let filled = 0
    while (filled < n) {
      const chunk = this.#chunks[0]
      const want = Math.min(chunk.length, n - filled)
      chunk.copy(out, filled, 0, want)
      filled += want
      if (want === chunk.length) this.#chunks.shift()
      else this.#chunks[0] = chunk.subarray(want)
    }
    return out
  }

  #fail(code, reason) {
    this.#dead = true
    this.#hooks.violation(code, reason)
    return false
  }

  /** Reads one frame if all of it is there. False: wait for more bytes. */
  #step() {
    if (!this.#frame) {
      if (this.#size < 2) return false
      // The first two bytes say how long the head is.
      if (this.#chunks[0].length < 2) this.#chunks.splice(0, 2, Buffer.concat([this.#chunks[0], this.#chunks[1]]))
      const b0 = this.#chunks[0][0]
      const b1 = this.#chunks[0][1]
      const masked = (b1 & 0x80) !== 0
      const short = b1 & 0x7f
      const headLength = 2 + (short === 126 ? 2 : short === 127 ? 8 : 0) + (masked ? 4 : 0)
      if (this.#size < headLength) return false
      const head = this.#take(headLength)
      if (b0 & 0x70) return this.#fail(1002, "reserved bits set")
      if (masked !== this.#hooks.expectMasked) return this.#fail(1002, masked ? "a masked frame from the server" : "an unmasked frame from the client")
      let length = short
      if (short === 126) length = head.readUInt16BE(2)
      else if (short === 127) {
        const long = head.readBigUInt64BE(2)
        if (long > BigInt(this.#hooks.maxPayload)) return this.#fail(1009, "message too big")
        length = Number(long)
      }
      if (length > this.#hooks.maxPayload) return this.#fail(1009, "message too big")
      this.#frame = { fin: (b0 & 0x80) !== 0, opcode: b0 & 0x0f, length, mask: masked ? head.subarray(headLength - 4) : null }
    }

    const frame = this.#frame
    if (this.#size < frame.length) return false
    const payload = this.#take(frame.length)
    this.#frame = null
    if (frame.mask) for (let i = 0; i < payload.length; i++) payload[i] ^= frame.mask[i & 3]
    return this.#handle(frame, payload)
  }

  #handle(frame, payload) {
    const { fin, opcode } = frame
    if (opcode >= 8) {
      if (!fin || payload.length > 125) return this.#fail(1002, "a control frame in pieces or too long")
      if (opcode === OP.close) {
        this.#dead = true
        this.#hooks.close(payload.length >= 2 ? payload.readUInt16BE(0) : 1005, payload.subarray(2).toString("utf8"))
        return false
      }
      if (opcode === OP.ping) this.#hooks.ping?.(payload)
      else if (opcode === OP.pong) this.#hooks.pong?.(payload)
      else return this.#fail(1002, "unknown kind of frame")
      return true
    }

    if (opcode === OP.continuation) {
      if (!this.#kind) return this.#fail(1002, "the rest of a message that never began")
    } else if (opcode === OP.text || opcode === OP.binary) {
      if (this.#kind) return this.#fail(1002, "a new message inside another")
      this.#kind = opcode
    } else return this.#fail(1002, "unknown kind of frame")

    this.#parts.push(payload)
    this.#partsSize += payload.length
    if (this.#partsSize > this.#hooks.maxPayload) return this.#fail(1009, "message too big")
    if (!fin) return true

    const whole = this.#parts.length === 1 ? this.#parts[0] : Buffer.concat(this.#parts, this.#partsSize)
    const kind = this.#kind
    this.#parts = []
    this.#partsSize = 0
    this.#kind = 0
    // Only text is spoken here. A binary message is let go by.
    if (kind !== OP.text) return true
    let text
    try {
      text = this.#decoder.decode(whole)
    } catch {
      return this.#fail(1007, "text that is not UTF-8")
    }
    this.#hooks.text(text)
    return true
  }
}

/**
 * One end of an open line: what the server holds for each client, and what the client is.
 * Events: "message" (text), "close" (code, reason), "pong".
 */
export class Line extends EventEmitter {
  /** Free for whoever uses the line: the server's caller keeps what it knows of the client here. */
  data = {}
  #socket
  #masks
  #closing = false
  #gone = false
  #peerCode = null
  #peerReason = ""

  /**
   * @param {import("node:net").Socket} socket
   * @param {{ client: boolean, maxPayload?: number, head?: Buffer }} options
   */
  constructor(socket, options) {
    super()
    this.#socket = socket
    this.#masks = options.client
    const reader = new FrameReader({
      expectMasked: !options.client,
      maxPayload: options.maxPayload ?? MAX_PAYLOAD,
      text: (text) => this.emit("message", text),
      ping: (payload) => this.#write(OP.pong, payload),
      pong: () => this.emit("pong"),
      close: (code, reason) => {
        this.#peerCode = code
        this.#peerReason = reason
        // Answer in kind, then let the line go.
        this.close(code === 1005 ? 1000 : code, "")
      },
      violation: (code, reason) => this.close(code, reason),
    })
    socket.setNoDelay(true)
    socket.on("data", (chunk) => reader.push(chunk))
    socket.on("error", () => {
      // "close" follows and says the rest.
    })
    // The other end is gone without a closing frame (the browser was shut, the program ended). Node's HTTP
    // server keeps such a line half open unless it is told otherwise: nothing more can come, so let it go.
    socket.on("end", () => socket.destroy())
    socket.on("close", () => {
      if (this.#gone) return
      this.#gone = true
      this.emit("close", this.#peerCode ?? 1006, this.#peerReason)
    })
    if (options.head?.length) reader.push(options.head)
  }

  get open() {
    return !this.#closing && !this.#gone
  }

  #write(opcode, payload, fin = true) {
    if (this.#gone || this.#socket.destroyed) return false
    try {
      this.#socket.write(encodeFrame(opcode, payload, this.#masks ? randomBytes(4) : undefined, fin))
      return true
    } catch {
      return false
    }
  }

  /** Sends a text message. False: the line is closed or closing, and nothing was sent. */
  send(text) {
    if (!this.open) return false
    return this.#write(OP.text, Buffer.from(String(text), "utf8"))
  }

  /** Sends a text message in several frames (for the tests: a browser may do that with a long message). */
  sendInPieces(text, pieces = 2) {
    if (!this.open) return false
    const whole = Buffer.from(String(text), "utf8")
    const size = Math.max(1, Math.ceil(whole.length / pieces))
    let at = 0
    do {
      const end = Math.min(whole.length, at + size)
      if (!this.#write(at === 0 ? OP.text : OP.continuation, whole.subarray(at, end), end >= whole.length)) return false
      at = end
    } while (at < whole.length)
    return true
  }

  ping() {
    return this.open && this.#write(OP.ping, Buffer.alloc(0))
  }

  /** Bytes as they are, for the tests: a frame this end would never send. */
  sendRaw(bytes) {
    if (this.#gone || this.#socket.destroyed) return false
    this.#socket.write(bytes)
    return true
  }

  /** Closes the line with a code and a few words. */
  close(code = 1000, reason = "") {
    if (this.#closing || this.#gone) return
    this.#write(OP.close, closePayload(code, reason))
    this.#closing = true
    this.#socket.end()
    setTimeout(() => this.#socket.destroy(), CLOSE_GRACE_MS).unref()
  }

  /** Drops the line without a word. */
  terminate() {
    this.#socket.destroy()
  }
}

function refuseUpgrade(socket, status, statusText, body) {
  const text = `${body}\n`
  try {
    socket.end(`HTTP/1.1 ${status} ${statusText}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`)
  } catch {
    // Gone already.
  }
  setTimeout(() => socket.destroy(), CLOSE_GRACE_MS).unref()
}

/**
 * A WebSocket server on one host.
 *
 * @param {{
 *   host: string,
 *   maxPayload?: number,
 *   verify?(req: import("node:http").IncomingMessage): { status: number, statusText: string, body: string } | null,
 *   connection(line: Line, req: import("node:http").IncomingMessage): void,
 * }} options `verify` may turn a connection down before it is opened. `connection` gets every opened line.
 */
export function createWebSocketServer(options) {
  const sockets = new Set()
  const http = createServer((req, res) => {
    res.writeHead(426, { upgrade: "websocket", "content-type": "text/plain; charset=utf-8" })
    res.end("SiteJanitor Bridge: WebSocket only.\n")
  })
  http.on("connection", (socket) => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
  })
  http.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {
      // The other side went away in the middle of it.
    })
    const key = String(req.headers["sec-websocket-key"] ?? "")
    const fine =
      req.method === "GET" &&
      String(req.headers.upgrade ?? "").toLowerCase() === "websocket" &&
      /^[A-Za-z0-9+/]{22}==$/.test(key) &&
      String(req.headers["sec-websocket-version"] ?? "") === "13"
    if (!fine) return refuseUpgrade(socket, 400, "Bad Request", "Bad request.")
    const turnedDown = options.verify?.(req)
    if (turnedDown) return refuseUpgrade(socket, turnedDown.status, turnedDown.statusText, turnedDown.body)
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`)
    options.connection(new Line(socket, { client: false, maxPayload: options.maxPayload, head }), req)
  })

  return {
    /**
     * Starts to listen. Never rejects: a port that cannot be had is an answer.
     * @param {number} port 0 for any free port.
     * @returns {Promise<{ ok: true, port: number } | { ok: false, code: string, message: string }>}
     */
    listen(port) {
      return new Promise((resolve) => {
        const failed = (error) => resolve({ ok: false, code: String(error?.code ?? ""), message: String(error?.message ?? error) })
        http.once("error", failed)
        http.listen({ port, host: options.host, exclusive: true }, () => {
          http.off("error", failed)
          // Whatever goes wrong later must not end the program.
          http.on("error", () => {})
          resolve({ ok: true, port: http.address().port })
        })
      })
    },
    /** Stops listening and drops every line. */
    close() {
      return new Promise((resolve) => {
        for (const socket of sockets) socket.destroy()
        if (!http.listening) return resolve()
        http.close(() => resolve())
      })
    },
  }
}

/**
 * Opens a line to a WebSocket server. Rejects with an error whose `status` is the HTTP status when the
 * server answers the handshake with something else than 101.
 * @param {string} url ws://host:port/
 * @param {{ origin?: string }} [options]
 * @returns {Promise<Line>}
 */
export function connect(url, options = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const key = randomBytes(16).toString("base64")
    const req = httpRequest({
      host: target.hostname,
      port: Number(target.port) || 80,
      path: `${target.pathname}${target.search}`,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Key": key,
        "Sec-WebSocket-Version": "13",
        ...(options.origin ? { Origin: options.origin } : {}),
      },
    })
    req.on("error", reject)
    req.on("response", (res) => {
      res.resume()
      reject(Object.assign(new Error(`The server answered the handshake with ${res.statusCode}.`), { status: res.statusCode }))
    })
    req.on("upgrade", (res, socket, head) => {
      if (res.headers["sec-websocket-accept"] !== acceptKey(key)) {
        socket.destroy()
        return reject(new Error("The server's answer to the handshake does not fit the key."))
      }
      resolve(new Line(socket, { client: true, head }))
    })
    req.end()
  })
}
