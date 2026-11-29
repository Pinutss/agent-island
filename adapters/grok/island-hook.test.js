'use strict'

// Runs island-hook.js as Grok would (event JSON on stdin) against a real hub.
const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHub } = require('../../app/hub')

async function start() {
  const hub = createHub({ token: 'grok-test' })
  const port = await hub.listen(0)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'island-'))
  const file = path.join(dir, 'island.json')
  fs.writeFileSync(file, JSON.stringify({ port, token: 'grok-test' }))

  return { hub, file }
}

// Codex sessions are looked up under CODEX_HOME: an empty one, never the real ~/.codex.
const noCodex = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-'))

function hook(file, event, args = [], env = {}) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(__dirname, 'island-hook.js'), ...args], { env: { ...process.env, CODEX_HOME: noCodex, ISLAND_HUB_FILE: file, ...env } })
    let out = ''
    child.stdout.on('data', d => (out += d))
    child.on('close', code => resolve({ code, out }))
    child.stdin.end(JSON.stringify(event))
  })
}

const base = { sessionId: 'abc', cwd: 'C:/dev/api', workspaceRoot: 'C:/dev/api' }

test('a Grok session shows up with its prompt and its current tool', async () => {
  const { hub, file } = await start()
  await hook(file, { ...base, hookEventName: 'SessionStart' })
  await hook(file, { ...base, hookEventName: 'UserPromptSubmit', prompt: 'Fix the payment tests' })
  const { code } = await hook(file, { ...base, hookEventName: 'PreToolUse', toolName: 'Bash', toolInput: { command: 'npm test' } })
  assert.equal(code, 0)
  const s = hub.snapshot().sessions[0]
  assert.equal(s.source, 'grok')
  assert.equal(s.project, 'api')
  assert.equal(s.title, 'Fix the payment tests')
  assert.deepEqual([s.phase, s.activity.key, s.activity.arg], ['tool', 'bash', 'npm test'])
  await hook(file, { ...base, hookEventName: 'PreToolUse', toolName: 'Read', toolInput: { path: 'a.py' } })
  assert.equal(hub.snapshot().sessions[0].actions, 2)
  await hook(file, { ...base, hookEventName: 'Stop' })
  assert.equal(hub.snapshot().sessions[0].outcome, 'done')
  assert.equal(typeof hub.snapshot().sessions[0].finishedAt, 'number')
  await hook(file, { ...base, hookEventName: 'UserPromptSubmit', prompt: 'Next' })
  assert.deepEqual([hub.snapshot().sessions[0].actions, hub.snapshot().sessions[0].finishedAt], [0, null])
  await hook(file, { ...base, hookEventName: 'SessionEnd' })
  assert.equal(hub.snapshot().sessions.length, 0)
  hub.close()
})

test('with --gate, a block in the island is a deny Grok reads', async () => {
  const { hub, file } = await start()
  const running = hook(file, { ...base, hookEventName: 'PreToolUse', toolName: 'Bash', toolInput: { command: 'rm -rf build' } }, ['--gate=Bash'])
  let request
  for (let i = 0; i < 50 && !request; i++) {
    await new Promise(r => setTimeout(r, 50))
    request = hub.snapshot().permissions[0]
  }
  assert.equal(request.canAllow, false)
  assert.equal(request.body, 'rm -rf build')
  hub.decide(request.id, 'deny')
  const { code, out } = await running
  assert.equal(code, 2)
  assert.deepEqual(JSON.parse(out), { decision: 'deny', reason: 'Blocked from the island.' })
  hub.close()
})

test('a Grok notification asking for permission shows in the island until Grok moves on', async () => {
  const { hub, file } = await start()
  await hook(file, { ...base, hookEventName: 'SessionStart' })
  await hook(file, { ...base, hookEventName: 'Notification', notificationType: 'permission_prompt', message: 'Grok needs your permission to use Bash' })
  const card = hub.snapshot().permissions[0]
  assert.deepEqual([card.type, card.source, card.title], ['notice', 'grok', 'Grok needs your permission to use Bash'])
  assert.equal(hub.snapshot().sessions[0].waiting, 1)
  await hook(file, { ...base, hookEventName: 'Notification', message: 'Task finished' })
  assert.equal(hub.snapshot().permissions.length, 1)
  await hook(file, { ...base, hookEventName: 'PostToolUse', toolName: 'Bash' })
  assert.equal(hub.snapshot().permissions.length, 0)
  assert.equal(hub.snapshot().sessions[0].waiting, 0)
  hub.close()
})

test('without an island, the hook steps aside', async () => {
  const { code, out } = await hook(path.join(os.tmpdir(), 'no-such-island.json'), { ...base, hookEventName: 'PreToolUse', toolName: 'Bash' }, ['--gate=Bash'])
  assert.equal(code, 0)
  assert.equal(out, '')
})

test('Codex: a session shows up, and its permission prompt is answered from the island', async () => {
  const { hub, file } = await start()
  const codex = { session_id: 'c9', cwd: 'C:/dev/shop', model: 'gpt-5-codex' }
  await hook(file, { ...codex, hook_event_name: 'UserPromptSubmit', prompt: 'Write the checkout tests' }, ['--agent=codex'])
  assert.deepEqual([hub.snapshot().sessions[0].source, hub.snapshot().sessions[0].title, hub.snapshot().sessions[0].model], ['codex', 'Write the checkout tests', 'gpt-5-codex'])
  const running = hook(file, { ...codex, hook_event_name: 'PermissionRequest', tool_name: 'shell', tool_input: { command: 'npm test' } }, ['--agent=codex'])
  let request
  for (let i = 0; i < 50 && !request; i++) {
    await new Promise(r => setTimeout(r, 50))
    request = hub.snapshot().permissions[0]
  }
  assert.equal(request.body, 'npm test')
  assert.notEqual(request.canAllow, false)
  hub.decide(request.id, 'allow')
  const { code, out } = await running
  assert.equal(code, 0)
  assert.deepEqual(JSON.parse(out), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } })
  await hook(file, { ...codex, hook_event_name: 'Stop', last_assistant_message: 'All 8 tests pass.' }, ['--agent=codex'])
  assert.deepEqual([hub.snapshot().sessions[0].outcome, hub.snapshot().sessions[0].summary], ['done', 'All 8 tests pass.'])
  hub.close()
})

// A Codex transcript: turn contexts, then a long last line so the latest context is cut
// across the hook's read chunks.
function transcript(home, id, ...reviewers) {
  const dir = path.join(home, 'sessions', '2026', '10', '30')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `rollout-2026-10-30T10-00-00-${id}.jsonl`)
  const turns = reviewers.map(r => JSON.stringify({ type: 'turn_context', payload: { approval_policy: 'on-request', approvals_reviewer: r } }))
  fs.writeFileSync(file, [...turns, JSON.stringify({ type: 'event_msg', payload: { text: 'é'.repeat((1 << 19) - 30) } })].join('\n') + '\n')

  return file
}

test('Codex: a session its automatic reviewer approves is left to Codex', async () => {
  const { hub, file } = await start()
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-'))
  const transcript_path = transcript(home, 'a1', 'user', 'auto_review')
  const event = { session_id: 'a1', transcript_path, cwd: 'C:/dev/shop', hook_event_name: 'PermissionRequest', tool_name: 'shell', tool_input: { command: 'npm test' } }
  const { code, out } = await hook(file, event, ['--agent=codex'])
  assert.deepEqual([code, out, hub.snapshot().permissions.length], [0, '', 0])
  // Found from its id alone when the hook is not given the path.
  const { out: again } = await hook(file, { ...event, transcript_path: undefined }, ['--agent=codex'], { CODEX_HOME: home })
  assert.deepEqual([again, hub.snapshot().permissions.length], ['', 0])
  hub.close()
})

test('Codex: a session whose approvals go to the person still asks the island', async () => {
  const { hub, file } = await start()
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-'))
  transcript(home, 'u1', 'auto_review', 'user')
  const running = hook(file, { session_id: 'u1', cwd: 'C:/dev/shop', hook_event_name: 'PermissionRequest', tool_name: 'shell', tool_input: { command: 'npm test' } }, ['--agent=codex'], { CODEX_HOME: home })
  let request
  for (let i = 0; i < 50 && !request; i++) {
    await new Promise(r => setTimeout(r, 50))
    request = hub.snapshot().permissions[0]
  }
  hub.decide(request.id, 'deny')
  assert.equal(JSON.parse((await running).out).hookSpecificOutput.decision.behavior, 'deny')
  hub.close()
})

test('Copilot: events named on the command line, tools read once they ran', async () => {
  const { hub, file } = await start()
  const copilot = { sessionId: 'p1', cwd: 'C:/dev/blog' }
  await hook(file, { ...copilot, prompt: 'Fix the RSS feed' }, ['--agent=copilot', '--event=userPromptSubmitted'])
  await hook(file, { ...copilot, toolName: 'bash', toolArgs: { command: 'npm run build' } }, ['--agent=copilot', '--event=postToolUse'])
  const s = hub.snapshot().sessions[0]
  assert.deepEqual([s.source, s.title, s.activity.key, s.activity.arg, s.actions], ['copilot', 'Fix the RSS feed', 'bash', 'npm run build', 1])
  await hook(file, { ...copilot, notification_type: 'permission_prompt', message: 'Allow npm publish?' }, ['--agent=copilot', '--event=notification'])
  assert.equal(hub.snapshot().permissions[0].type, 'notice')
  hub.close()
})

test('OpenCode plugin: a session at work, and a permission allowed from the island', async () => {
  const { hub, file } = await start()
  process.env.ISLAND_HUB_FILE = file
  const { AgentIsland } = await import(require('node:url').pathToFileURL(path.join(__dirname, '..', 'opencode', 'agent-island.js')).href)
  const plugin = await AgentIsland({ directory: 'C:/dev/notes' })
  await plugin.event({ event: { type: 'session.created', properties: { info: { id: 'o1', title: 'Tidy the notes' } } } })
  await plugin['tool.execute.before']({ tool: 'bash', sessionID: 'o1', callID: 'x' }, { args: { command: 'npm run lint' } })
  const s = hub.snapshot().sessions[0]
  assert.deepEqual([s.source, s.project, s.title, s.activity.key, s.activity.arg], ['opencode', 'notes', 'Tidy the notes', 'bash', 'npm run lint'])
  const output = { status: 'ask' }
  const asking = plugin['permission.ask']({ id: 'p1', type: 'bash', sessionID: 'o1', title: 'Run npm publish', pattern: 'npm publish', metadata: {}, time: { created: 0 } }, output)
  let request
  for (let i = 0; i < 50 && !request; i++) {
    await new Promise(r => setTimeout(r, 20))
    request = hub.snapshot().permissions[0]
  }
  hub.decide(request.id, 'deny')
  await asking
  assert.equal(output.status, 'deny')
  delete process.env.ISLAND_HUB_FILE
  hub.close()
})
