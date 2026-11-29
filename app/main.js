'use strict'

const { app, BrowserWindow, Menu, Notification, Tray, globalShortcut, ipcMain, nativeImage, nativeTheme, screen, shell } = require('electron')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHub } = require('./hub')
const { createAgents } = require('./agents')
const { scanServers } = require('./servers')

// Agent Island: an always-on-top pill at the top of the screen for every Claude Code
// session on this machine. The bridge mod in each session talks to the hub started
// here; the address and token are written to ~/.claude/island/island.json.

const DIR = path.join(os.homedir(), '.claude', 'island')
const HUB_FILE = path.join(DIR, 'island.json')
const CONFIG_FILE = path.join(DIR, 'config.json')
// How to start this island again: the bridge mod reads it to open the island when a
// Claude Code session starts and none is running.
const LAUNCH_FILE = path.join(DIR, 'launch.json')
// The other coding agents (agents.js) are wired at launch and checked again this often,
// so one installed later is picked up without a restart.
const AGENT_CHECK_MS = 5 * 60_000
const AGENT_NAMES = { grokbot: 'Grok Bot', grok: 'Grok Build', codex: 'Codex', copilot: 'GitHub Copilot CLI', opencode: 'OpenCode', cursor: 'Cursor', gemini: 'Gemini', windsurf: 'Windsurf', kilo: 'Kilo Code' }
const PORT = 47823
// Where the island can rest: the top, middle or bottom of the screen, on the left, in
// the centre or on the right. The page shows them while the island is held, and a drop
// lands on the nearest.
const ANCHORS = [
  'top-left',
  'top-center',
  'top-right',
  'middle-left',
  'middle-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
]
const SKIN_NAMES = {
  en: ['Classic', 'Explorer', 'Wizard', 'Builder', 'DJ', 'Monarch', 'Ninja', 'Chef', 'Pirate', 'Inventor'],
  fr: ['Classique', 'Explorateur', 'Mage', 'Bâtisseur', 'DJ', 'Monarque', 'Ninja', 'Chef', 'Pirate', 'Inventeur'],
}
const SKIN_COUNT = 10

// The app's own words (tray menu, notifications); the page has its own in renderer/i18n.js.
const WORDS = {
  en: {
    show: 'Show the island',
    style: 'Style',
    attached: 'Attached to the screen edge',
    floating: 'Floating',
    pet: 'Desktop companion (above the taskbar)',
    sounds: 'Sounds',
    theme: 'Theme',
    dark: 'Dark',
    light: 'Light',
    system: 'Follow Windows',
    language: 'Language',
    companion: 'Companion',
    tuck: 'Tuck into a notch when idle',
    reset: 'Back to the top centre',
    screen: 'Screen',
    screenN: 'Screen {n} ({w}×{h})',
    notifications: 'Notifications',
    startup: process.platform === 'darwin' ? 'Open at login' : 'Start with Windows',
    withClaude: 'Open with Claude Code',
    agents: 'Coding agents',
    agentMissing: '{name} (not installed)',
    quit: 'Quit',
    'notify.plan': '{project} has a plan to review',
    'notify.question': '{project} has a question',
    'notify.permission': '{project} is waiting for you',
    'notify.done': '{project} is done',
    'notify.doneBody': 'Finished. Click to go back to it.',
  },
  fr: {
    show: 'Afficher l’île',
    style: 'Style',
    attached: 'Collée au bord de l’écran',
    floating: 'Flottante',
    pet: 'Compagnon de bureau (au-dessus de la barre des tâches)',
    sounds: 'Sons',
    theme: 'Thème',
    dark: 'Sombre',
    light: 'Clair',
    system: 'Comme Windows',
    language: 'Langue',
    companion: 'Compagnon',
    tuck: 'Se replier en encoche quand elle est inactive',
    reset: 'Remettre en haut au centre',
    screen: 'Écran',
    screenN: 'Écran {n} ({w}×{h})',
    notifications: 'Notifications',
    startup: process.platform === 'darwin' ? 'Ouvrir à la connexion' : 'Lancer au démarrage de Windows',
    withClaude: 'Ouvrir avec Claude Code',
    agents: 'Agents de code',
    agentMissing: '{name} (non installé)',
    quit: 'Quitter',
    'notify.plan': '{project} a un plan à valider',
    'notify.question': '{project} a une question',
    'notify.permission': '{project} attend ton accord',
    'notify.done': '{project} a terminé',
    'notify.doneBody': 'Terminé. Clique pour y retourner.',
  },
}

function w(key, vars = {}) {
  const text = (WORDS[config?.lang] ?? WORDS.en)[key] ?? WORDS.en[key]

  return text.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''))
}

if (!app.requestSingleInstanceLock()) app.quit()
// Never let Chromium treat the island as hidden or in the background, however long it
// stays untouched: its timers and frames would slow down and hovering would lag.
app.commandLine.appendSwitch('disable-renderer-backgrounding')
// The companion's soft sounds play without a click first.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

let win
let tray
let hub
let config
let state = { sessions: [], permissions: [] }
let servers = []
let hubPort = PORT
let shortcutsOn = false
const notified = new Set()

function loadConfig() {
  let saved = {}
  try {
    // A BOM (Windows editors, PowerShell) would make the whole file unreadable.
    saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    // First launch.
  }
  const today = new Date().toISOString().slice(0, 10)
  const days = Array.isArray(saved.days) ? saved.days : []
  if (!days.includes(today)) days.push(today)

  return {
    skin: Number.isInteger(saved.skin) ? saved.skin : 0,
    name: typeof saved.name === 'string' && saved.name ? saved.name : 'Clawd',
    style: ['floating', 'pet'].includes(saved.style) ? saved.style : 'attached',
    outfit: typeof saved.outfit === 'string' ? saved.outfit : '',
    sounds: saved.sounds !== false,
    theme: ['light', 'system'].includes(saved.theme) ? saved.theme : 'dark',
    lang: saved.lang === 'fr' ? 'fr' : 'en',
    anchor: ANCHORS.includes(saved.anchor) ? saved.anchor : 'top-center',
    display: Number.isInteger(saved.display) ? saved.display : undefined,
    tuck: saved.tuck !== false,
    notify: saved.notify !== false,
    withClaude: saved.withClaude !== false,
    // Which agents the island wires, all of them unless turned off (`grok` was the first).
    agents: { ...(saved.grok === false ? { grok: false } : {}), ...(saved.agents && typeof saved.agents === 'object' ? saved.agents : {}) },
    // Unset until chosen in the menu (or in config.json): then applied at each launch.
    startup: typeof saved.startup === 'boolean' ? saved.startup : undefined,
    days: days.slice(-400),
  }
}

function log(line) {
  try {
    const file = path.join(DIR, 'island.log')
    if (fs.existsSync(file) && fs.statSync(file).size > 256 * 1024) fs.renameSync(file, `${file}.old`)
    fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // Logging never stops the island.
  }
}

function saveConfig() {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2))
}

// Bond levels unlock outfits (renderer/outfits.js draws them, at these same levels).
const OUTFIT_LEVELS = { bow: 2, glasses: 4, scarf: 6, flowers: 7, beanie: 8, pumpkin: 9, crown: 10 }

function companion() {
  const level = Math.min(10, config.days.length)
  const outfit = OUTFIT_LEVELS[config.outfit] <= level ? config.outfit : ''

  return { skin: config.skin, name: config.name, level, days: config.days.length, skinName: SKIN_NAMES[config.lang][config.skin], outfit }
}

function theme() {
  if (config.theme === 'system') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light'

  return config.theme
}

function publish() {
  if (!win || win.isDestroyed()) return
  const [vertical, horizontal] = config.anchor.split('-')
  win.webContents.send('island:state', {
    ...state,
    servers,
    companion: companion(),
    style: config.style,
    theme: theme(),
    lang: config.lang,
    placement: { vertical, horizontal },
    area: area(),
    tuck: config.tuck,
    providers: providers(),
    sounds: config.sounds,
  })
}

function setLang(next) {
  if (!['en', 'fr'].includes(next)) return
  config.lang = next
  saveConfig()
  publish()
  tray?.setContextMenu(buildMenu())
}

function setTheme(next) {
  if (!['dark', 'light', 'system'].includes(next)) return
  config.theme = next
  saveConfig()
  publish()
  tray?.setContextMenu(buildMenu())
}

// Desktop agent apps (Grok Bot) that are running, by id, with their process ids.
let runningApps = {}

function appProcesses(exe) {
  const name = path.basename(exe).replace(/\.app$/, '')
  return new Promise(resolve => {
    const child = require('child_process')
    if (process.platform === 'win32') {
      child.execFile('tasklist', ['/fo', 'csv', '/nh', '/fi', `IMAGENAME eq ${name}`], { windowsHide: true, timeout: 5000 }, (error, stdout) => {
        if (error) return resolve([])
        resolve(String(stdout).split(/\r?\n/).map(line => Number(line.split('","')[1])).filter(n => Number.isInteger(n) && n > 0))
      })
    } else {
      child.execFile('pgrep', ['-x', name], { timeout: 5000 }, (_error, stdout) => resolve(String(stdout ?? '').split(/\s+/).map(Number).filter(n => n > 0)))
    }
  })
}

async function refreshApps() {
  const next = {}
  for (const agent of agents?.agents ?? []) {
    const exe = agent.kind === 'app' ? agents.appPath(agent) : undefined
    if (!exe) continue
    const pids = await appProcesses(exe)
    if (pids.length) next[agent.id] = pids
  }
  if (JSON.stringify(next) === JSON.stringify(runningApps)) return
  runningApps = next
  publish()
}

// Brings a desktop agent app forward, or opens it when it is closed.
function openAgentApp(id) {
  const agent = agents?.agents.find(a => a.id === id && a.kind === 'app')
  const exe = agent && agents.appPath(agent)
  if (!exe) return
  if (runningApps[id]?.length) focusPids(runningApps[id], id)
  else void shell.openPath(exe)
}

async function refreshServers() {
  void refreshApps()
  try {
    const found = await scanServers({ skipPort: hubPort })
    if (JSON.stringify(found) === JSON.stringify(servers)) return
    servers = found
    publish()
  } catch (error) {
    log(`server scan: ${error.message}`)
  }
}

// Ctrl+Y / Ctrl+N answer the oldest request, and are taken only while one waits.
function updateShortcuts() {
  // Not for a request the island can only block (Grok): Ctrl+Y would mean nothing there.
  const pending = state.permissions.some(p => (p.type ?? 'permission') === 'permission' && p.canAllow !== false)
  if (pending === shortcutsOn) return
  shortcutsOn = pending
  if (!pending) {
    globalShortcut.unregister('CommandOrControl+Y')
    globalShortcut.unregister('CommandOrControl+N')

    return
  }
  globalShortcut.register('CommandOrControl+Y', () => answerFirst('allow'))
  globalShortcut.register('CommandOrControl+N', () => answerFirst('deny'))
}

// Questions and plans are never answered by the allow/deny shortcuts.
function answerFirst(decision) {
  const first = state.permissions.find(p => (p.type ?? 'permission') === 'permission')
  if (first) hub.decide(first.id, decision)
}

function notifyNew() {
  for (const request of state.permissions) {
    if (notified.has(request.id)) continue
    notified.add(request.id)
    if (config.notify && Notification.isSupported()) {
      const note = new Notification({
        title: w(`notify.${request.type === 'plan' || request.type === 'question' ? request.type : 'permission'}`, { project: request.project ?? 'Claude Code' }),
        body: request.title ?? request.tool,
        silent: false,
      })
      note.on('click', () => focusSession(request.sessionId))
      note.show()
    }
  }
  // A session a person drives that has just finished its turn.
  for (const s of state.sessions ?? []) {
    if (s.outcome !== 'done' || typeof s.finishedAt !== 'number' || s.automated) continue
    const key = `${s.sessionId}:${s.finishedAt}`
    if (notified.has(key)) continue
    notified.add(key)
    if (Date.now() - s.finishedAt > 30_000 || !config.notify || !Notification.isSupported()) continue
    const note = new Notification({ title: w('notify.done', { project: s.project ?? 'Claude Code' }), body: s.summary || w('notify.doneBody'), silent: true })
    note.on('click', () => focusSession(s.sessionId))
    note.show()
  }
}

// Brings a session's window forward: the nearest of its engine's ancestors that has a
// window (the terminal, the editor or the desktop app). On Windows the ALT tap lets a
// background app hand the focus over, as Windows otherwise refuses.
const FOCUS_WINDOWS = `
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class IslandFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
}
'@
$all = @{}; Get-CimInstance Win32_Process | ForEach-Object { $all[[int]$_.ProcessId] = [int]$_.ParentProcessId }
$tried = @{}
foreach ($start in ($env:ISLAND_PIDS -split ',')) {
  $p = [int]$start
  for ($i = 0; $i -lt 12 -and $p -and -not $tried[$p]; $i++) {
    $tried[$p] = $true
    $proc = Get-Process -Id $p -ErrorAction SilentlyContinue
    if ($proc -and $proc.MainWindowHandle -ne 0) {
      $h = $proc.MainWindowHandle
      if ([IslandFocus]::IsIconic($h)) { [IslandFocus]::ShowWindowAsync($h, 9) | Out-Null }
      [IslandFocus]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero); [IslandFocus]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
      [IslandFocus]::SetForegroundWindow($h) | Out-Null
      'ok'; exit
    }
    $p = $all[$p]
  }
}
'none'
`
const FOCUS_MAC = 'for p in $(echo "$ISLAND_PIDS" | tr "," " "); do while [ -n "$p" ] && [ "$p" != 1 ]; do osascript -e "tell application \\"System Events\\" to set frontmost of (first process whose unix id is $p) to true" >/dev/null 2>&1 && exit 0; p=$(ps -o ppid= -p $p | tr -d " "); done; done; exit 1'

function focusSession(sessionId) {
  const s = (state.sessions ?? []).find(x => x.sessionId === sessionId)
  focusPids(s?.pids ?? [], sessionId)
}

function focusPids(list, label) {
  const sessionId = label
  const pids = list.filter(n => Number.isInteger(n) && n > 1)
  if (pids.length === 0) return
  const env = { ...process.env, ISLAND_PIDS: pids.join(',') }
  const done = (error, stdout) => log(`focus ${sessionId}: ${error ? error.message : String(stdout).trim()}`)
  if (process.platform === 'win32') {
    require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', FOCUS_WINDOWS], { env, windowsHide: true, timeout: 20_000 }, done)
  } else if (process.platform === 'darwin') {
    require('child_process').execFile('/bin/sh', ['-c', FOCUS_MAC], { env, timeout: 10_000 }, done)
  }
}

function anchorDisplay() {
  return screen.getAllDisplays().find(d => d.id === config.display) ?? screen.getPrimaryDisplay()
}

// The window covers the whole screen, transparent and click-through: the island moves
// inside the page (on the GPU), never the window. The page gets the work area (the
// screen minus the taskbar) in its own coordinates.
function area() {
  const { bounds, workArea } = anchorDisplay()

  return { x: workArea.x - bounds.x, y: workArea.y - bounds.y, width: workArea.width, height: workArea.height }
}

function place() {
  win.setBounds(anchorDisplay().bounds)
  publish()
}

function createWindow() {
  win = new BrowserWindow({
    ...anchorDisplay().bounds,
    enableLargerThanScreen: true,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The island sits idle for long stretches: a throttled page would answer the
      // pointer late.
      backgroundThrottling: false,
    },
  })
  place()
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // Clicks pass through the transparent window except over the island itself.
  win.setIgnoreMouseEvents(true, { forward: true })
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
  win.once('ready-to-show', () => win.showInactive())
  win.webContents.on('console-message', event => {
    if (event.level === 'error' || event.level === 'warning') log(`page ${event.level}: ${event.message}`)
  })
  win.webContents.on('render-process-gone', (_event, details) => log(`page gone: ${details.reason}`))
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  screen.on('display-metrics-changed', place)
}

// A 16x16 Clawd, drawn pixel by pixel, doubled for the tray.
function trayIcon() {
  const art = [
    '................',
    '................',
    '................',
    '................',
    '...##########...',
    '...##########...',
    '...##K####K##...',
    '.####K####K####.',
    '.##############.',
    '...##########...',
    '...##########...',
    '...#.#....#.#...',
    '...#.#....#.#...',
    '................',
    '................',
    '................',
  ]
  const scale = 2
  const size = 16 * scale
  const buffer = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cell = art[Math.floor(y / scale)][Math.floor(x / scale)]
      const offset = (y * size + x) * 4
      // BGRA, as the platform's bitmaps are laid out.
      const [b, g, r, a] = cell === '#' ? [0x57, 0x77, 0xd9, 255] : cell === 'K' ? [0x12, 0x1a, 0x2a, 255] : [0, 0, 0, 0]
      buffer[offset] = b
      buffer[offset + 1] = g
      buffer[offset + 2] = r
      buffer[offset + 3] = a
    }
  }

  return nativeImage.createFromBitmap(buffer, { width: size, height: size })
}

// A packaged app is its own executable; in development it is Electron plus this folder.
const launchArgs = () => (app.isPackaged ? [] : [app.getAppPath()])

function startsAtLogin() {
  return app.getLoginItemSettings({ path: process.execPath, args: launchArgs() }).openAtLogin
}

function setStartup(on) {
  app.setLoginItemSettings({ openAtLogin: on, path: process.execPath, args: launchArgs() })
}

// A script from this checkout's adapters, or from a packaged app's resources.
function adapterSource(...parts) {
  const candidates = [path.join(__dirname, '..', 'adapters', ...parts), path.join(process.resourcesPath ?? '', 'adapters', ...parts)]

  return candidates.find(file => fs.existsSync(file))
}

// Node when it is on PATH (quicker to start); otherwise this app's own runtime as Node.
function nodeRunner() {
  try {
    const found = require('child_process')
      .execFileSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
      .split(/\r?\n/)
      .find(Boolean)
    if (found) return { command: found.trim(), env: undefined }
  } catch {
    // No Node on PATH.
  }

  return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }
}

let agents
function connectAgents() {
  try {
    agents ??= createAgents({
      home: os.homedir(),
      sources: { hook: adapterSource('grok', 'island-hook.js'), opencode: adapterSource('opencode', 'agent-island.js') },
      runner: nodeRunner(),
      scripts: path.join(DIR, 'agents'),
      log,
    })
    agents.connect(config.agents)
  } catch (error) {
    log(`agents not connected: ${error.message}`)
  }
}

// Each agent the island can follow, and how it is connected: live (a session is talking
// to the hub now), ready (installed and wired, nothing open), off (turned off in the
// menu), broken (installed but not wired) or missing (not installed).
let bridgeInstalled = { at: 0, value: false }

function hasBridge() {
  if (Date.now() - bridgeInstalled.at < 10_000) return bridgeInstalled.value
  let value = false
  try {
    const file = path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json')
    const listed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    value = Object.keys(listed.plugins ?? listed).some(key => key.startsWith('island-bridge@'))
  } catch {
    // No plugin list: Claude Code not set up here, or a layout this check does not know.
  }
  bridgeInstalled = { at: Date.now(), value }

  return value
}

function providers() {
  const live = source => (state.sessions ?? []).filter(s => (s.source ?? 'claude-code') === source && !s.isStale).length
  const heard = state.heard ?? {}
  const claude = live('claude-code')
  const others = (agents?.agents ?? [])
    .map(agent => ({ agent, sessions: live(agent.id), state: agents.status(agent, config.agents) }))
    // An agent not installed here is left out, unless it talks to the island anyway.
    .filter(({ state: s, sessions }) => s !== 'missing' || sessions > 0)
    .map(({ agent, sessions, state: s }) => ({
      id: agent.id,
      // An app shows whether it is open; it sends no sessions.
      state: s === 'app' ? (runningApps[agent.id] ? 'running' : 'closed') : sessions > 0 ? 'live' : s,
      sessions,
      heardAt: heard[agent.id],
      ...(s === 'app' ? { openable: true } : {}),
    }))

  return [{ id: 'claude-code', state: claude > 0 ? 'live' : hasBridge() || heard['claude-code'] ? 'ready' : 'broken', sessions: claude, heardAt: heard['claude-code'] }, ...others]
}

function writeLaunch() {
  const argv = [process.execPath, ...launchArgs()]
  const command = argv.map(a => `"${a}"`).join(' ')
  fs.writeFileSync(LAUNCH_FILE, JSON.stringify({ platform: process.platform, argv, command, auto: config.withClaude }, null, 2))
}

function buildMenu() {
  const visible = win && win.isVisible()

  return Menu.buildFromTemplate([
    { label: 'Agent Island', enabled: false },
    { type: 'separator' },
    {
      label: w('show'),
      type: 'checkbox',
      checked: visible,
      click: () => {
        if (win.isVisible()) win.hide()
        else win.showInactive()
        tray.setContextMenu(buildMenu())
      },
    },
    {
      label: w('style'),
      submenu: [
        { label: w('attached'), type: 'radio', checked: config.style === 'attached', click: () => setStyle('attached') },
        { label: w('floating'), type: 'radio', checked: config.style === 'floating', click: () => setStyle('floating') },
        { label: w('pet'), type: 'radio', checked: config.style === 'pet', click: () => setStyle('pet') },
      ],
    },
    {
      label: w('theme'),
      submenu: [
        { label: w('dark'), type: 'radio', checked: config.theme === 'dark', click: () => setTheme('dark') },
        { label: w('light'), type: 'radio', checked: config.theme === 'light', click: () => setTheme('light') },
        { label: w('system'), type: 'radio', checked: config.theme === 'system', click: () => setTheme('system') },
      ],
    },
    {
      label: w('language'),
      submenu: [
        { label: 'English', type: 'radio', checked: config.lang === 'en', click: () => setLang('en') },
        { label: 'Français', type: 'radio', checked: config.lang === 'fr', click: () => setLang('fr') },
      ],
    },
    {
      label: w('companion'),
      submenu: SKIN_NAMES[config.lang].map((name, skin) => ({
        label: name,
        type: 'radio',
        checked: config.skin === skin,
        click: () => {
          config.skin = skin
          saveConfig()
          publish()
        },
      })),
    },
    {
      label: w('tuck'),
      type: 'checkbox',
      checked: config.tuck,
      click: item => {
        config.tuck = item.checked
        saveConfig()
        publish()
      },
    },
    {
      label: w('reset'),
      click: () => {
        config.anchor = 'top-center'
        saveConfig()
        publish()
      },
    },
    ...(screen.getAllDisplays().length > 1
      ? [
          {
            label: w('screen'),
            submenu: screen.getAllDisplays().map((d, i) => ({
              label: w('screenN', { n: i + 1, w: d.size.width, h: d.size.height }),
              type: 'radio',
              checked: anchorDisplay().id === d.id,
              click: () => {
                config.display = d.id
                saveConfig()
                place()
              },
            })),
          },
        ]
      : []),
    {
      label: w('sounds'),
      type: 'checkbox',
      checked: config.sounds,
      click: item => {
        config.sounds = item.checked
        saveConfig()
        publish()
      },
    },
    {
      label: w('notifications'),
      type: 'checkbox',
      checked: config.notify,
      click: item => {
        config.notify = item.checked
        saveConfig()
      },
    },
    {
      label: w('startup'),
      type: 'checkbox',
      checked: startsAtLogin(),
      click: item => {
        config.startup = item.checked
        saveConfig()
        setStartup(item.checked)
      },
    },
    {
      label: w('agents'),
      submenu: (agents?.agents ?? [])
        .filter(agent => agent.kind !== 'detected' && agent.kind !== 'app')
        .map(agent => ({
          label: agents.installed(agent) ? AGENT_NAMES[agent.id] : w('agentMissing', { name: AGENT_NAMES[agent.id] }),
          type: 'checkbox',
          checked: config.agents[agent.id] !== false,
          click: item => {
            config.agents = { ...config.agents, [agent.id]: item.checked }
            saveConfig()
            connectAgents()
            publish()
          },
        })),
    },
    {
      label: w('withClaude'),
      type: 'checkbox',
      checked: config.withClaude,
      click: item => {
        config.withClaude = item.checked
        saveConfig()
        writeLaunch()
      },
    },
    { type: 'separator' },
    { label: w('quit'), click: () => app.quit() },
  ])
}

function setStyle(style) {
  config.style = style
  // The desktop companion stands on the taskbar: bottom right, unless already at the bottom.
  if (style === 'pet' && !config.anchor.startsWith('bottom-')) config.anchor = 'bottom-right'
  saveConfig()
  place()
  publish()
}

function createTray() {
  tray = new Tray(trayIcon())
  tray.setToolTip('Agent Island')
  tray.setContextMenu(buildMenu())
  tray.on('click', () => {
    if (win.isVisible()) win.hide()
    else win.showInactive()
    tray.setContextMenu(buildMenu())
  })
}

ipcMain.on('island:ready', publish)
ipcMain.on('island:hover', (_event, isOver) => {
  if (!win || win.isDestroyed()) return
  win.setIgnoreMouseEvents(!isOver, { forward: true })
  // The page decided (a drop away from the pointer): the next look at the pointer
  // starts from there.
  pointerOver = Boolean(isOver)
})
ipcMain.on('island:rect', (_event, box) => {
  if (box && typeof box.x === 'number') islandRect = box
})

// The pointer is followed from here rather than from the page: a click-through window
// only hears the mouse moves Windows forwards to it, and over a slim notch those come
// late or not at all. Around the notch, a band lets the island open as the pointer
// comes near; open, the band is almost nothing so clicks beside it go through.
const POINTER_MS = 25
const APPROACH_PX = { tucked: 24, folded: 10, open: 3 }
let islandRect
let pointerOver = false

function followPointer() {
  if (!win || win.isDestroyed() || !win.isVisible() || !islandRect) return
  const cursor = screen.getCursorScreenPoint()
  const bounds = win.getBounds()
  const x = cursor.x - bounds.x
  const y = cursor.y - bounds.y
  const r = islandRect
  const band = r.tucked ? APPROACH_PX.tucked : r.open ? APPROACH_PX.open : APPROACH_PX.folded
  // Held, the island trails the pointer: it stays the pointer's until the drop.
  const over = r.dragging || (x >= r.x - band && x <= r.x + r.w + band && y >= r.y - band && y <= r.y + r.h + band)
  if (over === pointerOver) return
  pointerOver = over
  win.setIgnoreMouseEvents(!over, { forward: true })
  win.webContents.send('island:pointer', over)
}
setInterval(followPointer, POINTER_MS)
ipcMain.on('island:decide', (_event, request) => {
  if (request && typeof request.id === 'string') hub.decide(request.id, request.decision, request.answers)
})
ipcMain.on('island:companion', (_event, change) => {
  if (change && Number.isInteger(change.skin) && change.skin >= 0 && change.skin < SKIN_COUNT) config.skin = change.skin
  if (change && typeof change.name === 'string' && change.name.trim()) config.name = change.name.trim().slice(0, 24)
  if (change && typeof change.outfit === 'string' && (change.outfit === '' || OUTFIT_LEVELS[change.outfit] <= companion().level)) config.outfit = change.outfit
  saveConfig()
  publish()
  tray?.setContextMenu(buildMenu())
})

ipcMain.on('island:theme', (_event, next) => setTheme(next))
ipcMain.on('island:focus', (_event, sessionId) => focusSession(String(sessionId)))
ipcMain.on('island:open-agent', (_event, id) => openAgentApp(String(id)))
ipcMain.on('island:anchor', (_event, anchor) => {
  if (!ANCHORS.includes(anchor)) return
  config.anchor = anchor
  saveConfig()
  publish()
})
// Only a port the scan found opens, and only as http://localhost.
ipcMain.on('island:open-server', (_event, port) => {
  if (servers.some(s => s.port === port)) shell.openExternal(`http://localhost:${port}`)
})
nativeTheme.on('updated', () => {
  if (config?.theme === 'system') publish()
})

app.on('second-instance', () => win?.showInactive())

app.whenReady().then(async () => {
  fs.mkdirSync(DIR, { recursive: true })
  config = loadConfig()
  saveConfig()
  if (config.startup !== undefined && config.startup !== startsAtLogin()) setStartup(config.startup)
  writeLaunch()
  connectAgents()
  setInterval(connectAgents, AGENT_CHECK_MS)
  const token = crypto.randomBytes(24).toString('hex')
  hub = createHub({
    token,
    log,
    onChange: snapshot => {
      state = snapshot
      notifyNew()
      updateShortcuts()
      publish()
    },
  })
  const port = await hub.listen(PORT).catch(() => hub.listen(0))
  hubPort = port
  void refreshServers()
  setInterval(refreshServers, 5000)
  fs.writeFileSync(HUB_FILE, JSON.stringify({ port, token, pid: process.pid }), { mode: 0o600 })
  log(`hub listening on 127.0.0.1:${port}`)
  createWindow()
  createTray()
})

app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  hub?.close()
  try {
    const written = JSON.parse(fs.readFileSync(HUB_FILE, 'utf8'))
    if (written.pid === process.pid) fs.unlinkSync(HUB_FILE)
  } catch {
    // Already gone.
  }
})

app.on('window-all-closed', () => {
  // The island lives in the tray; closing its window does not quit it.
})
