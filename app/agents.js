'use strict'

// The coding agents the island can follow besides Claude Code, and how each one is
// wired: a hook file (or plugin) that sends its sessions to the island's hub. An agent
// is connected only when it is installed (its folder exists) and turned on in the menu;
// turned off, the island takes its own entries away and leaves everything else alone.
//
// - dedicated: a file of the island's own in the agent's hooks folder (Grok, Copilot).
// - merged: the agent's single hooks file, shared with other tools (Codex): the island
//   adds its entries, keeps every other one, and backs the file up once before.
// - plugin: a plugin file the agent loads (OpenCode).
// - detected: installed, but its hooks live in a settings file the island does not
//   rewrite (Cursor, Gemini…): shown, not connected.
// - app: a desktop app whose agents run elsewhere and share no events (Grok Bot works in
//   xAI's cloud): shown as open or closed, and brought forward on a click.
//
// Grok Build counts as installed only with its `grok` CLI: its ~/.grok folder also comes
// with other xAI tools.

const fs = require('fs')
const path = require('path')

const MARK = 'island-hook'
const GROK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionDenied', 'Notification', 'Stop', 'StopFailure', 'SessionEnd']
const CODEX_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Stop', 'SessionEnd']
const COPILOT_EVENTS = ['sessionStart', 'sessionEnd', 'userPromptSubmitted', 'postToolUse', 'postToolUseFailure', 'agentStop', 'errorOccurred', 'notification']
// A permission request waits for the person: the agent must wait longer than the island.
const WAIT_TIMEOUT_S = 95
const EVENT_TIMEOUT_S = 5

const AGENTS = [
  { id: 'grok', dir: '.grok', cli: 'grok', file: '.grok/hooks/agent-island.json', kind: 'dedicated' },
  { id: 'grokbot', kind: 'app', app: { win32: 'AppData/Local/Programs/Grok Bot/Grok Bot.exe', darwin: '/Applications/Grok Bot.app' } },
  { id: 'codex', dir: '.codex', file: '.codex/hooks.json', kind: 'merged' },
  { id: 'copilot', dir: '.copilot', file: '.copilot/hooks/agent-island.json', kind: 'dedicated' },
  { id: 'opencode', dir: '.config/opencode', file: '.config/opencode/plugins/agent-island.js', kind: 'plugin' },
  { id: 'cursor', dir: '.cursor', kind: 'detected' },
  { id: 'gemini', dir: '.gemini', kind: 'detected' },
  { id: 'windsurf', dir: '.codeium/windsurf', kind: 'detected' },
  { id: 'kilo', dir: '.kilocode', kind: 'detected' },
]

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''))
}

function writeIfChanged(file, text) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)

  return true
}

const ours = group => JSON.stringify(group).includes(MARK)

// home: the user's folder; sources: { hook, opencode } script paths; runner: { command,
// env } that runs Node; platform: process.platform; scripts: where the island keeps the
// copies the agents run.
// Whether a command is on PATH or in the usual install folders.
function findCli(name, home, platform) {
  const exe = platform === 'win32' ? `${name}.exe` : name
  const places = [path.join(home, `.${name}`, 'bin', exe), path.join(home, '.local', 'bin', exe)]
  if (places.some(file => fs.existsSync(file))) return true
  try {
    require('child_process').execFileSync(platform === 'win32' ? 'where' : 'which', [name], { stdio: 'ignore', windowsHide: true, timeout: 3000 })

    return true
  } catch {
    return false
  }
}

function createAgents({ home, sources, runner, platform = process.platform, scripts, log = () => {}, hasCli = name => findCli(name, home, platform) }) {
  const at = rel => path.join(home, ...rel.split('/'))
  const windows = platform === 'win32'

  // The relay script and a launcher beside it, so a shell runs it with no quoting.
  function launcher() {
    fs.mkdirSync(scripts, { recursive: true })
    const script = path.join(scripts, 'island-hook.js')
    const code = fs.readFileSync(sources.hook)
    if (!fs.existsSync(script) || !fs.readFileSync(script).equals(code)) fs.writeFileSync(script, code)
    const asNode = runner.env?.ELECTRON_RUN_AS_NODE ? runner.env : undefined
    if (windows) {
      const file = path.join(scripts, 'island-hook.cmd')
      writeIfChanged(file, `@echo off\r\n${asNode ? 'set ELECTRON_RUN_AS_NODE=1\r\n' : ''}"${runner.command}" "%~dp0island-hook.js" %*\r\n`)

      return { script, file }
    }
    const file = path.join(scripts, 'island-hook.sh')
    writeIfChanged(file, `#!/bin/sh\n${asNode ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}exec "${runner.command}" "$(dirname "$0")/island-hook.js" "$@"\n`)
    fs.chmodSync(file, 0o755)

    return { script, file }
  }

  // A path a shell runs as is: quoted only when it must be.
  const shellPath = file => (/\s/.test(file) ? `"${file}"` : file)

  function hooksFor(agent, run) {
    if (agent.id === 'grok') {
      // Grok starts a command with `args` itself: no shell, no quoting.
      const handler = { type: 'command', command: runner.command, args: [run.script, '--agent=grok'], timeout: EVENT_TIMEOUT_S, ...(runner.env ? { env: runner.env } : {}) }

      return { hooks: Object.fromEntries(GROK_EVENTS.map(event => [event, [{ hooks: [handler] }]])) }
    }
    if (agent.id === 'codex') {
      return {
        hooks: Object.fromEntries(
          CODEX_EVENTS.map(event => [event, [{ hooks: [{ type: 'command', command: `${shellPath(run.file)} --agent=codex`, timeout: event === 'PermissionRequest' ? WAIT_TIMEOUT_S : EVENT_TIMEOUT_S }] }]]),
        ),
      }
    }

    // Copilot: one command per shell, the event named on the command line.
    return {
      version: 1,
      hooks: Object.fromEntries(
        COPILOT_EVENTS.map(event => [
          event,
          [
            windows
              ? { type: 'command', powershell: `& '${run.file}' --agent=copilot --event=${event}`, timeoutSec: EVENT_TIMEOUT_S * 2 }
              : { type: 'command', bash: `'${run.file}' --agent=copilot --event=${event}`, timeoutSec: EVENT_TIMEOUT_S * 2 },
          ],
        ]),
      ),
    }
  }

  // Adds the island's entries to a shared hooks file and keeps every other entry.
  function merge(file, mine) {
    let current = { hooks: {} }
    if (fs.existsSync(file)) {
      current = readJson(file)
      const backup = `${file}.island-backup`
      if (!fs.existsSync(backup) && !ours(current)) fs.copyFileSync(file, backup)
    }
    const hooks = { ...(current.hooks ?? {}) }
    for (const [event, groups] of Object.entries(hooks)) hooks[event] = (groups ?? []).filter(g => !ours(g))
    for (const [event, groups] of Object.entries(mine.hooks)) hooks[event] = [...(hooks[event] ?? []), ...groups]

    return writeIfChanged(file, `${JSON.stringify({ ...current, hooks }, null, 2)}\n`)
  }

  // Takes the island's entries out of a shared hooks file; the file goes if nothing else is left.
  function unmerge(file) {
    if (!fs.existsSync(file)) return
    const current = readJson(file)
    if (!ours(current)) return
    const hooks = {}
    for (const [event, groups] of Object.entries(current.hooks ?? {})) {
      const kept = (groups ?? []).filter(g => !ours(g))
      if (kept.length) hooks[event] = kept
    }
    const rest = { ...current, hooks }
    if (Object.keys(hooks).length === 0 && Object.keys(current).length === 1) fs.unlinkSync(file)
    else fs.writeFileSync(file, `${JSON.stringify(rest, null, 2)}\n`)
  }

  const cliFound = new Map()

  // The app's executable (or bundle), when it is installed here.
  function appPath(agent) {
    const rel = agent.app?.[platform]
    if (!rel) return undefined
    const full = path.isAbsolute(rel) ? rel : at(rel)

    return fs.existsSync(full) ? full : undefined
  }

  function installed(agent) {
    if (agent.kind === 'app') return Boolean(appPath(agent))
    if (!fs.existsSync(at(agent.dir))) return false
    if (!agent.cli) return true
    if (!cliFound.has(agent.cli)) cliFound.set(agent.cli, hasCli(agent.cli))

    return cliFound.get(agent.cli)
  }

  function connectOne(agent, on) {
    if (agent.kind === 'detected' || agent.kind === 'app') return
    const file = at(agent.file)
    if (!on || !installed(agent)) {
      if (agent.kind === 'merged') unmerge(file)
      else if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(agent.kind === 'plugin' ? 'AgentIsland' : MARK)) fs.unlinkSync(file)

      return
    }
    if (agent.kind === 'plugin') {
      if (writeIfChanged(file, fs.readFileSync(sources.opencode, 'utf8'))) log(`${agent.id} connected: ${file}`)

      return
    }
    const run = launcher()
    const mine = hooksFor(agent, run)
    const changed = agent.kind === 'merged' ? merge(file, mine) : writeIfChanged(file, `${JSON.stringify(mine, null, 2)}\n`)
    if (changed) log(`${agent.id} connected: ${file}`)
  }

  // enabled: { [id]: boolean }, true when left out. A CLI installed meanwhile is seen.
  function connect(enabled = {}) {
    cliFound.clear()
    for (const agent of AGENTS) {
      try {
        connectOne(agent, enabled[agent.id] !== false)
      } catch (error) {
        log(`${agent.id} not connected: ${error.message}`)
      }
    }
  }

  // missing, detected (shown, not connected), app, off, broken (installed, not wired) or ready.
  function status(agent, enabled = {}) {
    if (!installed(agent)) return 'missing'
    if (agent.kind === 'detected' || agent.kind === 'app') return agent.kind
    if (enabled[agent.id] === false) return 'off'
    const file = at(agent.file)
    try {
      return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(agent.kind === 'plugin' ? 'AgentIsland' : MARK) ? 'ready' : 'broken'
    } catch {
      return 'broken'
    }
  }

  return { agents: AGENTS, connect, status, installed, appPath }
}

module.exports = { createAgents, AGENTS }
