# Agent Island — for Claude Code

A Dynamic Island for every Claude Code session on your machine. A small pill sits at the top of your screen, always on top. Hover it and it unfolds to show what each session is doing, its subagents, your usage limits and the dev servers you have running. When Claude needs you, it opens by itself: approve a permission with its diff, answer a question, or read a plan, without hunting for the right window.

> Community project, not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic.

## What it does

- **Permissions in one click.** Each request shows its diff or command. **Allow** (`Ctrl+Y`), **Deny** (`Ctrl+N`), **Always** (the same rule Claude's own dialog would save), or **Answer in Claude** to fall back to the usual dialog.
- **Questions.** When Claude asks you something (`AskUserQuestion`), pick an option, tick several on a multiple-choice question, or type your own answer. It goes straight back to Claude.
- **Plans.** A plan waiting for approval is shown in full in the island, while you approve it in Claude (only Claude's own dialog can approve a plan).
- **Sessions at work.** Every session that is thinking, running a tool, waiting for you or running subagents, with its current action and model.
- **Progress, 0 to 100 %.** Measured from the session's task list (TodoWrite, the desktop app's plan, TaskCreate/TaskUpdate) and shown as `3/7`; otherwise estimated from the turn's actions (marked `~`, capped at 90 %). 100 % only when the turn really ends. A thin line along the folded pill shows the average.
- **Usage limits.** Your 5-hour and 7-day windows, with when they reset.
- **Dev servers.** Ports held by node, python, bun and the like, named after what runs them (vite, next, uvicorn…). Click one to open it.
- **A companion.** A pixel-art critter in ten skins that hops when a session needs you. It earns outfits as you use it (bow tie, round glasses, scarf, flower crown, beanie, pumpkin hat, golden crown), waves hello, chirps when an agent needs you (tray menu: **Sounds**), and can be renamed with a click. The **Desktop pet** style keeps only the companion, standing on the taskbar with a badge.
- **Go to a session.** The ↗ button, and **Go** on a session that just finished, brings its window forward: the terminal, editor or desktop app it runs in. Finish and request notifications do the same on click.
- **Every agent, side by side.** Tabs filter sessions by agent; requests always show, whatever the tab. A **Connections** row shows each agent's state.
- **Dark and light themes.** Anthracite dark by default, light, or follow Windows.
- **Put it anywhere.** Drag the pill: the spots it can dock to light up, and it springs to the nearest. On the left or right edge it turns into a slim vertical pill, so it never covers your browser tabs.
- **Other coding agents.** Codex, GitHub Copilot CLI, OpenCode and Grok Build are wired automatically when installed (see below).
- **Soft, rounded look.** Nunito, a rounded font bundled with the app (SIL OFL), so it renders the same offline.

The island only steps in where Claude would have asked you anyway: your permission rules and mode (auto mode included) decide first. Sessions driven by a program (Agent SDK, `claude -p`, bots) keep their own permission handling and are only shown, marked "Bot"; set `CLAUDE_ISLAND_PERMISSIONS=off` to keep any session away from the island. With the island closed, Claude Code behaves exactly as before.

## How it works

Two parts:

- `bridge/` is a Claude Code plugin (`island-bridge`) loaded in every session. It sends the session's state to the island and, when Claude is about to ask you for something, asks the island first.
- `app/` is the desktop app (Electron). It draws the island and runs a small hub on `127.0.0.1:47823`, guarded by a random token written to `~/.claude/island/island.json` at each launch. Requests from a web browser are refused.

Unanswered requests go back to Claude's own dialog after 90 seconds.

## Install

Requirements: Windows 10/11 (macOS should work but is untested; the dev-server list is Windows-only for now), Node.js 20+, Claude Code.

1. Get the app and start it:

   ```
   git clone https://github.com/Pinutss/agent-island
   cd agent-island/app
   npm install
   npm start
   ```

   On Windows you can then double-click `Start Agent Island.cmd`.

2. Install the plugin for every Claude Code session:

   ```
   claude plugin install island-bridge --marketplace Pinutss/agent-island
   ```

   or, at the prompt of a terminal session, `/plugin install island-bridge --marketplace Pinutss/agent-island` (answer `y` to add the marketplace, then pick the user scope). Sessions already open pick it up after `/reload-plugins`.

Right-click the tray icon for the theme, the companion, notifications, the island style (attached or floating), **Start with Windows** (**Open at login** on macOS) and **Open with Claude Code**.

**Opens by itself.** At each launch the island writes its own command to `~/.claude/island/launch.json`. When a Claude Code session starts (desktop app or terminal) and no island answers, the plugin starts it again from that file, at most once every 5 minutes per session. On Windows it goes through WMI, so the island is not a child of Claude and closing Claude no longer closes it. Untick **Open with Claude Code** to turn this off. Start the island once by hand so the file exists.

The interface is in English by default; switch to French from the tray menu (**Language**). Translations are welcome in `app/renderer/i18n.js`.

## Other coding agents

At launch, then every 5 minutes, the island wires the agents installed on the machine (`app/agents.js`). Untick one in the tray menu (**Coding agents**) and the island takes its own entries away, leaving everything else untouched.

| Agent | How | Requests |
|---|---|---|
| Codex | entries added to `~/.codex/hooks.json`, others kept, one `.island-backup` | **allow / deny from the island** |
| GitHub Copilot CLI | `~/.copilot/hooks/agent-island.json` | shown, answered in Copilot |
| OpenCode | plugin `~/.config/opencode/plugins/agent-island.js` | **allow / deny from the island** |
| Grok Build (the `grok` CLI) | `~/.grok/hooks/agent-island.json`, only when the CLI is installed | shown, answered in Grok |
| Grok Bot (desktop app) | nothing to wire: its bots run in xAI's cloud and share no events. Shown open or closed; a click opens it | — |
| Cursor, Gemini, Windsurf, Kilo | detected only: their hooks live in shared settings | — |

All go through `adapters/grok/island-hook.js --agent=<id>`, except OpenCode, which has its plugin (`adapters/opencode`). Codex asks once to trust new hooks (`/hooks`). A Codex session whose approvals go to its automatic reviewer (`approvals_reviewer = auto_review`) or that never asks (`approval_policy = never`) is left to Codex: its hook input does not say so, so the island reads it from the session's last recorded turn. With `--gate=Bash`, Grok's `PreToolUse` calls are put to the island, which offers **Block** or **Let Grok decide**.

## Develop

- Hub, agent and adapter tests: `cd app && npm test`
- Plugin tests: `claude plugin test bridge`
- The companion (mascots, skins, outfits): `app/renderer/mascot.js` and `app/renderer/outfits.js`.

## License

MIT
