'use strict'

// Wires the agents into a throwaway home folder, never the real one.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createAgents } = require('../agents')

function setup(dirs, cli = ['grok']) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'island-home-'))
  for (const dir of dirs) fs.mkdirSync(path.join(home, dir), { recursive: true })
  const agents = createAgents({
    home,
    sources: { hook: path.join(__dirname, '..', '..', 'adapters', 'grok', 'island-hook.js'), opencode: path.join(__dirname, '..', '..', 'adapters', 'opencode', 'agent-island.js') },
    runner: { command: 'C:/Program Files/nodejs/node.exe' },
    platform: 'win32',
    scripts: path.join(home, '.claude', 'island', 'agents'),
    hasCli: name => cli.includes(name),
  })

  return { home, agents, read: rel => fs.readFileSync(path.join(home, rel), 'utf8') }
}

test('only installed agents are wired, each in its own way', () => {
  const { home, agents, read } = setup(['.grok', '.copilot', '.config/opencode', '.cursor'])
  agents.connect()
  const grok = JSON.parse(read('.grok/hooks/agent-island.json'))
  assert.deepEqual(grok.hooks.Notification[0].hooks[0].args.slice(1), ['--agent=grok'])
  const copilot = JSON.parse(read('.copilot/hooks/agent-island.json'))
  assert.equal(copilot.version, 1)
  assert.match(copilot.hooks.agentStop[0].powershell, /island-hook\.cmd' --agent=copilot --event=agentStop$/)
  assert.match(read('.config/opencode/plugins/agent-island.js'), /export const AgentIsland/)
  assert.match(read('.claude/island/agents/island-hook.cmd'), /"C:\/Program Files\/nodejs\/node.exe" "%~dp0island-hook.js" %\*/)
  assert.equal(fs.existsSync(path.join(home, '.codex', 'hooks.json')), false)
  const status = id => agents.status(agents.agents.find(a => a.id === id))
  assert.deepEqual(['grok', 'codex', 'copilot', 'opencode', 'cursor', 'gemini'].map(status), ['ready', 'missing', 'ready', 'ready', 'detected', 'missing'])
})

test('Codex: its shared hooks file keeps every other entry, and gets them back when turned off', () => {
  const { home, agents, read } = setup(['.codex'])
  const other = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify-done' }] }] }, note: 'keep me' }
  fs.writeFileSync(path.join(home, '.codex', 'hooks.json'), JSON.stringify(other))
  agents.connect()
  agents.connect()
  const merged = JSON.parse(read('.codex/hooks.json'))
  assert.equal(merged.note, 'keep me')
  assert.equal(merged.hooks.Stop.length, 2)
  assert.equal(merged.hooks.Stop[0].hooks[0].command, 'notify-done')
  assert.equal(merged.hooks.PermissionRequest[0].hooks[0].timeout, 95)
  assert.deepEqual(JSON.parse(read('.codex/hooks.json.island-backup')), other)
  agents.connect({ codex: false })
  assert.deepEqual(JSON.parse(read('.codex/hooks.json')), other)
})

test('turning an agent off takes its file away', () => {
  const { home, agents } = setup(['.grok'])
  agents.connect()
  agents.connect({ grok: false })
  assert.equal(fs.existsSync(path.join(home, '.grok', 'hooks', 'agent-island.json')), false)
  assert.equal(agents.status(agents.agents[0], { grok: false }), 'off')
})

test('a ~/.grok folder without the grok CLI is not Grok Build: nothing is wired, an old hook goes', () => {
  const { home, agents } = setup(['.grok/hooks'], [])
  fs.writeFileSync(path.join(home, '.grok', 'hooks', 'agent-island.json'), '{"hooks":{"Stop":[{"hooks":[{"command":"x","args":["island-hook.js"]}]}]}}')
  agents.connect()
  assert.equal(fs.existsSync(path.join(home, '.grok', 'hooks', 'agent-island.json')), false)
  assert.equal(agents.status(agents.agents[0]), 'missing')
})

test('Grok Bot is an app: found where it installs, never wired', () => {
  const { home, agents } = setup([])
  const grokbot = agents.agents.find(a => a.id === 'grokbot')
  assert.equal(agents.status(grokbot), 'missing')
  fs.mkdirSync(path.join(home, 'AppData', 'Local', 'Programs', 'Grok Bot'), { recursive: true })
  fs.writeFileSync(path.join(home, 'AppData', 'Local', 'Programs', 'Grok Bot', 'Grok Bot.exe'), '')
  agents.connect()
  assert.equal(agents.status(grokbot), 'app')
  assert.match(agents.appPath(grokbot), /Grok Bot\.exe$/)
})
