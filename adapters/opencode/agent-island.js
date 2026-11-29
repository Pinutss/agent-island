// OpenCode → Agent Island: an OpenCode plugin (dropped in ~/.config/opencode/plugins by
// the island). It runs inside OpenCode and talks to the island's local hub directly:
// sessions, the tool at work, the end of a turn, and permission requests, which the
// island can allow or deny. Without an island, every call fails fast and OpenCode asks
// as usual.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const hubFile = () => process.env.ISLAND_HUB_FILE ?? path.join(os.homedir(), '.claude', 'island', 'island.json')
const SILENCE_MS = 30 * 60_000
const WAIT_S = 20
const DECISION_TIMEOUT_MS = 85_000

function hub() {
  try {
    const { port, token } = JSON.parse(fs.readFileSync(hubFile(), 'utf8'))

    return typeof port === 'number' && typeof token === 'string' ? { url: `http://127.0.0.1:${port}`, token } : undefined
  } catch {
    return undefined
  }
}

async function call(route, method = 'GET', body, timeoutMs = 2000) {
  const target = hub()
  if (!target) return undefined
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
  const line = String(value ?? '').replace(/\s+/g, ' ').trim()

  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
const base = p => String(p).split(/[\\/]/).filter(Boolean).pop() ?? p

function activity(tool, args) {
  const name = String(tool ?? '').toLowerCase()
  const arg = args?.command ?? args?.filePath ?? args?.file_path ?? args?.path ?? args?.pattern ?? args?.url ?? ''
  const key = /bash|shell/.test(name) ? 'bash' : /edit|patch/.test(name) ? 'edit' : /write/.test(name) ? 'write' : /read/.test(name) ? 'read' : /grep/.test(name) ? 'grep' : /glob|list/.test(name) ? 'glob' : /fetch|web/.test(name) ? 'fetch' : 'tool'
  const shown = key === 'bash' || key === 'grep' || key === 'glob' || key === 'fetch' ? short(arg, 60) : base(arg)

  return shown && key !== 'tool' ? { icon: '🛠️', key, arg: shown, label: `${tool} ${shown}` } : { icon: '🛠️', key: 'tool', label: short(tool, 40) }
}

export const AgentIsland = async ({ directory }) => {
  const project = base(directory) || 'opencode'
  const sessionOf = id => `opencode:${id}`
  const push = (id, extra) => call('/v1/session', 'POST', { sessionId: sessionOf(id), source: 'opencode', cwd: directory, project, staleAfterMs: SILENCE_MS, updatedAt: Date.now(), ...extra })

  return {
    event: async ({ event }) => {
      const props = event?.properties ?? {}
      switch (event?.type) {
        case 'session.created':
          if (props.info?.id) await push(props.info.id, { phase: 'idle', startedAt: Date.now(), waiting: 0, agents: [], title: short(props.info.title, 90) })
          break
        case 'session.status':
          if (props.sessionID && props.status?.type === 'busy') await push(props.sessionID, { phase: 'thinking', finishedAt: null, outcome: null, summary: null })
          break
        case 'session.idle':
          if (props.sessionID) await push(props.sessionID, { phase: 'idle', activity: null, finishedAt: Date.now(), outcome: 'done' })
          break
        case 'session.deleted':
          if (props.info?.id) await call('/v1/session/end', 'POST', { sessionId: sessionOf(props.info.id) })
          break
      }
    },
    'chat.message': async input => {
      if (input?.sessionID) await push(input.sessionID, { phase: 'thinking', actions: 0, finishedAt: null, outcome: null, summary: null, ...(input.model?.modelID ? { model: input.model.modelID } : {}) })
    },
    'tool.execute.before': async (input, output) => {
      if (input?.sessionID) await push(input.sessionID, { phase: 'tool', tick: 'action', activity: activity(input.tool, output?.args) })
    },
    // OpenCode is about to ask: the island gets the question first.
    'permission.ask': async (request, output) => {
      const id = `opencode:${request.sessionID}:${request.id}`
      const created = await call('/v1/permission', 'POST', {
        id,
        sessionId: sessionOf(request.sessionID),
        source: 'opencode',
        project,
        tool: request.type,
        title: short(request.title, 200) || `Use ${request.type}?`,
        kind: 'command',
        body: Array.isArray(request.pattern) ? request.pattern.join('\n') : String(request.pattern ?? request.title ?? ''),
      })
      if (!created?.ok) return
      await push(request.sessionID, { waiting: 1 })
      let decision
      const deadline = Date.now() + DECISION_TIMEOUT_MS
      while (!decision && Date.now() < deadline) {
        const reply = await call(`/v1/permission/${encodeURIComponent(id)}?wait=${WAIT_S}`, 'GET', undefined, (WAIT_S + 5) * 1000)
        if (!reply || (reply.status !== 200 && reply.status !== 204)) break
        if (reply.status === 200) decision = (await reply.json()).decision
      }
      if (!decision) await call(`/v1/permission/${encodeURIComponent(id)}`, 'DELETE')
      await push(request.sessionID, { waiting: 0 })
      if (decision === 'allow' || decision === 'always') output.status = 'allow'
      else if (decision === 'deny') output.status = 'deny'
    },
  }
}
