#!/usr/bin/env node
'use strict'

// Coding agents → Agent Island. An agent runs this script on its hook events with the
// event as JSON on stdin; the script tells the island's local hub what the session is
// doing. No dependencies, Node 18+. `--agent=<id>` says which agent calls (grok by
// default), `--event=<name>` gives the event when the agent does not put it in the JSON.
//
// Grok Build, Codex and GitHub Copilot CLI are read here (PROFILES); each agent's names
// are mapped onto one set of events. When the agent waits on the person:
// - Codex's PermissionRequest is put to the island, which can allow or deny it;
// - Grok's and Copilot's notifications put a card in the island that goes once the
//   agent moves on (their hooks cannot answer for the person);
// - with --gate=<Tool,...>, Grok's PreToolUse of those tools can be blocked.
// Without an island, or on any error, the script exits 0 at once and the agent carries
// on as usual.

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const HUB_FILE = process.env.ISLAND_HUB_FILE ?? path.join(os.homedir(), '.claude', 'island', 'island.json')
const SILENCE_MS = 30 * 60_000
const WAIT_S = 20
const DECISION_TIMEOUT_MS = 85_000
const flag = name => (process.argv.find(a => a.startsWith(`--${name}=`)) ?? '').slice(name.length + 3)
const gate = flag('gate').split(',').filter(Boolean)

const str = (input, ...keys) => {
  for (const key of keys) if (typeof input?.[key] === 'string' && input[key]) return input[key]

  return ''
}

// How each agent spells its events and fields.
const PROFILES = {
  grok: {
    source: 'grok',
    event: e => e.hookEventName,
    session: e => e.sessionId,
    cwd: e => e.workspaceRoot ?? e.cwd,
    tool: e => e.toolName,
    input: e => e.toolInput,
    names: {},
  },
  codex: {
    source: 'codex',
    event: e => e.hook_event_name,
    session: e => e.session_id,
    cwd: e => e.cwd,
    tool: e => e.tool_name,
    input: e => e.tool_input,
    names: {},
  },
  copilot: {
    source: 'copilot',
    event: e => e.hook_event_name ?? e.hookEventName,
    session: e => e.sessionId ?? e.session_id,
    cwd: e => e.cwd,
    tool: e => e.toolName ?? e.tool_name,
    input: e => e.toolArgs ?? e.tool_input,
    // Copilot has no hook before a tool runs that may safely fail, so its tools are read
    // once they ran.
    actOnPost: true,
    names: {
      sessionStart: 'SessionStart',
      sessionEnd: 'SessionEnd',
      userPromptSubmitted: 'UserPromptSubmit',
      postToolUse: 'PostToolUse',
      postToolUseFailure: 'PostToolUseFailure',
      agentStop: 'Stop',
      errorOccurred: 'StopFailure',
      notification: 'Notification',
    },
  },
}

function readStdin() {
  return new Promise(resolve => {
    let text = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', chunk => (text += chunk))
    process.stdin.on('end', () => resolve(text))
    process.stdin.on('error', () => resolve(''))
  })
}

function hub() {
  try {
    const { port, token } = JSON.parse(fs.readFileSync(HUB_FILE, 'utf8'))

    return typeof port === 'number' && typeof token === 'string' ? { url: `http://127.0.0.1:${port}`, token } : undefined
  } catch {
    return undefined
  }
}

async function call(target, route, method = 'GET', body, timeoutMs = 2000) {
  try {
    return await fetch(`${target.url}${route}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-island-token': target.token },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    return undefined
  }
}

const short = (value, max = 80) => {
  const line = String(value).replace(/\s+/g, ' ').trim()

  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
const base = p => String(p).split(/[\\/]/).filter(Boolean).pop() ?? p

// The agent's tool, read as one of the island's actions (renderer/i18n.js, `act.<key>`).
function activity(tool, input) {
  const name = String(tool ?? '').toLowerCase()
  const with_ = (icon, key, arg) => (arg ? { icon, key, arg, label: `${tool} ${arg}` } : { icon, key: `${key}.none`, label: String(tool) })
  if (/bash|shell|exec|command|terminal|powershell/.test(name)) return with_('⌨️', 'bash', short(str(input, 'command', 'cmd')))
  if (/edit|patch|replace/.test(name)) return with_('✏️', 'edit', base(str(input, 'file_path', 'path', 'file')))
  if (/write|create/.test(name)) return with_('📝', 'write', base(str(input, 'file_path', 'path', 'file')))
  if (/read|view|open|cat/.test(name)) return with_('📖', 'read', base(str(input, 'file_path', 'path', 'file')))
  if (/grep|ripgrep|search_code|code_search/.test(name)) return with_('🔎', 'grep', short(str(input, 'pattern', 'query'), 50))
  if (/glob|find|list|ls/.test(name)) return with_('🗂️', 'glob', short(str(input, 'pattern', 'path'), 60))
  if (/web_search|websearch/.test(name)) return with_('🌍', 'search', short(str(input, 'query'), 60))
  if (/fetch|browse|url|web/.test(name)) {
    const url = str(input, 'url')

    return with_('🌐', 'fetch', /^https?:\/\/([^/]+)/.exec(url)?.[1] ?? url)
  }
  if (/agent|task/.test(name)) return with_('🤖', 'agent', short(str(input, 'description', 'prompt'), 60))

  return { icon: '🛠️', key: 'tool', label: short(String(tool ?? 'tool'), 40) }
}

function permission(tool, input) {
  const command = str(input, 'command', 'cmd')
  if (command) return { titleKey: 'command', title: 'Run this command?', kind: 'command', body: command }
  const file = str(input, 'file_path', 'path', 'file')
  if (file) return { titleKey: 'edit', titleArg: base(file), title: `Edit ${base(file)}?`, kind: 'text', file, body: JSON.stringify(input, null, 2).slice(0, 6000) }

  return { titleKey: 'tool', titleArg: tool, title: `Use ${tool}?`, kind: 'text', body: JSON.stringify(input ?? {}, null, 2).slice(0, 6000) }
}

// Notifications that mean the agent is waiting on the person (permission_prompt, a plan
// to approve, a question), not ones that only report (idle_prompt, task_complete).
const ASKING_KIND = /permission|approv|plan|question|elicitation/i
const ASKING_TEXT = /permission|approv|allow|confirm|plan/i

function notice(event) {
  const kind = str(event, 'notificationType', 'notification_type', 'type', 'kind')
  const message = str(event, 'message', 'text', 'title', 'body')
  if (kind ? !ASKING_KIND.test(kind) : !ASKING_TEXT.test(message)) return undefined

  return { kind, message: short(message, 300) }
}

function firstLine(text) {
  return short(
    String(text ?? '')
      .split('\n')
      .map(l => l.replace(/^[#>*\-\s]+/, '').trim())
      .find(Boolean) ?? '',
    140,
  )
}

// Puts a request to the island and waits for its decision; undefined: none in time.
async function ask(target, push, request) {
  const created = await call(target, '/v1/permission', 'POST', request)
  if (!created?.ok) return undefined
  await push({ waiting: 1 })
  let decision
  const deadline = Date.now() + DECISION_TIMEOUT_MS
  while (!decision && Date.now() < deadline) {
    const reply = await call(target, `/v1/permission/${encodeURIComponent(request.id)}?wait=${WAIT_S}`, 'GET', undefined, (WAIT_S + 5) * 1000)
    if (!reply || (reply.status !== 200 && reply.status !== 204)) break
    if (reply.status === 200) decision = (await reply.json()).decision ?? 'defer'
  }
  if (!decision) await call(target, `/v1/permission/${encodeURIComponent(request.id)}`, 'DELETE')
  await push({ waiting: 0 })

  return decision
}

async function main() {
  const event = JSON.parse((await readStdin()) || '{}')
  const target = hub()
  if (!target) return 0
  const profile = PROFILES[flag('agent') || 'grok'] ?? PROFILES.grok
  const raw = flag('event') || profile.event(event) || process.env.GROK_HOOK_EVENT || ''
  const name = profile.names[raw] ?? raw
  const sessionId = `${profile.source}:${profile.session(event) ?? process.env.GROK_SESSION_ID ?? 'unknown'}`
  const root = profile.cwd(event) ?? process.env.GROK_WORKSPACE_ROOT ?? ''
  const tool = profile.tool(event)
  const input = profile.input(event)
  const session = { sessionId, source: profile.source, cwd: root, project: base(root) || profile.source, staleAfterMs: SILENCE_MS, updatedAt: Date.now() }
  if (typeof event.model === 'string' && event.model) session.model = event.model
  const push = extra => call(target, '/v1/session', 'POST', { ...session, ...extra })
  const noticeId = `${sessionId}:notice`
  // The agent moved on: whatever it was waiting for is settled.
  const settle = extra => Promise.all([call(target, `/v1/permission/${encodeURIComponent(noticeId)}`, 'DELETE'), push({ waiting: 0, ...extra })])

  switch (name) {
    case 'SessionStart':
      await push({ phase: 'idle', startedAt: Date.now(), waiting: 0, agents: [] })
      break
    case 'UserPromptSubmit': {
      const prompt = str(event, 'prompt', 'userPrompt', 'message').split('\n')[0] ?? ''
      // A new turn: its action count and the end of the last one start over.
      await settle({ phase: 'thinking', actions: 0, finishedAt: null, outcome: null, summary: null, ...(prompt ? { title: short(prompt, 90) } : {}) })
      break
    }
    case 'PreToolUse':
      // `tick` asks the hub to count this action: the island estimates progress from it.
      await settle({ phase: 'tool', tick: 'action', activity: activity(tool, input) })
      if (gate.some(g => g.toLowerCase() === String(tool ?? '').toLowerCase())) return gateCall(target, push, sessionId, session, tool, input)
      break
    case 'PostToolUse':
    case 'PostToolUseFailure':
      await settle(profile.actOnPost && tool ? { phase: 'tool', tick: 'action', activity: activity(tool, input) } : { phase: 'thinking' })
      break
    case 'PermissionDenied':
      await settle({ phase: 'thinking' })
      break
    case 'PermissionRequest':
      return permissionRequest(target, push, sessionId, session, tool, input, event)
    case 'Notification': {
      const asked = notice(event)
      if (!asked) break
      const created = await call(target, '/v1/permission', 'POST', {
        id: noticeId,
        type: 'notice',
        sessionId,
        source: profile.source,
        project: session.project,
        title: asked.message,
        kind: asked.kind,
      })
      if (created?.ok) await push({ waiting: 1 })
      break
    }
    case 'Stop':
    case 'StopFailure': {
      const summary = name === 'Stop' ? firstLine(str(event, 'last_assistant_message', 'lastAssistantMessage')) : ''
      await settle({ phase: 'idle', activity: null, finishedAt: Date.now(), outcome: name === 'Stop' ? 'done' : 'stopped', summary: summary || null })
      break
    }
    case 'SessionEnd':
      await call(target, '/v1/session/end', 'POST', { sessionId })
      break
  }

  return 0
}

// Who answers this Codex session's approvals ('user', 'auto_review'…), from the last turn
// its transcript recorded: the hook's input does not say, and it runs before Codex's own
// reviewer. Undefined when the transcript cannot be read.
const TAIL_CHUNK = 1 << 20
const TAIL_MAX = 64 << 20

function transcriptOf(event) {
  if (typeof event.transcript_path === 'string' && fs.existsSync(event.transcript_path)) return event.transcript_path
  const id = event.session_id
  if (typeof id !== 'string' || !id) return undefined
  const find = dir => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return undefined
    }
    // Newest first: the session is most likely in the latest day's folder.
    for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name))) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        const found = find(full)
        if (found) return found
      } else if (entry.name.includes(id) && entry.name.endsWith('.jsonl')) return full
    }

    return undefined
  }

  return find(path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'sessions'))
}

function codexReviewer(event) {
  const file = transcriptOf(event)
  if (!file) return undefined
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const size = fs.fstatSync(fd).size
    let end = size
    let carry = Buffer.alloc(0)
    while (end > 0 && size - end < TAIL_MAX) {
      const start = Math.max(0, end - TAIL_CHUNK)
      const chunk = Buffer.alloc(end - start)
      fs.readSync(fd, chunk, 0, chunk.length, start)
      const text = Buffer.concat([chunk, carry])
      // A line cut by the chunk's start is read whole with the chunk before.
      const cut = start > 0 ? text.indexOf(0x0a) : -1
      carry = cut >= 0 ? text.subarray(0, cut) : start > 0 ? text : Buffer.alloc(0)
      const lines = (cut >= 0 ? text.subarray(cut + 1) : start > 0 ? Buffer.alloc(0) : text).toString('utf8').split('\n')
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].includes('"turn_context"')) continue
        try {
          const payload = JSON.parse(lines[i]).payload ?? {}

          return { reviewer: payload.approvals_reviewer, policy: payload.approval_policy }
        } catch {
          // A line still being written.
        }
      }
      end = start
    }
  } catch {
    // Unreadable: the island asks as before.
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }

  return undefined
}

// Codex's approval prompt: the island can allow or deny it; anything else shows Codex's
// own prompt. A session whose approvals go to Codex's automatic reviewer, or that never
// asks, is left to Codex: putting it to the person would add a prompt they turned off.
async function permissionRequest(target, push, sessionId, session, tool, input, event = {}) {
  if (session.source === 'codex') {
    const mode = codexReviewer(event)
    if (mode && ((mode.reviewer && mode.reviewer !== 'user') || mode.policy === 'never')) return 0
  }
  const decision = await ask(target, push, {
    id: `${sessionId}:${Date.now()}`,
    sessionId,
    source: session.source,
    project: session.project,
    tool,
    ...permission(tool, input),
  })
  if (decision !== 'allow' && decision !== 'always' && decision !== 'deny') return 0
  const behavior = decision === 'deny' ? { behavior: 'deny', message: 'Denied from the island.' } : { behavior: 'allow' }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: behavior } }))

  return 0
}

// Grok's PreToolUse gate: a block is exit 2 with Grok's deny JSON; anything else lets
// Grok's own permissions decide.
async function gateCall(target, push, sessionId, session, tool, input) {
  const decision = await ask(target, push, {
    id: `${sessionId}:${Date.now()}`,
    sessionId,
    source: session.source,
    project: session.project,
    tool,
    canAllow: false,
    ...permission(tool, input),
  })
  if (decision !== 'deny') return 0
  process.stdout.write(JSON.stringify({ decision: 'deny', reason: 'Blocked from the island.' }))

  return 2
}

main().then(
  code => process.exit(code),
  () => process.exit(0),
)
