/**
 * The port, the token and what the model may do, kept in one file outside every project, so the token
 * cannot end up in Git:
 *   ~/.config/sitejanitor-bridge/strata.json    { "port": 8766, "token": "...", "allowActing": true, "allowJavaScript": true }
 *
 * The token is made once, the first time the server starts. The user copies it from this file into the
 * add-in's "OpenCode mode" settings (or puts the add-in's token here). It is never logged, never part of
 * an address, and never given to the model.
 *
 * When the OpenCode plugin of SiteJanitor Bridge is set up on the same computer, its token is taken over on
 * that first start: the add-in holds one token, and then only its port has to change to go from one to the other.
 *
 * The port: --port on the command line, else the environment variable SITEJANITOR_BRIDGE_PORT, else the file.
 * The file: --config on the command line, else SITEJANITOR_BRIDGE_CONFIG, else the path above.
 */
import { randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { DEFAULT_PORT } from "./protocol.mjs"

/**
 * @typedef {object} Settings
 * @property {number} port
 * @property {string} token           Empty when there is none that can be used: then nobody is let in.
 * @property {boolean} allowActing     false: clicking, typing and keys are refused, whatever the mode of the chat.
 * @property {boolean} allowJavaScript false: running JavaScript in a page is refused, whatever the mode of the chat.
 * @property {string} file             Where they are kept.
 * @property {string} [problem]        What is wrong with them, in words for the user.
 */

/** A token somebody could not guess, without spaces. */
const MIN_TOKEN = 16
const usableToken = (value) => typeof value === "string" && value.length >= MIN_TOKEN && !/\s/.test(value)

/** Ports a program may listen on without special rights. */
export const validPort = (value) => typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65535

export const defaultSettingsFile = () => join(homedir(), ".config", "sitejanitor-bridge", "strata.json")
/** The settings file of the OpenCode plugin, whose token is taken over when this server has none yet. */
export const openCodeSettingsFile = () => join(homedir(), ".config", "opencode", "sitejanitor-bridge.json")

/** 32 random bytes, written with letters, digits, - and _. */
const newToken = () => randomBytes(32).toString("base64url")

/** The JSON object in a file, null when there is no such file, and "unreadable" when it is there and is no JSON object. */
function readObject(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"))
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : "unreadable"
  } catch (error) {
    return error?.code === "ENOENT" ? null : "unreadable"
  }
}

function write(file, port, token, shared) {
  mkdirSync(dirname(file), { recursive: true })
  const body = {
    about:
      "SiteJanitor Bridge for Strata (a tool server). Put this port and token into the SiteJanitor add-in: Settings, OpenCode mode. Keep the token to yourself." +
      (shared ? " The token is the one of the OpenCode plugin of SiteJanitor Bridge, so only the port differs." : ""),
    port,
    token,
    allowActing: true,
    allowJavaScript: true,
  }
  writeFileSync(file, JSON.stringify(body, null, 2) + "\n", { mode: 0o600 })
}

/**
 * Where the settings are and what overrides them. Everything is optional.
 * @param {{ file?: string, port?: number, env?: Record<string, string | undefined>, openCodeFile?: string | null }} [options]
 *   `openCodeFile: null` takes no token over (the tests).
 * @returns {() => Settings} The settings as they are now. Read afresh every time: the user may have changed the file.
 */
export function createSettings(options = {}) {
  const env = options.env ?? process.env
  const file = options.file || env.SITEJANITOR_BRIDGE_CONFIG || defaultSettingsFile()
  const openCodeFile = options.openCodeFile === undefined ? openCodeSettingsFile() : options.openCodeFile

  return function loadSettings() {
    const read = readObject(file)
    const unreadable = read === "unreadable"
    const stored = read && !unreadable ? read : null

    const fromEnv = Number(env.SITEJANITOR_BRIDGE_PORT)
    const filePort = validPort(stored?.port) ? stored.port : DEFAULT_PORT
    const port = validPort(options.port) ? options.port : validPort(fromEnv) ? fromEnv : filePort
    // Allowed unless the file says false, and nothing else than false counts.
    const allowActing = stored?.allowActing !== false
    const allowJavaScript = stored?.allowJavaScript !== false
    const base = { port, allowActing, allowJavaScript, file }

    if (unreadable) return { ...base, token: "", problem: `The settings file ${file} is not valid JSON. Fix it, or delete it and a new one with a new token is made.` }

    const given = stored?.token
    if (usableToken(given)) return { ...base, token: given }
    if (typeof given === "string" && given.trim() !== "") {
      // Somebody wrote this token: it is not replaced behind their back.
      return { ...base, token: "", problem: `The token in ${file} is too short or has spaces in it: it needs at least ${MIN_TOKEN} characters. Nobody is let in until it is fixed.` }
    }

    // The first start. The add-in holds one token: when the OpenCode plugin has one already, it is used here too.
    const other = openCodeFile ? readObject(openCodeFile) : null
    const shared = other && other !== "unreadable" && usableToken(other.token) ? other.token : ""
    const token = shared || newToken()
    try {
      write(file, filePort, token, Boolean(shared))
    } catch (error) {
      return { ...base, token: "", problem: `The settings file ${file} could not be written (${error?.message ?? "unknown error"}), so there is no token.` }
    }
    return { ...base, token }
  }
}
