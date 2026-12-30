'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const RUST_APP_ID = '252490';
const DEFAULT_LOG_PATH = 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Rust\\output_log.txt';

/**
 * Parse Steam's `libraryfolders.vdf` (both modern nested format and legacy flat format)
 * and return library folder paths with any folder containing Rust (AppID 252490) prioritized first.
 */
function parseSteamLibraryFolders(vdfText) {
  if (!vdfText || typeof vdfText !== 'string') return [];

  const libraries = [];
  const lines = vdfText.split(/\r?\n/);

  let currentLib = null;
  let inApps = false;
  let braceDepth = 0;
  let libDepth = -1;
  let appsDepth = -1;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;

    if (line === '{') {
      braceDepth += 1;
      continue;
    }
    if (line === '}') {
      if (inApps && braceDepth === appsDepth) {
        inApps = false;
        appsDepth = -1;
      }
      if (currentLib && braceDepth === libDepth) {
        if (currentLib.path) libraries.push(currentLib);
        currentLib = null;
        libDepth = -1;
      }
      braceDepth = Math.max(0, braceDepth - 1);
      continue;
    }

    // Section header like `"0"` or `"apps"`
    const sectionMatch = /^"([^"]+)"$/.exec(line);
    if (sectionMatch) {
      const key = sectionMatch[1].toLowerCase();
      if (/^\d+$/.test(key) && braceDepth === 1) {
        currentLib = { path: null, hasRust: false };
        libDepth = 2;
      } else if (key === 'apps' && currentLib) {
        inApps = true;
        appsDepth = braceDepth + 1;
      }
      continue;
    }

    // Key-value pair like `"path" "D:\\SteamLibrary"` or legacy `"1" "D:\\SteamLibrary"`
    const kvMatch = /^"([^"]+)"\s+"([^"]*)"$/.exec(line);
    if (!kvMatch) continue;

    const key = kvMatch[1];
    const val = kvMatch[2].replace(/\\\\/g, '\\');

    if (inApps && currentLib) {
      if (key === RUST_APP_ID) {
        currentLib.hasRust = true;
      }
    } else if (currentLib && key.toLowerCase() === 'path') {
      currentLib.path = val;
    } else if (!currentLib && /^\d+$/.test(key) && (val.includes(':\\') || val.startsWith('/'))) {
      // Legacy libraryfolders.vdf format: "1" "D:\\SteamLibrary"
      libraries.push({ path: val, hasRust: false });
    }
  }

  // Deduplicate case-insensitively on Windows while keeping Rust-bearing folders first
  libraries.sort((a, b) => Number(b.hasRust) - Number(a.hasRust));
  const seen = new Set();
  const result = [];
  for (const lib of libraries) {
    const normalized = path.normalize(lib.path);
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push({ path: normalized, hasRust: lib.hasRust });
    }
  }
  return result;
}

function readRegistryValue(regKey, valueName) {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('reg', ['query', regKey, '/v', valueName], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = new RegExp(`${valueName}\\s+REG_\\w+\\s+(.+)$`, 'im').exec(out);
    if (m && m[1]) {
      return path.normalize(m[1].trim());
    }
  } catch {
    // Registry key missing or inaccessible
  }
  return null;
}

function getSteamRootCandidates() {
  const candidates = [];
  const add = (p) => {
    if (!p) return;
    const norm = path.normalize(p);
    if (!candidates.some((c) => c.toLowerCase() === norm.toLowerCase())) {
      candidates.push(norm);
    }
  };

  add(readRegistryValue('HKCU\\Software\\Valve\\Steam', 'SteamPath'));
  add(readRegistryValue('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'));
  add(readRegistryValue('HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath'));

  add('C:\\Program Files (x86)\\Steam');
  add('C:\\Program Files\\Steam');
  return candidates;
}

function isRustInstallDir(dirPath, fsImpl = fs) {
  try {
    if (!fsImpl.existsSync(dirPath)) return false;
    return (
      fsImpl.existsSync(path.join(dirPath, 'output_log.txt')) ||
      fsImpl.existsSync(path.join(dirPath, 'RustClient.exe')) ||
      fsImpl.existsSync(path.join(dirPath, 'Rust.exe')) ||
      fsImpl.existsSync(path.join(dirPath, 'RustClient_Data')) ||
      fsImpl.existsSync(path.join(dirPath, 'cfg', 'keys.cfg'))
    );
  } catch {
    return false;
  }
}

/**
 * Auto-detect Rust's installation folder across Steam Registry, `libraryfolders.vdf`,
 * and common Steam library folders on all available drive letters (C: through Z:).
 */
function detectRustLogPath(options = {}) {
  const fsImpl = options.fs || fs;
  const steamRoots = options.steamRoots || getSteamRootCandidates();
  const checkedRustDirs = new Set();

  const tryRustDir = (rustDir, source) => {
    if (!rustDir) return null;
    const normalized = path.normalize(rustDir);
    const key = normalized.toLowerCase();
    if (checkedRustDirs.has(key)) return null;
    checkedRustDirs.add(key);

    if (isRustInstallDir(normalized, fsImpl)) {
      const logPath = path.join(normalized, 'output_log.txt');
      return {
        found: true,
        rustDir: normalized,
        logPath,
        logExists: fsImpl.existsSync(logPath),
        source,
      };
    }
    return null;
  };

  // 1. Inspect every Steam root's libraryfolders.vdf (and the root itself)
  for (const steamRoot of steamRoots) {
    const vdfPath = path.join(steamRoot, 'steamapps', 'libraryfolders.vdf');
    try {
      if (fsImpl.existsSync(vdfPath)) {
        const vdfText = fsImpl.readFileSync(vdfPath, 'utf8');
        const libs = parseSteamLibraryFolders(vdfText);
        for (const lib of libs) {
          const hit = tryRustDir(path.join(lib.path, 'steamapps', 'common', 'Rust'), 'steam_vdf');
          if (hit) return hit;
        }
      }
    } catch {
      // Ignore unreadable VDF
    }

    const rootHit = tryRustDir(path.join(steamRoot, 'steamapps', 'common', 'Rust'), 'steam_root');
    if (rootHit) return rootHit;
  }

  // 2. Fallback: scan common Steam library locations across mounted Windows drives (C:..Z:)
  const drives = options.drives || (process.platform === 'win32'
    ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`)
    : []);

  const commonRelPaths = [
    path.join('Program Files (x86)', 'Steam', 'steamapps', 'common', 'Rust'),
    path.join('Program Files', 'Steam', 'steamapps', 'common', 'Rust'),
    path.join('SteamLibrary', 'steamapps', 'common', 'Rust'),
    path.join('Steam', 'steamapps', 'common', 'Rust'),
    path.join('Games', 'SteamLibrary', 'steamapps', 'common', 'Rust'),
    path.join('Games', 'Steam', 'steamapps', 'common', 'Rust'),
  ];

  for (const drive of drives) {
    try {
      if (!fsImpl.existsSync(drive)) continue;
    } catch {
      continue;
    }
    for (const rel of commonRelPaths) {
      const hit = tryRustDir(path.join(drive, rel), 'drive_scan');
      if (hit) return hit;
    }
  }

  return {
    found: false,
    rustDir: null,
    logPath: DEFAULT_LOG_PATH,
    logExists: false,
    source: 'default',
  };
}

module.exports = {
  RUST_APP_ID,
  DEFAULT_LOG_PATH,
  parseSteamLibraryFolders,
  detectRustLogPath,
  isRustInstallDir,
};
