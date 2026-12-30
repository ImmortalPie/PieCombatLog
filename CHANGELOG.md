# Changelog

All notable changes to **PieCombatLog** are documented in this file.

## [1.1.0] - 2026-12-30

### Added
- Rebranded to **PieCombatLog** (`PieCombatLog.exe`, `Start PieCombatLog.bat`, `pie-combat-log`) with automatic one-time settings migration from legacy `rust-combat-log-hud` configs.
- Cross-drive **Steam library auto-detection** (`src/core/steam.js`): reads Windows Registry Steam paths, parses `libraryfolders.vdf` (prioritizing Rust AppID `252490`), and scans mounted drives `C:`–`Z:`, plus **Auto-Detect** buttons and copyable Steam launch options (`-logfile output_log.txt -timestamps`).
- Clickable enemy `#ID` pills to isolate fights against a single player with live engagement stats and **Copy Summary**.
- One-click **Copy** buttons on Kill and Death banners for Discord callouts.
- **This Life** filter pill, toggleable **Life Dividers**, **Auto-clear timeline on server switch** setting, connected server badge in the footer, and incoming damage sub-stat on the Deaths KPI card.
- Keyboard shortcuts (`Ctrl+F` to search, `Esc` to close drawers/menus or clear active filters), empty-filter reset prompt, and inline validation feedback for custom death regexes.
- Compact **Demo ▾** titlebar dropdown and extracted `src/core/simulator.js` using the modern 2026 Rust combatlog format.
- Single-instance lock (`requestSingleInstanceLock`) so relaunching focuses the existing HUD window.
- Clean portable release packager (`scripts/package-release.ps1`).

### Fixed & Optimized
- Replaced immediate EOF table flush in `watcher.js` with a 180ms debounced flush so multi-write combatlog dumps are never split or dropped.
- Switched log reading to a 64 KB chunk loop with `StringDecoder('utf8')`, inode replacement detection, and single-slice raw log trimming.
- Tightened death/kill log regexes to prevent false positives from chat or other-player killfeed lines, and pre-compiled custom death regexes.
- Fixed same-second sandwiched hit clamping in `timeline.js` so whole-second timestamps never invert order.
- Fixed `summarizeOutgoingFight()` to stop at earlier kills on the same target or player deaths (preventing rematch double-counting).
- Added bounded history pruning (1,000 events), debounced config writes, startup `'screen-saver'` always-on-top consistency, on-demand Raw Log IPC loading, newest-first scroll preservation, and hidden-window pausing on the 1s relative-age ticker.

## [1.0.0] - 2026-12-04

### Added
- Initial release with real-time `output_log.txt` tailing, modern & legacy Rust combatlog parsing, UTC timestamp deduplication, death/kill banners, killer-name back-filling, Steam profile links, and built-in simulator.

---
*Note: Built with AI assistance.*
