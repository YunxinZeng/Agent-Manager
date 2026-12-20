# Agent Manager

**Computer use on a separate Windows desktop. Your mouse stays yours.**

Keep working or playing a game on your main desktop while an agent operates supported apps in a Windows child session. The agent has its own pointer, keyboard focus and windows. Watch the live desktop in the dashboard or pop it out into a separate viewer. Close the preview and the session stays open.

[Download for Windows x64](https://github.com/YunxinZeng/Agent-Manager/releases/latest) · [简体中文](README.zh-CN.md) · [MIT license](LICENSE)

![Agent Manager in English showing the Windows desktop launcher, game mode and independent planner and executor controls](docs/dashboard-en.png)

### Inside the Windows desktop

![Windows child desktop in the panel with its own taskbar, pointer and Calculator](docs/windows-desktop.png)

*Real Windows session captured during the v0.4 manual control test. The operator clicked 7 × 6 in the panel. Calculator displayed 42 while the main desktop retained its pointer and focus. The earlier panel shown here is in Chinese.*

## How desktop isolation works

1. **Open a Windows desktop.** Create it before assigning work. Windows handles sign-in in its own security dialog. You do not need a virtual machine.
2. **Assign an agent and a model.** Choose the execution desktop explicitly. Supported computer-use actions run inside that session. If the session becomes unavailable, the manager stops those actions instead of redirecting them to your main desktop.
3. **Watch or take control.** The live view is read-only by default. When the desktop is idle, take exclusive control from the panel. Other viewers stay read-only until you release it.
4. **Leave the session running.** Finishing a job or closing a preview keeps your apps open. Save your work before signing out.

**Game mode** holds new jobs that could compete for GPU resources or run through unverified external automation. It does not stop applications already running. Windows sign-in itself can briefly take focus.

## Coordinate agents in one dashboard

| Feature | What you can do |
| --- | --- |
| Multi-agent collaboration | Pick different planners and executors. For example, let Codex draft instructions, review them, then send the approved task to a local model. |
| Skill management | Write reusable instructions, assign them to specific agents and keep a copy with each task. |
| MCP connections | Inspect the built-in stdio configurations and independently enable or disable incoming requests from the general MCP bridge and WorkBuddy. |
| Projects | Group tasks by project, filter the workspace and review each run in its own directory. |
| Review | Inspect results, compare exact expected text, accept work or return it for changes. |
| English and Chinese | Switch languages in the top bar. The manager remembers your choice across restarts. |

![English MCP connection controls for Codex and WorkBuddy](docs/mcp-en.png)

## Get started

Download the **Windows x64 ZIP** from [Releases](https://github.com/YunxinZeng/Agent-Manager/releases/latest), extract it completely and double-click **Start Agent Manager.vbs**. If scripts are disabled, use **启动本机面板.cmd**. Select **English** in the top bar if the dashboard opens in Chinese.

The ZIP includes Node.js. Install and sign in to your preferred agent clients separately. API usage may incur charges. Never share the local dashboard URL or the contents of the workspace under `%LOCALAPPDATA%\AgentManager`.

Try **Open Calculator** or **Open Notepad and type "Hello from Agent Manager"** on an assigned Windows desktop.

## Supported scope

- Requires compatible Windows x64 with .NET Framework 4.x and [Windows child sessions](https://learn.microsoft.com/windows/win32/termserv/child-sessions) enabled. Windows supports one active child session per PC. Tasks sharing that desktop run in sequence. Additional work windows can handle text and documents in parallel.
- Desktop automation currently supports launching File Explorer, Notepad, Paint and Calculator, and writing and verifying text in a new Notepad document. General control of arbitrary apps is not available.
- Codex, Claude Code and Ollama can be selected for supported desktop tasks when available. WorkBuddy uses its own client and MCP handoffs. Its client is outside the isolated session.
- The child session shares your Windows account, files and hardware. It provides input isolation, not a security sandbox. Exclusive fullscreen games, third-party single-instance apps and system notifications can behave differently.
- The dashboard is bilingual. User content, external agent responses, native Windows dialogs and some diagnostic messages retain their original language.

## Build from source

Use Windows x64, Node.js 24.2 or later, npm and the .NET Framework 4.x compiler.

```powershell
npm ci --ignore-scripts
npm run setup:browser
npm run build
npm test
node server/main.mjs --open
```

The separate Playwright Firefox runtime is used for document generation, browser checks and tests. The main dashboard and Windows child desktop work without it. The browser setup step requires network access.

See [third-party notices](NOTICE.md) for component licenses.
