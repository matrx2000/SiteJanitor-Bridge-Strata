/**
 * The program behind server.mjs: reads the command line, starts the line to the browser and the tools,
 * and serves them over the Model Context Protocol. Kept apart from server.mjs so that the tests can take
 * its parts without starting it.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createBridge, describeStatus } from "./bridge.mjs"
import { createMcpServer } from "./mcp.mjs"
import { createSettings, validPort } from "./settings.mjs"
import { createTools, standingNote } from "./tools.mjs"

export const VERSION = "0.1.0"

const log = (text) => console.error(`[sitejanitor-bridge] ${text}`)

const USAGE = `SiteJanitor Bridge for Strata ${VERSION}: a tool server (Model Context Protocol over stdio).

  node server.mjs [--port <n>] [--config <file>]

  --port <n>       listen for the browser add-in on this port (1024 to 65535) instead of the settings file's
  --config <file>  another settings file than ~/.config/sitejanitor-bridge/strata.json
  --version        print the version
  --help           print this

It is meant to be started by Strata (Settings, Tools, Your own tools), not by hand: it waits for
messages on standard input.`

/** What the command line asks for. Throws on what it does not know. */
export function readArguments(args) {
  const asked = {}
  for (let at = 0; at < args.length; at++) {
    const [name, inline] = args[at].split(/=(.*)/s)
    const value = () => {
      const next = inline ?? args[++at]
      if (next === undefined || next === "") throw new Error(`${name} needs a value.`)
      return next
    }
    if (name === "--help" || name === "-h") asked.help = true
    else if (name === "--version") asked.version = true
    else if (name === "--config") asked.file = value()
    else if (name === "--port") {
      const port = Number(value())
      if (!validPort(port)) throw new Error("--port needs a number from 1024 to 65535.")
      asked.port = port
    } else throw new Error(`Unknown option: ${args[at]}`)
  }
  return asked
}

/**
 * A picture of a tab, as a tool result: the words, and the picture for a model that sees images.
 * The picture is also kept as a file (one for each tab, written over by the next), so that a model whose
 * tool results carry no pictures can still open it with its tool for reading images or files.
 */
export function pictured(answer) {
  const { tabId, mime } = answer.picture
  // Written again from its bytes: some callers take base64 in one spelling only.
  const bytes = Buffer.from(answer.picture.data, "base64")
  let saved = ""
  try {
    const folder = join(tmpdir(), "sitejanitor-bridge")
    mkdirSync(folder, { recursive: true })
    saved = join(folder, `tab-${tabId ?? "x"}.jpg`)
    writeFileSync(saved, bytes)
  } catch {
    saved = ""
  }
  const words = saved ? `${answer.text}\nThe picture is also in the file ${saved}: if you do not see it here, open that file with your tool for reading images or files.` : answer.text
  return { content: [{ type: "text", text: words }, { type: "image", data: bytes.toString("base64"), mimeType: mime }] }
}

/** What a tool's answer is as a result of tools/call. */
export function toResult(answer) {
  if (answer.picture) return pictured(answer)
  return { content: [{ type: "text", text: answer.text }], ...(answer.failed ? { isError: true } : {}) }
}

/** What tools/list says of a tool. */
export function toListing(tool) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.input,
    annotations: { title: tool.title, readOnlyHint: tool.looksOnly === true, openWorldHint: tool.name !== "sitejanitor_research" },
  }
}

export async function main(argv) {
  let asked
  try {
    asked = readArguments(argv)
  } catch (error) {
    console.error(`${error.message}\n\n${USAGE}`)
    process.exit(2)
  }
  if (asked.help) return void console.log(USAGE)
  if (asked.version) return void console.log(VERSION)

  const loadSettings = createSettings({ file: asked.file, port: asked.port })
  const bridge = createBridge({ loadSettings, log })
  const tools = createTools(
    bridge.request,
    async () => {
      // Try again when the port was taken before, and follow a port that was changed in the file.
      await bridge.refresh()
      const status = bridge.status()
      return { connected: status.state === "connected", text: describeStatus(status) }
    },
    { settings: loadSettings },
  )
  const byName = new Map(tools.map((tool) => [tool.name, tool]))

  const server = createMcpServer({
    name: "sitejanitor-bridge",
    version: VERSION,
    instructions: standingNote(),
    tools: () => tools.map(toListing),
    async call(name, args, signal) {
      const tool = byName.get(name)
      return tool ? toResult(await tool.run(args, signal)) : null
    },
    log,
  })

  // One thing that goes wrong must not take the browser's line down with it.
  process.on("uncaughtException", (error) => log(`unexpected: ${error?.stack ?? error}`))
  process.on("unhandledRejection", (error) => log(`unexpected: ${error?.stack ?? error}`))

  let leaving = false
  const leave = async () => {
    if (leaving) return
    leaving = true
    // Releases the port at once, for the tool server that is started after this one.
    await bridge.stop().catch(() => {})
    process.exit(0)
  }
  process.on("SIGINT", leave)
  process.on("SIGTERM", leave)

  await bridge.start()
  // The program that started the server closes its input to let it go.
  await server.serve(process.stdin, process.stdout)
  await leave()
}

