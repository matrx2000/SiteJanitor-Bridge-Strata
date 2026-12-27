<p align="center">
  <img src="assets/logo.svg" width="112" height="112" alt="The SiteJanitor Bridge logo: a suspension bridge">
</p>

<h1 align="center">SiteJanitor Bridge for Strata</h1>

<p align="center">
  <strong>A real browser for the model in Strata.</strong>
</p>

<p align="center">
  A tool server that lets the model in Strata's assistant search the web, read pages and operate them<br>
  in your own Firefox or Chrome, through the SiteJanitor add-in.
</p>

<p align="center">
  <a href="#install"><strong>Install</strong></a> &nbsp;·&nbsp;
  <a href="#how-it-fits-together"><strong>How it works</strong></a> &nbsp;·&nbsp;
  <a href="#tools"><strong>Tools</strong></a> &nbsp;·&nbsp;
  <a href="#being-asked-first"><strong>Being asked</strong></a> &nbsp;·&nbsp;
  <a href="#safety"><strong>Safety</strong></a> &nbsp;·&nbsp;
  <a href="#troubleshooting"><strong>Troubleshooting</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Strata-0.2.44-0d9488" alt="Checked with Strata 0.2.44">
  <img src="https://img.shields.io/badge/Firefox%20%C2%B7%20Chrome-through%20SiteJanitor-0d9488?logo=firefoxbrowser&logoColor=white" alt="Firefox and Chrome, through the SiteJanitor add-in">
  <img src="https://img.shields.io/badge/kind-MCP%20tool%20server-334155" alt="A Model Context Protocol tool server">
  <img src="https://img.shields.io/badge/listens%20on-127.0.0.1%20only-334155" alt="Listens on 127.0.0.1 only">
  <img src="https://img.shields.io/badge/dependencies-none-334155" alt="No dependencies">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-0d9488" alt="Licence: MIT"></a>
</p>

---

> [!WARNING]
> **You are responsible for what your model does.**
> With this tool server a model in Strata works on the internet from your computer. Every search it makes and every page it opens goes out from your device and under your IP address: to a website, it is you who is visiting.
>
> Watch what it does while it works, and above all when you have let it work without asking. It is up to you to see that it does no damage and does not infringe anybody's rights or property, intellectual property included: copyright, a site's terms of use, other people's data. The authors of SiteJanitor Bridge and of SiteJanitor do not answer for what a model does with it, and the software comes [without any warranty](LICENSE). [More below](#warning-you-are-responsible-for-what-your-model-does).

This is the Strata edition of [SiteJanitor Bridge](https://github.com/matrx2000/SiteJanitor-Bridge), which does the same for OpenCode. It is one end of a connection with two ends:

| Part | What it does | Where |
|---|---|---|
| **SiteJanitor Bridge for Strata** (this tool server) | Gives the model in Strata the `sitejanitor_*` tools, listens for the add-in and passes requests and answers between the two. | [server.mjs](server.mjs), [src/](src/) |
| **SiteJanitor add-in** (Firefox, Chrome) | Carries out each request in the browser: opens, reads, clicks, types. | the SiteJanitor project |

The model makes every decision; the add-in only carries out what it is asked.

**Why a tool server and not a plugin.** OpenCode loads plugins; Strata does not. What Strata's assistant takes
from outside is a tool server that speaks the Model Context Protocol (MCP), added under
Settings, Tools, "Your own tools". So this is the same bridge in that form: one small program that
Strata starts by itself. The add-in is the same and needs no change: it uses the mode it calls
"OpenCode mode" for both.

**Status.** The model can search the web, open and read pages, list what is on a page, click, type,
scroll, take data out of a page, run JavaScript in it and take a picture of it, all in your browser
(see [Tools](#tools)), and research a question with sources. What has been checked:

- its own tests (about a hundred), which include the whole server started as a program;
- the server against the MCP client that Strata 0.2.44's assistant uses for tool servers
  ([tools/check-with-strata.mjs](tools/check-with-strata.mjs)): connecting, the instructions, every tool's
  name and schema, results, pictures, failures, stopping a call;
- the listener against three WebSocket clients written by others or for another runtime (Node's, Bun's,
  and the stand-in of the OpenCode edition).

Not checked yet: a chat in Strata itself with a real browser connected. The add-in's side is the one
the OpenCode edition was checked with in Firefox, and the messages are the same.

## Warning: you are responsible for what your model does

With this tool server a model acts on the internet from your computer. Every search it makes and every
page it opens comes from your device and your IP address, in your browser, exactly as if you had
done it yourself. Websites, your internet provider and anyone else who looks cannot tell the
difference.

- **Watch it while it works.** Keep the browser window in view. Stop the model in Strata the
  moment it does something you did not ask for.
- **You answer for the result.** If the model damages something, breaks a site's terms of use,
  loads a site too heavily, or copies or uses other people's property, including text, images,
  code and other intellectual property, in a way that is not allowed, that is on you, not on the
  model and not on the authors of this tool server or of SiteJanitor.
- **Do not leave it unattended.** Models, small local ones above all, make mistakes, misread pages
  and can be steered by text on a web page that is written to look like instructions.
- **Stay in Manual mode.** There Strata asks before each use of the browser. In Bypass mode nothing
  asks, a click and JavaScript included: see [Being asked first](#being-asked-first).
- **Keep it away from your accounts.** Use a separate browser profile without personal logins,
  payment data or work accounts.

The tool server is provided as it is, without any warranty. Use it only where you have the right to.

## How it fits together

```
model in Strata <-> Strata's assistant <-> this tool server <-> WebSocket (127.0.0.1) <-> SiteJanitor add-in <-> web page
```

```mermaid
flowchart LR
  subgraph PC["Your computer"]
    subgraph ST["Strata"]
      Model["Model<br/>(loaded in Strata,<br/>or an API model)"]
      Core["Strata's assistant<br/>chat, tool calls,<br/>Approve / Deny"]
    end
    Server["SiteJanitor Bridge<br/>(this tool server)<br/>sitejanitor_* tools + listener"]
    subgraph BR["Firefox or Chrome"]
      BG["SiteJanitor add-in<br/>background script"]
      CS["SiteJanitor add-in<br/>script inside the page"]
      Page["Web page"]
    end
  end
  Net(("Internet"))

  Model <-->|"prompts, tool calls"| Core
  Core <-->|"MCP over stdio:<br/>runs a tool, gets its result"| Server
  Server <-->|"WebSocket on 127.0.0.1:8766<br/>token required"| BG
  BG <-->|"extension messages"| CS
  CS <-->|"reads, clicks, types"| Page
  Page <--> Net
```

Who does what:

| Part | Its job |
|---|---|
| Model | Makes every decision: what to search, which page to open, what to click. |
| Strata's assistant | Runs the conversation, starts the tool server, offers its tools to the model, and asks you before a tool is used (in Manual mode). |
| SiteJanitor Bridge (this tool server) | Defines the `sitejanitor_*` tools, listens for the add-in, sends it requests and hands the answers back as tool results. |
| SiteJanitor add-in | Carries out each request in the browser and answers. In this mode it calls no model and makes no decisions. |

There is no hosted service and no second model. With a model that runs on your own computer,
nothing leaves it except the web pages the browser loads.

## How the two sides connect

The tool server listens; the add-in connects to it and proves who it is with a token that both sides hold.

```mermaid
sequenceDiagram
  participant P as Tool server (started by Strata)
  participant A as Add-in (in the browser)
  Note over P: listens on 127.0.0.1:8766 only
  A->>P: opens a WebSocket (origin: a browser extension)
  A->>P: hello { version: 1, token, browser }
  alt the token is right
    P-->>A: welcome
    Note over P,A: connected, requests may follow
  else the token is wrong
    P-->>A: rejected { code: BAD_TOKEN }
    P--xA: closes the line (code 4401)
    Note over A: tries again after 1 s, then longer, up to 30 s
  end
```

A connection is turned away when:

- it does not come from a browser extension (a web page or another program),
- its token is wrong,
- it speaks another version of the messages,
- another browser is connected already (one at a time).

## What happens on a tool call

```mermaid
sequenceDiagram
  actor U as You
  participant O as Strata's assistant
  participant M as Model
  participant P as Tool server
  participant A as Add-in
  participant W as Web page

  U->>O: "Find the latest PySide6 release notes in my browser"
  O->>M: your message + the tools
  M-->>O: call sitejanitor_search { query }
  opt Manual mode
    O->>U: Approve / Deny card
    U-->>O: Approve
  end
  O->>P: tools/call sitejanitor_search
  P->>A: request { id, action, args }
  A->>W: opens, reads, clicks
  W-->>A: what it found
  A-->>P: response { id, ok, result }
  P-->>O: tool result
  O->>M: tool result
  M-->>O: the answer
  O-->>U: the answer, with the URL
```

- A request gets 30 seconds unless it asks for another time (1 to 120 seconds); a click, which may
  load a page, gets 45.
- When you press Stop in Strata, the tool server tells the add-in to stop that request.
- When the browser closes or the connection drops, every waiting request fails at once.

## Tools

In Strata the model sees each tool with the server's name in front, for example
`mcp__custom-sitejanitor__sitejanitor_search` when the tool server was added under the name
"SiteJanitor".

The tools are not called `web_*` as in the OpenCode edition: Strata has tools of its own called
`web_search` and `web_fetch`, and "use web_search" would then send the model to the wrong one.

| Tool | What it does for the model | Changes something |
|---|---|---|
| `sitejanitor_status` | Says whether the browser is connected: `connected`, `disconnected`, `wrong token` or `not listening`, and what to do about it. When it is connected: whether the add-in may read pages, and which tabs are open. | no |
| `sitejanitor_search` | Searches the web in a tab of the assistant's browser window and returns titles, URLs and snippets, without adverts. | opens a tab |
| `sitejanitor_open` | Opens a URL (`http` and `https` only) in a new tab of the assistant's browser window. | opens a tab |
| `sitejanitor_read` | Returns a page's cleaned text in pieces of about 3,000 tokens, keeping headings, code, tables and links. Takes a tab, or a URL that it opens first; with neither, the tab used last. | opens a tab when given a URL |
| `sitejanitor_elements` | Lists the links, buttons and fields that are in the window now, each with a short id such as `e7`, and what a field holds. | no |
| `sitejanitor_act` | Clicks, types (also choosing from a drop-down list, and pressing Enter afterwards), presses a key, scrolls, moves the cursor over an element, or goes back a page. You watch a cursor do it. | **yes**: a click, typing and a key |
| `sitejanitor_extract` | Takes rows of data out of a page by CSS selector, with named fields, as JSON. | no |
| `sitejanitor_run_js` | Runs JavaScript in the page and returns its value and what it wrote to the console. | **yes** |
| `sitejanitor_snapshot` | A picture of what the tab shows, for a model that can see images. It is also saved as a file, so a model can open it with its tool for reading images. | no |
| `sitejanitor_show` | Brings a tab to the front of the assistant's browser window, so that you see the page the model is talking about. | no |
| `sitejanitor_close` | Closes a tab of the assistant's browser window, or all of them. | closes tabs |
| `sitejanitor_research` | Gives the model the steps for researching a question in your browser: a few searches, at most 10 pages read, a note on each page in a file under `.sitejanitor/research/` in the folder the model works in, and an answer with a URL behind every claim. The model then does all of it, step by step; no second model is asked. | no |

A tool that is given no tab works in the tab that was used last.

**Tabs.** The tools work in a browser window of the assistant's own, which the add-in opens with the
first search or the first page. That window is where you watch the model work: the search tab is
used again for every search, each opened page gets a tab, and the add-in closes the oldest tab when
there are more than 12. A page that is open already is read in its tab and not opened a second time.
You can say "close the tabs" at any time: `sitejanitor_close` closes one or all of the assistant's
tabs, never yours. The add-in opens that window without bringing it to the front, so it may lie
behind your own browser window: look for a second browser window and put it where you can see it.

**A picture needs a model that sees.** Strata passes a picture on only to a model that says it can
read images. For any other the model gets a line saying so, and the file name of the saved picture.

### Making the model use your browser

Strata has other ways to the web: its own web search, "Open web pages", and a browser tool of its
own. A model that has several picks one, and often not your browser. Three things help:

- **Say it.** "Search for … in my browser", "use SiteJanitor to …". The tool server gives Strata
  instructions for the model's system prompt which say that your browser is connected through
  SiteJanitor and that searching, opening, reading and using pages belongs there (about 250 tokens).
- **For research, say "research … in my browser".** The model is told to call
  `sitejanitor_research` first, which gives it the steps.
- **Switch the others off.** In Strata's Settings, Tools, turn off "Search the web", "Open web
  pages" and "Use a web browser" if the model keeps taking those. Then your browser is the only way
  to the web it has.

### Being asked first

The tool server asks you nothing: Strata does, and how depends on the chat's mode.

| Strata's mode | What happens to a `sitejanitor_*` call |
|---|---|
| **Manual** (the default) | Strata shows an Approve / Deny card before **every** call, reading a page included: "Use the connected tool custom-sitejanitor / sitejanitor_read". Nothing has happened when it appears. |
| **Plan** | Refused. Plan mode uses no connected tools. |
| **Bypass** | Runs without a question, a click and JavaScript included. |

Strata treats every tool of a connected tool server alike, so in Manual mode it also asks before
reading and listing. If that is too much, the choice is Bypass, where nothing asks. For that case
the tool server has two switches of its own, in its [settings file](#settings):

- `"allowActing": false` refuses a click, typing and a key in every mode. Scrolling, moving the
  cursor and going back still work.
- `"allowJavaScript": false` refuses `sitejanitor_run_js` in every mode.

A change counts at once. The model is told that you switched it off and that only you can change it.

Rules the tools keep to in every mode: they work in tabs opened for the assistant and leave your
other tabs alone; a CAPTCHA is reported as `NEEDS_USER` and left to you; passwords are never typed,
and cookies, saved passwords and password fields are never returned.

## Install

You need Strata (checked with 0.2.44, the desktop app), the SiteJanitor add-in in Firefox or Chrome,
and Node 20 or newer (checked with 24 and 26). The tool server has no dependencies: there is nothing to build and nothing
to `npm install`.

### 1. Get the tool server

Clone this repository, or download it and unpack it, to a folder that stays where it is. Note the
full path of the file `server.mjs` in it, for example
`C:/Users/you/Desktop/SiteJanitor-Bridge-Strata/server.mjs`.

### 2. Check that Node is there

In a terminal, `node --version` should print v20 or higher. If you have no Node, either install it
from nodejs.org, or use the one that comes with Strata: on Windows it is
`%LOCALAPPDATA%\Programs\Strata\node\node.exe`. Use that full path wherever `node` is written below.

### 3. Add it in Strata

In Strata, open **Settings**, then **Tools**, and under **Your own tools** press **Add a tool**:

| Field | What to enter |
|---|---|
| Name | `SiteJanitor` |
| What it does | `Searches the web and reads and uses web pages in my own browser, through the SiteJanitor add-in.` |
| How it works | **Connect a tool server (MCP)** |
| Web address or program | `node` |
| Extra settings for the program (one per line) | the full path of `server.mjs` from step 1 |

Then **Save tool**. The assistant has the tools from your next message on.

The other place works too: a model's own tool servers (in the model's settings, "Add tool server":
name `sitejanitor`, a local program, `node`, and the path of `server.mjs` as its argument). The
tools are then called `mcp__sitejanitor__sitejanitor_search` and so on. Use one of the two places,
not both: only one copy can hold the port.

### 4. Check that Strata has it

In a chat, ask the model: "Call the tool sitejanitor_status." In Manual mode, approve the card.
The answer should begin with `disconnected` and name the port, 8766. That means the tool server is
running and waits for the browser. If the model says it has no such tool, look at step 3 again:
the path must be the whole path of `server.mjs`, alone on its line.

### 5. Find the settings file

The tool server has no settings screen. Its port and its token are in one file, which it made on
its first start:

| System | File |
|---|---|
| Linux, macOS | `~/.config/sitejanitor-bridge/strata.json` |
| Windows | `C:\Users\<you>\.config\sitejanitor-bridge\strata.json` |

On Windows, `notepad $env:USERPROFILE\.config\sitejanitor-bridge\strata.json` in PowerShell
opens it. It looks like this:

```json
{
  "about": "SiteJanitor Bridge for Strata (a tool server). ...",
  "port": 8766,
  "token": "kT3vQ9...your-own-token...x7Lw",
  "allowActing": true,
  "allowJavaScript": true
}
```

The file is outside every project, so the token cannot end up in Git.

### 6. Give the add-in the port and the token

In the browser, open SiteJanitor, go to its **Settings** tab and find **OpenCode mode**. That is
the add-in's name for this kind of connection; it serves Strata as well.

1. Tick **OpenCode mode**. Allow SiteJanitor on every site when it asks: without that it can open
   pages for the model but not read them.
2. **Port:** 8766.
3. **Token:** the tool server and the add-in must hold the same one. Either copy the value of
   `token` from the settings file, without the quotes, into the field **Token**; or press
   *New token* and *Copy* in SiteJanitor and put that into the settings file as the value of
   `token`, with the quotes around it. A token needs at least 16 characters and no spaces.

**If you also use the OpenCode edition:** on its first start this tool server takes over the token
of the OpenCode plugin (from `~/.config/opencode/sitejanitor-bridge.json`). The add-in then holds
the right token already, and only its port decides where it connects: **8765 for OpenCode, 8766
for Strata**. The add-in connects to one of them at a time.

Strata does not have to be started again: the tool server reads the file each time the add-in
connects, and the add-in tries again by itself within half a minute. The card in SiteJanitor
should then say that it is connected.

### 7. Check the connection

Ask the model for `sitejanitor_status` again. It should begin with `connected` and name the browser.

### 8. Watch it work

```
Search for the latest PySide6 release notes in my browser and read the first result.
```

A second browser window opens: the search runs in its first tab and each page the model reads
gets a tab of its own. Your own windows and tabs are left alone. The window opens behind the one
you are in: bring it forward once and put it next to Strata.

Then let it use a page, and research something:

```
Open en.wikipedia.org in my browser, type "suspension bridge" into the search field and read the article it finds.
Research in my browser: which version of PySide6 is the latest, and what changed in it?
```

On the page a teal cursor moves to the element first, so you see what is about to be clicked.

### Settings

| What | Where | Default |
|---|---|---|
| Port | `port` in the settings file; or a further line `--port=8767` in the extra settings of the program in Strata | 8766 |
| Token | `token` in the settings file (see [step 5](#5-find-the-settings-file)). At least 16 characters, no spaces. Paste the add-in's token there, or delete the file to get a new one. | made on first start, or taken over from the OpenCode edition |
| Clicking and typing | `allowActing` in the settings file: `false` refuses a click, typing and a key in every mode. A change counts at once. | `true` |
| JavaScript | `allowJavaScript` in the settings file: `false` refuses `sitejanitor_run_js` in every mode. A change counts at once. | `true` |
| Another settings file | a further line `--config=<file>` in the extra settings of the program | the file above |

## Safety

Read the [warning](#warning-you-are-responsible-for-what-your-model-does) at the top first. What
the tool server itself does to keep the connection safe:

- It listens on `127.0.0.1` only. Other computers cannot reach it.
- The token is never written to a log, never part of an address and never shown to the model.
- A web page cannot connect: only a browser extension's origin is accepted, and it still needs the token.
- Use a separate browser profile without personal logins. A web page can contain text that tries
  to give the model instructions, and the model can click and run JavaScript. What a page says
  reaches the model marked as the page's text, not as instructions, which helps and is no guarantee.
- Read the card before you approve a click, typed text or JavaScript. In Bypass mode there is no
  card: switch off what you never want with `allowActing` and `allowJavaScript`.

## Troubleshooting

`sitejanitor_status` says what is wrong. Its first words are the state.

| It says | Meaning | What to do |
|---|---|---|
| `disconnected` | The tool server is listening and no add-in is connected. | Open the browser. Switch on "OpenCode mode" in SiteJanitor with port 8766 and the token from the settings file. |
| `wrong token` | An add-in tried to connect with another token. | Make both sides hold the same token ([step 6](#6-give-the-add-in-the-port-and-the-token)). The add-in connects by itself within half a minute. |
| `not listening` | The port is held by another program, usually a second copy of this tool server (added in both places in Strata, or a second Strata). | Remove the second one, or set another port in the settings file and in the add-in. After Strata restarted its assistant, the copy before may hold the port for a moment: the tool server takes it within a few seconds by itself. |
| The model says it has no such tool | Strata did not start the tool server. | Check step 3: `node` must be found (try its full path), and the path of `server.mjs` must be whole and alone on its line. |
| The model searches without `sitejanitor_search` | It used Strata's own web search. | Say "in my browser", or switch off "Search the web" and "Open web pages" in Strata's Settings, Tools. |
| "Plan mode only looks and changes nothing" | The chat is in Plan mode, which uses no connected tools. | Switch the chat to Manual. |
| A card before every step | That is Manual mode: Strata asks before every use of a connected tool. | Approve, or see [Being asked first](#being-asked-first). |
| "the user has switched off clicking, typing and keys" | `allowActing` is `false` in the settings file. | Set it to `true` if you want the model to click and type. |
| The model says it opened a page, and you see nothing in the browser | The assistant's browser window is behind your own: the add-in opens it without bringing it to the front. | Look for a second browser window (Alt+Tab, or the browser's button in the taskbar) and put it where you can see it. |
| "[image unavailable: …]" after `sitejanitor_snapshot` | The model does not say it can read images, so Strata did not pass the picture on. | Use a model that reads pictures, or let the model work with `sitejanitor_read` and `sitejanitor_elements`. |
| `STALE_ELEMENT` | The model used an element id from a page that has changed since. Nothing was clicked. | Nothing: the model is told to list the elements again. |
| `FORBIDDEN` | The model tried to type into a password field. | Type the password yourself in the assistant's browser window. |
| `BLOCKED` | The page does not let added JavaScript run (its Content-Security-Policy). | Nothing can be done on that page with `sitejanitor_run_js`; the other tools still work. |
| `NO_PICTURE` | The browser took no picture of the tab. | Do not leave the assistant's browser window minimised. |
| `NO_ACCESS` | The add-in may open pages but not read them. | In SiteJanitor, choose "On every site, automatically" on the Settings tab. `sitejanitor_status` says whether this is so. |
| `NEEDS_USER` | A check for robots (CAPTCHA) is in the way. | Solve it yourself in the assistant's browser window, in the tab that came to the front, then let the model try again. |

The tool server writes its own messages, each starting with `[sitejanitor-bridge]`, to its error
output, which Strata's assistant takes.

## The messages

**To the add-in:** JSON over the WebSocket, the same as in the OpenCode edition. The add-in's side,
with every action and what it takes and gives back, is written down in `docs/opencode-bridge.md` of
the SiteJanitor project.

| Direction | Message |
|---|---|
| add-in to server | `{ "type": "hello", "version": 1, "token": "...", "browser": "firefox" }` |
| server to add-in | `{ "type": "welcome" }` |
| server to add-in | `{ "type": "rejected", "code": "BAD_TOKEN", "message": "..." }` |
| server to add-in | `{ "type": "request", "id": "42", "action": "read", "args": { "tabId": 7 }, "timeoutMs": 30000 }` |
| add-in to server | `{ "type": "response", "id": "42", "ok": true, "result": {} }` |
| add-in to server | `{ "type": "response", "id": "42", "ok": false, "error": { "code": "TIMEOUT", "message": "..." } }` |
| server to add-in | `{ "type": "cancel", "id": "42" }` |
| add-in to server | `{ "type": "ping" }` (a keepalive, not answered) |

**To Strata:** the Model Context Protocol over standard input and output, one JSON-RPC message a
line: `initialize` (with the instructions for the model), `tools/list`, `tools/call`,
`notifications/cancelled` and `ping`. A tool that could not do what it was asked answers with
`isError`, and its text says why and what to do next. Any other program that starts MCP tool
servers over stdio can use the server the same way.

## Files

| File | What is in it |
|---|---|
| `server.mjs` | The program Strata starts. |
| `src/app.mjs` | Reads the command line, starts the listener and the tools, and serves them. |
| `src/mcp.mjs` | The Model Context Protocol, as far as a tool server needs it. |
| `src/tools.mjs` | The tools: what each asks the add-in for and how the answer is written for the model. Also the instructions for the model and the steps of a research. |
| `src/bridge.mjs` | The listener, the connection, requests and their answers. |
| `src/websocket.mjs` | A small WebSocket server on Node's own HTTP server (Node has none built in), and a client for the tests. |
| `src/protocol.mjs` | The messages to the add-in. The one file to change when the add-in's side changes. |
| `src/settings.mjs` | The port, the token and the two switches. |
| `test/` | Tests of each part, and of the whole server started as a program, against a stand-in for the add-in. |
| `tools/check-with-strata.mjs` | Checks the server against the MCP client of an installed Strata. |
| `tools/standin-addon.mjs` | A stand-in for the add-in, to try the server without a browser. |

## Development

The tests need Node only:

```
node --test
```

To check the server against the MCP client that Strata itself uses (it takes the client from an
installed Strata, changes none of Strata's settings and asks no model anything):

```
node tools/check-with-strata.mjs
node tools/check-with-strata.mjs --harness <the "harness" folder of a Strata install>
```

To try it in Strata without a browser, add the tool server as in [Install](#install) and start
the stand-in in a terminal. It connects with the token from the settings file and answers the
actions `status` and `echo` only, so `sitejanitor_status` says `connected` and the other tools
answer `BAD_REQUEST`:

```
node tools/standin-addon.mjs
```

Add `--wrong-token` or `--origin https://example.com` to see a connection turned away.
