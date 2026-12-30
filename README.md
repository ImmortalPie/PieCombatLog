# PieCombatLog

A lightweight, zero-dependency Windows second-monitor HUD for **Rust** that watches `output_log.txt` in real time, turns `F2` `combatlog` / `combatlog_outgoing` dumps into a clean readable table, and **permanently aligns death & kill events** on a canonical UTC timeline — even across the 10-second combatlog delay and repeated `F2` presses.

## Screenshots

| Live Timeline, Death Locking & Kill Banners | Click-to-Filter Player Focus & Discord Summary |
| --- | --- |
| ![Main Combat Timeline](docs/screenshots/main-timeline.png) | ![Player Focus Filter](docs/screenshots/player-filter.png) |

| Settings & Cross-Drive Steam Auto-Detection | Detected Rust Keybinds & One-Click Copy |
| --- | --- |
| ![Settings Drawer](docs/screenshots/settings-drawer.png) | ![Rust Keybinds](docs/screenshots/rust-keybinds.png) |

## Features

- **Cross-Drive Steam Auto-Detection:** Automatically locates Rust across any drive or custom Steam library by reading Steam's registry path, `libraryfolders.vdf` (AppID `252490`), and scanning mounted drives (`C:`–`Z:`), with one-click **Auto-Detect** and **Browse...** controls.
- **Zero-Drift Timeline & Death Alignment:** Converts relative combatlog ages (`14.2s`, `28s`) into anchored UTC timestamps using Rust's `-timestamps` log prefix so repeated `F2` presses never duplicate or scramble rows.
- **Works with Both `combatlog` & `combatlog_outgoing`:**
  - With **`combatlog` (recommended):** Permanently locks each death banner to its fatal incoming hit row and automatically back-fills the killer's real name onto earlier hits involving that entity ID.
  - With **`combatlog_outgoing`:** Locks death banners at their exact UTC timestamp so pre-death shots arriving after the 10-second delay automatically slot **above** the death banner and next-life shots appear **below** it.
- **Second-Monitor QoL:**
  - Click any enemy `#ID` pill to filter the table to that player with live fight totals (`hits`, `HS`, `dmg`, `invalids`, `dmg taken`).
  - One-click **Copy** buttons on kill banners, death banners, and player filters for instant Discord callouts.
  - **This Life** filter pill, toggleable **Life Dividers**, **Order: Chronological / Newest Top**, **Compact** density, opacity slider, always-on-top pin, and optional **Auto-clear on server switch**.
  - Built-in **Rust Keybinds** detector (`cfg\keys.cfg`), **Raw Log Tail** inspector, **Custom Death Regex** support, and **Live Simulator** (`Demo ▾`) so you can test everything without launching Rust.
- **Zero `node_modules`:** Pure Node.js + Electron renderer with no runtime dependencies.

## Quick Start

### 1. Add Rust Steam Launch Options (One-Time Setup)
In **Steam → Library → Right-click Rust → Properties → General → Launch Options**, add:

```text
-logfile output_log.txt -timestamps
```

*(You can also copy this string directly inside PieCombatLog's Settings drawer.)*

### 2. Launch PieCombatLog
- **Portable Release (Recommended — no Node.js required):**
  1. Download and unzip **`PieCombatLog-Portable.zip`** from [Releases](../../releases).
  2. Run **`PieCombatLog.exe`**.
- **From Source (with portable runtime archive in `dist\`):**
  1. Double-click **[Start PieCombatLog.bat](Start%20PieCombatLog.bat)** — extracts the runtime once to `%LOCALAPPDATA%\PieCombatLog\app` and mirrors `src/` automatically on launch.
- **Drag to your second monitor** — window position, size, opacity, column visibility, and always-on-top state save automatically to `%APPDATA%\pie-combat-log\config.json` (with safe monitor bounds checking if a display is later disconnected).

### 3. Recommended Rust Keybind
In Rust's `F1` console (run `writecfg` afterwards to save):

```text
bind f2 "echo ------------------------------------------------;consoletoggle;combatlog"
```

Prefer only your own shots? Keep `combatlog` bound and click the **Outgoing** filter pill anytime, or bind `combatlog_outgoing` instead.

## How Death Alignment Works

Because `-timestamps` prefixes every log line with a millisecond UTC timestamp:

1. **Deduplicating Repeated `F2` Presses:** Each combatlog row's relative age is converted into a canonical UTC timestamp (`dumpTimestamp - age`) and matched monotonically against your persistent session timeline using immutable content signatures and drift correction.
2. **Surviving the 10-Second Delay:** Death lines (`You died: killed by ...` / `You were killed by ...`) arrive in `output_log.txt` immediately. When a later `F2` press brings in pre-death hits after the 10-second delay clears, their UTC timestamps place them cleanly **above** the death banner (and bind to the fatal incoming hit when using full `combatlog`).

## Keyboard Shortcuts

- `Ctrl+F` — Focus and select the filter search box
- `Esc` — Close Settings / Demo menu, or clear active player/search filter

## Packaging a Clean Portable Release

To build a clean `dist\PieCombatLog-Portable.zip` (using the base Electron win64 runtime in `dist\` and current `src/` + `package.json`, with no personal settings):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\package-release.ps1
```

## Running Unit Tests

Requires Node.js 20+:

```powershell
npm test
```

## Privacy & License

- **Privacy:** PieCombatLog runs 100% locally on your PC, makes zero network requests on its own, and collects no analytics or telemetry. Clicking a SteamID link simply opens that Steam profile in your default browser.
- **License:** Released under the [MIT License](LICENSE).

---
*Note: Built with AI assistance.*
