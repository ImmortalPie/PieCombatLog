'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, ipcMain, dialog, screen, shell } = require('electron');
const { RustLogWatcher } = require('./core/watcher');
const { buildSimulatorSteps } = require('./core/simulator');
const { DEFAULT_LOG_PATH, detectRustLogPath } = require('./core/steam');

const DEFAULT_CONFIG = {
  logPath: DEFAULT_LOG_PATH,
  alwaysOnTop: false,
  opacity: 1.0,
  compactMode: false,
  newestFirst: false, // false = chronological like Rust console (oldest top, newest bottom)
  showLifeDividers: true,
  autoClearOnServerSwitch: false,
  customDeathRegex: '',
  visibleColumns: {
    time: true,
    direction: true,
    actors: true,
    weapon: true,
    area: true,
    distance: true,
    damage: true,
    hp: true,
    info: true,
    desync: false,
  },
  bounds: {
    width: 1120,
    height: 680,
    x: undefined,
    y: undefined,
  },
};

const ALLOWED_PATCH_KEYS = new Set([
  'logPath',
  'alwaysOnTop',
  'opacity',
  'compactMode',
  'newestFirst',
  'showLifeDividers',
  'autoClearOnServerSwitch',
  'customDeathRegex',
]);

let mainWindow = null;
let watcher = null;
let config = null;
let simTimers = [];
let simActive = false;
let saveConfigTimer = null;
let configDirty = false;

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function getLegacyConfigPath() {
  return path.join(app.getPath('appData'), 'rust-combat-log-hud', 'config.json');
}

function loadConfig() {
  let loaded = null;
  try {
    const p = getConfigPath();
    const sourcePath = fs.existsSync(p) ? p : fs.existsSync(getLegacyConfigPath()) ? getLegacyConfigPath() : null;
    if (sourcePath) {
      const raw = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
      loaded = {
        ...DEFAULT_CONFIG,
        ...raw,
        visibleColumns: { ...DEFAULT_CONFIG.visibleColumns, ...(raw.visibleColumns || {}) },
        bounds: { ...DEFAULT_CONFIG.bounds, ...(raw.bounds || {}) },
      };
    }
  } catch {
    // Fall back to defaults
  }

  const cfg = loaded || structuredClone(DEFAULT_CONFIG);

  // Auto-detect Rust install across all Steam libraries/drives if first launch or saved Rust folder doesn't exist
  const savedDirExists = cfg.logPath && fs.existsSync(path.dirname(cfg.logPath));
  if (!loaded || !savedDirExists) {
    const detected = detectRustLogPath();
    if (detected.found) {
      cfg.logPath = detected.logPath;
    }
  }

  return cfg;
}

function flushConfigSave() {
  if (saveConfigTimer) {
    clearTimeout(saveConfigTimer);
    saveConfigTimer = null;
  }
  if (!configDirty || !config) return;
  configDirty = false;
  try {
    const p = getConfigPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(config, null, 2), 'utf8');
  } catch {
    // Non-fatal
  }
}

function scheduleConfigSave(delayMs = 250) {
  configDirty = true;
  if (saveConfigTimer) clearTimeout(saveConfigTimer);
  saveConfigTimer = setTimeout(flushConfigSave, delayMs);
}

/**
 * Ensure saved window bounds still intersect at least one connected display
 * (prevents opening off-screen if a second monitor is disconnected).
 */
function getSafeBounds(saved) {
  const width = Math.max(720, saved?.width || DEFAULT_CONFIG.bounds.width);
  const height = Math.max(440, saved?.height || DEFAULT_CONFIG.bounds.height);
  const x = saved?.x;
  const y = saved?.y;

  if (typeof x === 'number' && typeof y === 'number') {
    const displays = screen.getAllDisplays();
    const visibleOnAny = displays.some((d) => {
      const b = d.workArea;
      return x + 100 >= b.x && x < b.x + b.width - 60 && y >= b.y - 20 && y < b.y + b.height - 60;
    });
    if (visibleOnAny) {
      return { x, y, width, height };
    }
  }
  return { width, height };
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWatcher() {
  if (watcher) {
    watcher.stop();
  }
  watcher = new RustLogWatcher({
    filePath: config.logPath,
    customDeathRegex: config.customDeathRegex,
    autoClearOnServerSwitch: config.autoClearOnServerSwitch,
  });

  watcher.on('update', (snapshot) => {
    sendToRenderer('hud:update', { ...snapshot, simActive });
  });

  watcher.on('status', (st) => {
    sendToRenderer('hud:status', { ...st, simActive });
  });

  watcher.start(config.logPath);
}

function stopSimulator(resumeLive = true) {
  for (const t of simTimers) clearTimeout(t);
  simTimers = [];
  if (simActive) {
    simActive = false;
    if (resumeLive) {
      createWatcher();
    }
  }
}

function runSimulator(mode = 'outgoing') {
  stopSimulator(false);
  if (watcher) watcher.stop();

  simActive = true;
  watcher = new RustLogWatcher({
    filePath: '',
    customDeathRegex: config.customDeathRegex,
    autoClearOnServerSwitch: false,
  });
  watcher.status = 'simulator';
  watcher.on('update', (snapshot) => {
    sendToRenderer('hud:update', { ...snapshot, simActive: true });
  });

  sendToRenderer('hud:status', {
    status: 'simulator',
    message: `Simulator (${mode === 'full' ? 'Full combatlog' : 'combatlog_outgoing'})`,
    filePath: config.logPath,
    simActive: true,
  });

  const steps = buildSimulatorSteps(mode);
  for (const step of steps) {
    const timer = setTimeout(() => {
      if (!simActive) return;
      sendToRenderer('hud:sim-step', { label: step.label, mode });
      watcher.injectLines(step.lines);
    }, step.delayMs);
    simTimers.push(timer);
  }
}

function createWindow() {
  const safeBounds = getSafeBounds(config.bounds);

  mainWindow = new BrowserWindow({
    ...safeBounds,
    minWidth: 720,
    minHeight: 440,
    frame: false,
    backgroundColor: '#0b0e12',
    alwaysOnTop: Boolean(config.alwaysOnTop),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Match the pin-toggle always-on-top level immediately on startup
  if (config.alwaysOnTop) {
    mainWindow.setAlwaysOnTop(true, 'screen-saver');
  }

  mainWindow.setOpacity(Math.min(1, Math.max(0.5, config.opacity || 1)));
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  let saveBoundsTimer = null;
  const scheduleBoundsSave = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isMinimized()) return;
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      config.bounds = mainWindow.getBounds();
      scheduleConfigSave(100);
    }, 300);
  };

  mainWindow.on('move', scheduleBoundsSave);
  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function readDetectedCombatLogBinds(logPath) {
  const result = { keysCfgPath: null, binds: [] };
  if (!logPath) return result;
  try {
    const rustDir = path.dirname(logPath);
    const candidates = [
      path.join(rustDir, 'cfg', 'keys.cfg'),
      path.join(rustDir, 'cfg', 'keys_default.cfg'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        result.keysCfgPath = candidate;
        const text = fs.readFileSync(candidate, 'utf8');
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line || !/^bind\s+/i.test(line)) continue;
          if (!/combatlog/i.test(line)) continue;
          const m = /^bind\s+(\S+)\s+"?(.+?)"?$/i.exec(line);
          const key = m ? m[1] : '?';
          const command = m ? m[2] : line;
          const hasFull = /\bcombatlog\b/i.test(command);
          const hasOutgoing = /\bcombatlog_outgoing\b/i.test(command);
          result.binds.push({
            key,
            command,
            raw: line,
            mode: hasFull ? 'full' : hasOutgoing ? 'outgoing' : 'other',
          });
        }
        break;
      }
    }
  } catch {
    // Non-fatal if keys.cfg cannot be read
  }
  return result;
}

function registerIpc() {
  ipcMain.handle('hud:init', () => ({
    config,
    detectedBinds: readDetectedCombatLogBinds(config.logPath),
    snapshot: watcher
      ? {
          ...watcher.timeline.getSnapshot(),
          status: watcher.status,
          filePath: watcher.filePath,
          simActive,
        }
      : null,
  }));

  ipcMain.handle('hud:get-binds', () => readDetectedCombatLogBinds(config.logPath));
  ipcMain.handle('hud:get-raw-lines', () => (watcher ? watcher.getRawLines() : []));

  ipcMain.handle('hud:detect-log', () => {
    const detected = detectRustLogPath();
    if (detected.found) {
      stopSimulator(false);
      config.logPath = detected.logPath;
      scheduleConfigSave(0);
      createWatcher();
    }
    return {
      detected,
      config,
      detectedBinds: readDetectedCombatLogBinds(config.logPath),
    };
  });

  ipcMain.handle('hud:browse-log', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Rust output_log.txt or Player.log',
      defaultPath: config.logPath || DEFAULT_LOG_PATH,
      filters: [
        { name: 'Rust Log Files', extensions: ['txt', 'log'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return null;
    stopSimulator(false);
    config.logPath = res.filePaths[0];
    scheduleConfigSave(0);
    createWatcher();
    return {
      config,
      detectedBinds: readDetectedCombatLogBinds(config.logPath),
    };
  });

  ipcMain.handle('hud:update-config', (_evt, patch) => {
    if (!patch || typeof patch !== 'object') return config;

    const prevLogPath = config.logPath;
    const prevRegex = config.customDeathRegex;

    const sanitized = {};
    for (const [key, val] of Object.entries(patch)) {
      if (ALLOWED_PATCH_KEYS.has(key)) {
        sanitized[key] = val;
      }
    }

    if (typeof sanitized.opacity === 'number') {
      sanitized.opacity = Math.min(1, Math.max(0.5, sanitized.opacity));
    }

    config = {
      ...config,
      ...sanitized,
      visibleColumns: patch.visibleColumns
        ? { ...config.visibleColumns, ...patch.visibleColumns }
        : config.visibleColumns,
    };
    scheduleConfigSave();

    if (mainWindow && !mainWindow.isDestroyed()) {
      if (typeof sanitized.alwaysOnTop === 'boolean') {
        mainWindow.setAlwaysOnTop(sanitized.alwaysOnTop, 'screen-saver');
      }
      if (typeof sanitized.opacity === 'number') {
        mainWindow.setOpacity(sanitized.opacity);
      }
    }

    if (typeof sanitized.autoClearOnServerSwitch === 'boolean' && watcher) {
      watcher.setAutoClearOnServerSwitch(sanitized.autoClearOnServerSwitch);
    }

    if (sanitized.logPath !== undefined && sanitized.logPath !== prevLogPath) {
      stopSimulator(false);
      createWatcher();
    } else if (sanitized.customDeathRegex !== undefined && sanitized.customDeathRegex !== prevRegex && watcher) {
      watcher.setCustomDeathRegex(config.customDeathRegex);
      if (!simActive) createWatcher();
    }

    return config;
  });

  ipcMain.handle('hud:clear', () => {
    if (watcher) watcher.clearTimeline();
    return true;
  });

  ipcMain.handle('hud:reload-log', () => {
    stopSimulator(false);
    createWatcher();
    return true;
  });

  ipcMain.handle('hud:start-sim', (_evt, mode) => {
    runSimulator(mode || 'outgoing');
    return true;
  });

  ipcMain.handle('hud:stop-sim', () => {
    stopSimulator(true);
    return true;
  });

  ipcMain.handle('hud:open-external', (_evt, url) => {
    if (typeof url === 'string' && /^https:\/\/steamcommunity\.com\/profiles\/7656119\d{10}$/.test(url)) {
      shell.openExternal(url);
    }
  });

  ipcMain.handle('win:minimize', () => mainWindow && mainWindow.minimize());
  ipcMain.handle('win:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle('win:close', () => mainWindow && mainWindow.close());
}

// Prevent duplicate HUD windows when re-launching via the .bat shortcut
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    config = loadConfig();
    registerIpc();
    createWindow();
    createWatcher();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    flushConfigSave();
  });

  app.on('window-all-closed', () => {
    stopSimulator(false);
    if (watcher) watcher.stop();
    flushConfigSave();
    app.quit();
  });
}
