'use strict';

const fs = require('fs');
const { StringDecoder } = require('string_decoder');
const EventEmitter = require('events');
const { RustLogStreamParser } = require('./parser');
const { CombatTimeline } = require('./timeline');

const MAX_RAW_LINES = 250;
const RAW_LINES_TAIL = 120;
const POLL_INTERVAL_MS = 250;
const IDLE_FLUSH_MS = 180;
const READ_CHUNK_SIZE = 64 * 1024;

/**
 * Watches Rust's `output_log.txt` (or `Player.log`) in real time.
 * Uses both `fs.watch` and a lightweight 250ms poll because Unity on Windows
 * keeps the log handle open with shared write access, which can skip native fs.watch ticks.
 */
class RustLogWatcher extends EventEmitter {
  constructor(options = {}) {
    super();
    this.filePath = options.filePath || '';
    this.customDeathRegex = options.customDeathRegex || '';
    this.autoClearOnServerSwitch = Boolean(options.autoClearOnServerSwitch);
    this.maxEvents = options.maxEvents;
    this.idleFlushMs = options.idleFlushMs ?? IDLE_FLUSH_MS;

    this.parser = new RustLogStreamParser({ customDeathRegex: this.customDeathRegex });
    this.timeline = new CombatTimeline({
      maxEvents: this.maxEvents,
      autoClearOnServerSwitch: this.autoClearOnServerSwitch,
    });
    this.rawLines = [];

    this.offset = 0;
    this.fileIno = null;
    this.leftover = '';
    this.decoder = new StringDecoder('utf8');
    this.fsWatcher = null;
    this.pollTimer = null;
    this.idleFlushTimer = null;
    this.isReading = false;
    this.status = 'idle'; // 'idle' | 'watching' | 'waiting' | 'error'
    this.lastError = null;
  }

  setCustomDeathRegex(regexStr) {
    this.customDeathRegex = regexStr || '';
    this.parser.setCustomDeathRegex(this.customDeathRegex);
  }

  setAutoClearOnServerSwitch(enabled) {
    this.autoClearOnServerSwitch = Boolean(enabled);
    this.timeline.setAutoClearOnServerSwitch(this.autoClearOnServerSwitch);
  }

  getRawLines() {
    return this.rawLines.slice(-RAW_LINES_TAIL);
  }

  start(filePath) {
    this.stop();
    if (filePath) this.filePath = filePath;
    this.resetState();

    if (!this.filePath) {
      this.setStatus('waiting', 'No log file configured');
      return;
    }

    this.pollNow(true);
    this.setupFsWatcher();
    this.pollTimer = setInterval(() => this.pollNow(false), POLL_INTERVAL_MS);
  }

  stop() {
    this.clearIdleFlushTimer();
    if (this.fsWatcher) {
      try {
        this.fsWatcher.close();
      } catch {
        // Ignore
      }
      this.fsWatcher = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  clearIdleFlushTimer() {
    if (this.idleFlushTimer) {
      clearTimeout(this.idleFlushTimer);
      this.idleFlushTimer = null;
    }
  }

  resetState() {
    this.clearIdleFlushTimer();
    this.offset = 0;
    this.fileIno = null;
    this.leftover = '';
    this.decoder = new StringDecoder('utf8');
    this.rawLines = [];
    this.parser = new RustLogStreamParser({ customDeathRegex: this.customDeathRegex });
    this.timeline.reset();
  }

  clearTimeline() {
    this.timeline.reset();
    this.emitUpdate();
  }

  setStatus(status, message = null) {
    if (this.status !== status || this.lastError !== message) {
      this.status = status;
      this.lastError = message;
      this.emit('status', { status, message, filePath: this.filePath });
    }
  }

  setupFsWatcher() {
    if (this.fsWatcher || !this.filePath) return;
    try {
      if (fs.existsSync(this.filePath)) {
        this.fsWatcher = fs.watch(this.filePath, { persistent: false }, () => {
          this.pollNow(false);
        });
        this.fsWatcher.on('error', () => {
          // Polling timer will keep watching seamlessly
          if (this.fsWatcher) {
            try {
              this.fsWatcher.close();
            } catch {
              // ignore
            }
            this.fsWatcher = null;
          }
        });
      }
    } catch {
      // Polling fallback handles missing/locked files
    }
  }

  pollNow(isInitial) {
    if (this.isReading || !this.filePath) return;
    this.isReading = true;

    try {
      if (!fs.existsSync(this.filePath)) {
        this.setStatus('waiting', 'Waiting for Rust to create output_log.txt...');
        return;
      }

      if (!this.fsWatcher) {
        this.setupFsWatcher();
      }

      const stat = fs.statSync(this.filePath);
      this.setStatus('watching', null);

      const fileReplaced = Boolean(this.fileIno && stat.ino && stat.ino !== this.fileIno);

      // File truncated or replaced (Rust restarted)
      if (stat.size < this.offset || fileReplaced) {
        this.resetState();
        this.emitUpdate();
      }
      if (stat.ino) {
        this.fileIno = stat.ino;
      }

      if (stat.size > this.offset) {
        const fd = fs.openSync(this.filePath, 'r');
        let changed = false;
        const fallbackTs = stat.mtimeMs || Date.now();
        try {
          const buf = Buffer.allocUnsafe(Math.min(READ_CHUNK_SIZE, stat.size - this.offset));
          while (this.offset < stat.size) {
            const toRead = Math.min(buf.length, stat.size - this.offset);
            const bytesRead = fs.readSync(fd, buf, 0, toRead, this.offset);
            if (bytesRead <= 0) break;
            this.offset += bytesRead;
            const text = this.decoder.write(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
            if (text && this.processChunkText(text, fallbackTs)) {
              changed = true;
            }
          }
        } finally {
          fs.closeSync(fd);
        }

        if (isInitial) {
          // On initial catch-up of an existing file, flush any combatlog table right at EOF immediately
          if (this.flushParser()) changed = true;
        } else {
          // During live tailing, debounce EOF table flush so a multi-write dump is never torn in half
          this.scheduleIdleFlushIfNeeded();
        }

        if (changed || isInitial) {
          this.emitUpdate();
        }
      } else if (isInitial) {
        this.emitUpdate();
      }
    } catch (err) {
      this.setStatus('error', err.message);
    } finally {
      this.isReading = false;
    }
  }

  processChunkText(chunk, fallbackTimestampMs) {
    const combined = this.leftover + chunk;
    const lines = combined.split(/\r?\n/);
    this.leftover = lines.pop() || '';
    return this.ingestLines(lines, fallbackTimestampMs || Date.now());
  }

  ingestLines(lines, timestampMs) {
    let changed = false;
    for (const line of lines) {
      if (line.trim()) {
        this.rawLines.push(line);
      }
      const events = this.parser.feedLine(line, timestampMs);
      for (const evt of events) {
        if (this.timeline.ingestEvent(evt)) {
          changed = true;
        }
      }
    }
    if (this.rawLines.length > MAX_RAW_LINES) {
      this.rawLines = this.rawLines.slice(-MAX_RAW_LINES);
    }
    return changed;
  }

  flushParser() {
    this.clearIdleFlushTimer();
    let changed = false;
    for (const evt of this.parser.flush()) {
      if (this.timeline.ingestEvent(evt)) {
        changed = true;
      }
    }
    return changed;
  }

  scheduleIdleFlushIfNeeded() {
    this.clearIdleFlushTimer();
    if (!this.parser.hasActiveTable()) return;
    this.idleFlushTimer = setTimeout(() => {
      this.idleFlushTimer = null;
      if (this.flushParser()) {
        this.emitUpdate();
      }
    }, this.idleFlushMs);
  }

  /**
   * Inject synthetic lines (used by the built-in Live Simulator).
   */
  injectLines(lines, timestampMs = Date.now()) {
    let changed = this.ingestLines(lines, timestampMs);
    if (this.flushParser()) {
      changed = true;
    }
    if (changed) {
      this.emitUpdate();
    }
  }

  emitUpdate() {
    this.emit('update', {
      ...this.timeline.getSnapshot(),
      status: this.status,
      filePath: this.filePath,
    });
  }
}

module.exports = {
  RustLogWatcher,
};
