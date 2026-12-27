#!/usr/bin/env node
/**
 * SiteJanitor Bridge for Strata: a tool server (Model Context Protocol, over stdio).
 *
 * Lets the model that runs in Strata's assistant use the user's real browser through the SiteJanitor add-in:
 *
 *   model in Strata <-> Strata's assistant <-> this tool server <-> WebSocket (127.0.0.1) <-> add-in <-> web page
 *
 * The model makes every decision. The add-in only carries out what it is sent and answers. There is no
 * hosted service and no second model, and the server has no dependencies: Node alone runs it.
 *
 * What the server gives the model:
 *   - the tools sitejanitor_status, _search, _open, _read, _elements, _act, _extract, _run_js, _snapshot, _show,
 *     _close and _research (src/tools.mjs);
 *   - instructions that go into the model's system prompt, so that it takes the user's browser for the web.
 *
 * Strata starts it: Settings, Tools, "Your own tools", a tool server with the program `node` and this file
 * as its one extra setting. Strata asks the user before each call in its Manual mode.
 *
 *   node server.mjs [--port <n>] [--config <file>]
 *
 * Settings: ~/.config/sitejanitor-bridge/strata.json (port, token, allowActing, allowJavaScript; made on
 * first start). Any other program that speaks the Model Context Protocol over stdio can start it the same way.
 */
import { main } from "./src/app.mjs"

await main(process.argv.slice(2))
