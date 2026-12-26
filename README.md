<h1 align="center">Penforge</h1>

<p align="center">
  <b>Penpot, with an AI studio that turns your designs into working apps.</b>
</p>

<p align="center">
  <a href="https://github.com/sponsors/wwardaww"><img alt="Sponsor" src="https://img.shields.io/badge/sponsor-wwardaww-ea4aaa?logo=githubsponsors&logoColor=white"></a>
  <a href="https://www.mozilla.org/en-US/MPL/2.0"><img alt="License: MPL-2.0" src="https://img.shields.io/badge/license-MPL--2.0-blue.svg"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Linux%20%7C%20Windows%20%7C%20macOS-555">
</p>

Penforge is a fork of [Penpot](https://github.com/penpot/penpot), the open-source design tool.
It keeps everything Penpot does and adds an AI studio driven by your own
[Claude Code](https://docs.claude.com/en/docs/claude-code) CLI. You draw (or ask the AI to draw)
the screens of an app in Penpot, press **Build**, and get a real project on your disk that you
can run, change, push to GitHub or deploy.

Penforge also ships as a desktop app. One installer holds Penpot's backend, its database and the
AI daemon, so you need neither Docker nor a server.

> Penforge is a personal project. It is not made by, or tied to, Kaleidos or the Penpot team.

## Contents

- [Penpot and Penforge](#penpot-and-penforge)
- [Penforge vs Penpot](#penforge-vs-penpot)
- [What Penforge adds](#what-penforge-adds)
- [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Using Penforge](#using-penforge)
- [Development](#development)
- [Sponsor](#sponsor)
- [License and credits](#license-and-credits)

## Penpot and Penforge

**Penpot** is a design and prototyping platform made by Kaleidos. It runs in the browser, can be
self-hosted, and stores designs in open formats (SVG, CSS, JSON). It has design tokens,
components and variants, flex and grid layout, prototyping, real-time teamwork, a plugin API and
an MCP server that lets AI tools read and change designs.

**Penforge** starts from Penpot's code and adds the next step: from a design to a working app.
Penpot's MCP server lets an AI tool *talk to* a design. Penforge puts the AI *inside* the editor:
a chat panel, actions on the canvas, and workflows that read the design and write code, guides
or other designs from it. All AI work runs on your machine through your own `claude` CLI and
your own Claude plan.

## Penforge vs Penpot

| | Penpot | Penforge |
|---|---|---|
| Design editor, components, tokens, layout, prototyping | ✅ | ✅ (same editor) |
| Self-hosting | Docker, Kubernetes, cloud | Desktop app, or the same Docker setup for development |
| Where it runs | Browser + server | Desktop app on Linux, Windows and macOS; one user, local data |
| Database and backend | You run them | Bundled: Java runtime, PostgreSQL 17 and the backend start with the app |
| Real-time teamwork | ✅ | Single user (the desktop app has one local profile) |
| AI | MCP server for outside AI tools | AI chat, canvas actions and workflows inside the editor |
| Which AI | Any MCP client | Your local `claude` CLI (or a command that wraps it) |
| Design → code | Inspect tab (CSS, SVG, HTML of a layer) | **Build**: a whole web or mobile app from the screens |
| Design → developer guide | — | **Instruct**: PNGs, assets, tokens and one Markdown guide per screen |
| New look for an app you have | — | **Re-Design**: changes the code of your app to match the design |
| Game UI | — | Guides and assets for Unity and Unreal Engine 5 |
| Figma import | Through plugins | `.fig` files in the import dialog |
| Layer animations | — | Animate layers, play them in View mode, carry them into built apps |
| Share | Links to view the design | Download the code, push to GitHub, deploy to Vercel or Netlify, open on a phone |

## What Penforge adds

### AI chat inside the editor

- A chat panel next to the canvas. Ask for a screen, a change, a fix or an answer about the
  design. It can also open in its own window.
- Send the selected layers, files, whole folders or other Penpot files of the project along with
  a message.
- Answers render as Markdown. The steps of each turn (what the AI read, drew or changed) appear
  above the answer.
- Edit, delete or revert your own messages. Reverting a message puts the design back to how it
  was before it.
- History dialog and **Undo last AI change**. The AI asks before it deletes pages or library
  items.
- **Permission mode**: `manual` asks you before each action; `auto` approves what manual would
  ask about, but still asks before publishing, pushing or deploying.

### From design to app: Build

- **Build** reads the screens, prototype flows, tokens, design system and animations, makes a
  plan (stack, routes, components, folder tree) and asks you to confirm it.
- Then it writes the app into a folder you pick, installs what it needs, runs type checks and
  fixes small problems by itself.
- Default stacks: **React + Vite + TypeScript** for web apps, **Expo (React Native +
  TypeScript)** for mobile apps. You can ask for another stack.
- A live preview of the running app sits next to the canvas.
- Once the app exists, **Build** becomes **Update**: it lists the new, changed and removed
  screens and only touches those.
- Extra instructions cover what a design cannot show ("play a sound on every move", "use this
  API"). You can keep them for every later build.
- **Design match**: compares the running app with the design boards, shows how close they are and
  fixes the gaps.
- **Token sync**: watches the design tokens and writes changes into the app's theme.
- **Apps** section on the dashboard: every app built on this computer, ready to start.

### Instruct: a specification without code

For teams who write the code themselves, in every project type. Instruct writes a `PenforgeUI/` folder:

- `screens/`: every screen as PNG at 1× and 2×
- `assets/`: icons and images (PNG at 2×, SVG for vector icons)
- `tokens.json`: colours, type scale, spacing, radii and design tokens (DTCG), with the tokens
  of **every theme** (for example light and dark)
- `fonts.md`: families, sizes and where to get them
- `guides/<screen>.md`: layout tree, sizes, states, flows, animations and short notes on
  purpose, breakpoints and accessibility; for a game also anchors, gamepad focus, 9-slice hints
  and steps for its engine
- `README.md`: the list of screens and the flows between them

Files appear in the folder while the run goes on. Running it again replaces only the files that
changed; files you edited by hand move to `kept/` first.

### Project types

When you create a project you pick what it is for:

| Type | What Penforge does with it |
|---|---|
| **Web app** | Builds a responsive web app |
| **Mobile app** | Builds an Expo app; open it on your phone with Expo Go through a QR code |
| **Game UI** | HUD and menus for a Unity or Unreal Engine 5 game. Penforge reads the game's Markdown and UI files and writes PNGs, assets, tokens and a guide per screen for your engine. The game's code does not change. |
| **Existing project** | A new look for an app you already have. **Re-Design** works on a new git branch and changes only the look: styles, layout, components, assets, fonts, colours and spacing. Features, logic and data stay, unless you ask for more. It reports what it could not match and what changed outside the look, and you can revert those changes. |

### Design tools

- **Generate screen**: describe a screen and the AI draws it as a board.
- **Adapt to mobile or desktop**: makes a responsive copy of a board.
- **Resize every screen** from the device picker.
- **Audit design**: measures contrast, tap target sizes, spacing, font sizes, near-duplicate
  colours, layer names, detached components and overflowing text; the AI adds what checks
  cannot see (hierarchy, alignment, consistency) and can fix what it finds.
- **Tidy up layers**: cleans messy files, for example after an import.
- **Name layers**: the AI suggests layer names and you review them.
- **Fix with AI** on comment threads, or **Fix comments** for all of them. Fixes carry over to
  copies of the same layer on other screens.
- **Ask AI** about the selected shapes, from the canvas.
- **Checkpoints**: save the design, compare with a checkpoint and restore it.

### Design systems

- Create a design system from scratch, or **from an existing file**.
- Import icons into it.
- Bind a project to a design system. The AI uses its components and tokens, and a conformance
  report shows where the design strays from it.
- `DESIGN.md`: write, import and export the design system as a Markdown file that AI tools can
  read.

### Animations

- Animate layers from the chat or in generated screens.
- Play the animations in View mode, with a Play button and settings in the chat.
- Build carries them into the app (Framer Motion for React, CSS keyframes for other web stacks).

### Share

- Download the app's code.
- Send it to a new or existing GitHub repository.
- Deploy it to Vercel or Netlify.
- Open a mobile app on your phone with a QR code. Penforge opens your local network only while
  the QR code is shown.

### Desktop app

- One installer per platform: `.deb` and `.AppImage` on Linux, `.exe` on Windows, `.dmg` on
  macOS (one per CPU type).
- It bundles a small Java runtime, PostgreSQL 17, Penpot's backend and frontend, the media
  processor and the Penforge daemon. Nothing else needs to run.
- Single-user mode: the app creates one local profile, no sign-up.
- Your designs stay on your computer, in the app's data folder.

## Quick start

There are no ready-made downloads yet. You build the installer from source; it takes a few
minutes once the development setup works.

### 1. What you need

- **Claude Code** (`claude` CLI), signed in:
  ```bash
  npm install -g @anthropic-ai/claude-code
  claude auth login
  ```
- **Node.js 22+** and **pnpm** (through `corepack enable`)
- **Docker**: the build compiles Penpot's backend and frontend inside the development container
- About 10 GB of free memory for Docker during the first build, and the repository on an SSD

### 2. Build the installer (Linux)

```bash
git clone https://github.com/wwardaww/penpot-ai.git
cd penpot-ai
./manage.sh pull-devenv      # first time only
./manage.sh run-devenv       # starts the development container
cd desktop
corepack pnpm run build:linux:release   # installs its own dependencies
```

The installers land in `desktop/release/`. Stop the container when you are done:

```bash
cd .. && ./manage.sh stop-devenv
```

### 3. Install

Linux (Ubuntu 23.10 and later need the `.deb`: it adds the AppArmor profile that Chromium's
sandbox needs, and the AppImage stops at start there):

```bash
sudo apt install ./desktop/release/Penforge-0.1.0-amd64.deb
```

Windows: run `corepack pnpm run build:win:release` in `desktop/`, then start
`desktop/release/Penforge-Setup-0.1.0.exe`. It installs for your user only and needs no admin
rights. It is not signed, so SmartScreen warns on first start.

macOS: the **Penforge desktop** GitHub Actions workflow (`.github/workflows/penforge-desktop.yml`)
builds the `.dmg` for Apple silicon and Intel, and the Windows installer too. Run it from the
Actions tab and download the result. Unsigned builds need a right-click → **Open** on first
start.

### 4. First run

1. Start **Penforge**. The first start sets up the database; later starts take a few seconds.
2. Penforge finds `claude` on your `PATH`. If you start it through another command (an alias, a
   wrapper script), set it in **Settings → AI → Claude command**.
3. Create a project, pick its type (web, mobile, Game UI or existing) and its folder.
4. Draw your screens as boards, or ask the chat to draw them.
5. Press **Build** (or **Instruct** from the Build menu).

## How it works

```
┌──────────────────────── Penforge desktop app (Electron) ────────────────────────┐
│                                                                                 │
│   Penpot frontend ──── Penpot backend (JVM) ──── PostgreSQL 17                  │
│        │  ▲                                                                     │
│        │  │ plugin bridge (WebSocket)                                           │
│        ▼  │                                                                     │
│   AI panel ◄──── agent WebSocket ────► Penforge daemon (Node.js)                │
│                                          ├─ MCP server: tools that read and     │
│                                          │  change the design                   │
│                                          ├─ workflows: Build, Instruct,         │
│                                          │  Re-Design, Audit, …                 │
│                                          └─ runs your `claude` CLI ───► Claude  │
└─────────────────────────────────────────────────────────────────────────────────┘
                                   │
                                   ▼
                     your project folder (app code, PenforgeUI/)
```

- The **daemon** extends Penpot's MCP server (`mcp/`). It starts `claude` for each AI turn and
  gives it Penpot tools through MCP. The tools reach the open file through a plugin that runs
  inside the editor.
- **Workflows** are fixed procedures, such as Build or Instruct. The daemon does what it can on
  its own (reading the design, exporting PNGs, writing tokens) and asks Claude only for the parts
  that need judgement, so a run costs fewer tokens.
- **Data folder**: `~/.config/Penforge` on Linux, `%APPDATA%\Penforge` on Windows,
  `~/Library/Application Support/Penforge` on macOS. It holds the database, uploaded assets and
  logs. Uninstalling keeps it.
- Previews of built apps listen on `127.0.0.1` only.

## Using Penforge

- **AI panel**: the **AI** tab in the workspace. Type a request, attach layers or files, and
  watch the steps. Switch between manual and auto permission mode from the chat header.
- **Build menu** in the toolbar: Build or Update, Instruct, Re-Design (Game UI and existing
  projects), and the output folder.
- **Header AI actions**: Generate screen, Adapt, Audit, Tidy up, Name layers, Design system,
  Checkpoints, History.
- **Comments**: each thread has a **Fix with AI** button.
- **Dashboard → Apps**: start or stop apps you have built.
- **Settings → AI**: the AI engine (Claude Code or Google Antigravity `agy`), its command and
  model, and the permission mode.

## Development

Penforge uses Penpot's development container. The full setup for Windows (WSL 2), macOS and
Linux, trusted local HTTPS, memory settings and known issues is in [PENFORGE.md](PENFORGE.md).

In short:

```bash
./manage.sh run-devenv --attach    # Penpot at https://localhost:3449
scripts/penforge-build             # rebuild the frontend after a change
node mcp/scripts/penforge.mjs      # the AI daemon on the host; prints a pairing link
scripts/ci frontend                # lint, tests and format checks of one module
```

Upstream Penpot documents still apply:
[developer guide](https://help.penpot.app/technical-guide/developer/) and
[architecture](https://help.penpot.app/technical-guide/developer/architecture/).

## Sponsor

Penforge is built and kept up in my free time. If it saves you work, you can support it on
**[GitHub Sponsors](https://github.com/sponsors/wwardaww)**. Thank you!

## License and credits

Penforge is released under the [Mozilla Public License 2.0](LICENSE), the same license as
Penpot.

Penpot is made by [Kaleidos](https://kaleidos.net/) and its community: see
[penpot.app](https://penpot.app) and [github.com/penpot/penpot](https://github.com/penpot/penpot).
Penforge would not exist without their work. "Penpot" is their name; Penforge is not an
official Penpot product.

```
This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this
file, You can obtain one at http://mozilla.org/MPL/2.0/.

Copyright (c) KALEIDOS SUBSIDIARY SL
```
