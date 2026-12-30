'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  RustLogStreamParser,
  parseCombatLogRow,
  parseDeathLine,
  parseKillLine,
  parseAgeSeconds,
  compileCustomDeathRegex,
} = require('../src/core/parser');
const { CombatTimeline } = require('../src/core/timeline');
const { RustLogWatcher } = require('../src/core/watcher');
const { buildSimulatorSteps } = require('../src/core/simulator');
const { parseSteamLibraryFolders, detectRustLogPath } = require('../src/core/steam');

const HEADER =
  'time    attacker id      target  id      weapon          ammo            area    distance old_hp new_hp info               hits integrity travel mismatch desync';

function iso(baseMs, offsetSec) {
  return new Date(baseMs + Math.round(offsetSec * 1000)).toISOString();
}

test('parseAgeSeconds supports seconds, compound h/m/s, and clock formats', () => {
  assert.equal(parseAgeSeconds('14.2s'), 14.2);
  assert.equal(parseAgeSeconds('0.8s'), 0.8);
  assert.equal(parseAgeSeconds('1m14.5s'), 74.5);
  assert.equal(parseAgeSeconds('1h2m3s'), 3723);
  assert.equal(parseAgeSeconds('-01:33.71'), 93.71);
});

test('parseCombatLogRow handles empty info, killed, and projectile_invalid without column drift', () => {
  const normal = parseCombatLogRow(
    '24.5s   you      111111  player  987654  rifle.ak        ammo.rifle      chest   38.4m    100.0  72.5                      1    1.00      0.08s  0.00m    12ms',
    null
  );
  assert.ok(normal);
  assert.equal(normal.direction, 'outgoing');
  assert.equal(normal.weaponDisplay, 'AK-47');
  assert.equal(normal.area, 'chest');
  assert.equal(normal.distance, 38.4);
  assert.equal(normal.damage, 27.5);
  assert.equal(normal.info, '');
  assert.equal(normal.hits, 1);
  assert.equal(normal.integrity, 1.0);
  assert.equal(normal.travel, '0.08s');
  assert.equal(normal.mismatch, '0.00m');
  assert.equal(normal.desync, '12ms');
  assert.equal(normal.isInvalid, false);
  assert.equal(normal.isKill, false);

  const invalid = parseCombatLogRow(
    '19.1s   you      111111  player  987654  rifle.ak        ammo.rifle      head    41.2m    72.5   72.5   projectile_los     1    1.00      0.09s  0.14m    38ms',
    null
  );
  assert.ok(invalid);
  assert.equal(invalid.info, 'projectile_los');
  assert.equal(invalid.isInvalid, true);
  assert.equal(invalid.isHeadshot, true);
  assert.equal(invalid.damage, 0);

  const kill = parseCombatLogRow(
    '12.0s   player   987654  you     111111  rifle.lr300     ammo.rifle      head    29.0m    45.0   0.0    killed             1    1.00      0.06s  0.00m    5ms',
    null
  );
  assert.ok(kill);
  assert.equal(kill.direction, 'incoming');
  assert.equal(kill.isKill, true);
  assert.equal(kill.info, 'killed');
  assert.equal(kill.desync, '5ms');
});

test('parseDeathLine parses real 2026 Rust "You died: killed by ..." and extracts clean name + SteamID', () => {
  const d1 = parseDeathLine('You were killed by ShadowRaider (76561198123456789)');
  assert.equal(d1.killerName, 'ShadowRaider');
  assert.equal(d1.killerSteamId, '76561198123456789');

  const dReal = parseDeathLine('You died: killed by TestKiller (76561198000000002)');
  assert.equal(dReal.killerName, 'TestKiller');
  assert.equal(dReal.killerSteamId, '76561198000000002');

  const dRealParen = parseDeathLine('You died (killed by TestKiller (76561198000000002))');
  assert.equal(dRealParen.killerName, 'TestKiller');
  assert.equal(dRealParen.killerSteamId, '76561198000000002');

  const d2 = parseDeathLine('You were killed by ToxicZerg with rifle.ak from 64.2m');
  assert.equal(d2.killerName, 'ToxicZerg');
  assert.equal(d2.weapon, 'AK-47');
  assert.equal(d2.distance, 64.2);

  const d3 = parseDeathLine('You died (Bleeding)');
  assert.equal(d3.killerName, 'Bleeding');
  assert.equal(d3.cause, 'environment');
});

test('OUTGOING KILL BANNER: emits green kill banner with fight summary and links modded victim names', () => {
  const modernHeader =
    'time  attacker        target          weapon        ammo         area     distance old_hp new_hp info    hits integrity travel mismatch desync';
  const parser = new RustLogStreamParser();
  const timeline = new CombatTimeline();
  const baseMs = Date.parse('2026-12-04T21:28:40.000Z');

  const lines = [
    `${iso(baseMs, 0)}|0x5470|${modernHeader}`,
    '28s   you             player_15606687 ak47u.entity  riflebullet  leg      88.4m    100.0  79.8            0    1.00      0.15s  0.00m    12',
    '27s   you             player_15606687 ak47u.entity  riflebullet  head     88.0m    79.8   38.3            0    1.00      0.15s  0.00m    12',
    '20s   you             player_15606687 ak47u.entity  riflebullet  leg      88.6m    7.0    2.2    killed   0    1.00      0.15s  0.00m    12',
    '',
  ];

  for (const l of lines) {
    for (const evt of parser.feedLine(l)) timeline.ingestEvent(evt);
  }
  for (const evt of parser.flush()) timeline.ingestEvent(evt);

  let items = timeline.getTimeline();
  assert.equal(items.length, 4);
  assert.equal(items[3].type, 'kill');
  assert.equal(items[3].victimName, '#15606687');
  assert.equal(items[3].weapon, 'AK-47');
  assert.equal(items[3].distance, 88.6);
  assert.equal(items[3].fightHits, 3);
  assert.equal(items[3].fightDamage, 67);

  // If a modded server also logs "You killed <Name> (<SteamID>)", it binds and backfills!
  for (const evt of parser.feedLine(`${iso(baseMs, -19.5)}|0x5470|You killed RoofSniper (76561198555555555)`)) {
    timeline.ingestEvent(evt);
  }
  items = timeline.getTimeline();
  assert.equal(items.length, 4);
  assert.equal(items[3].type, 'kill');
  assert.equal(items[3].victimName, 'RoofSniper');
  assert.equal(items[3].victimSteamId, '76561198555555555');
  assert.equal(items[0].targetResolvedName, 'RoofSniper');
});

test('CORE ALIGNMENT: combatlog_outgoing + 10s delay + death + 4 repeated F2 presses stays 100% locked', () => {
  const baseMs = Date.parse('2026-12-03T22:00:00.000Z');
  const parser = new RustLogStreamParser();
  const timeline = new CombatTimeline();

  const feedBlock = (lines) => {
    for (const l of lines) {
      for (const evt of parser.feedLine(l)) {
        timeline.ingestEvent(evt);
      }
    }
    for (const evt of parser.flush()) {
      timeline.ingestEvent(evt);
    }
  };

  // Player identity from Rust startup
  feedBlock([
    `${iso(baseMs, -120)}|0x5470|SteamID: 76561198000000001 (TestPlayer)`,
  ]);

  // T+3s: Player dies! Death line arrives IMMEDIATELY in output_log.txt.
  // (Earlier they landed 1 shot at T-40s, and 2 shots right before dying at T+0s and T+1s.)
  feedBlock([
    `${iso(baseMs, 3.0)}|0x5470|You were killed by ShadowRaider (76561198123456789)`,
  ]);

  // T+5s: Player presses F2 immediately (within 10s delay! T+0s and T+1s are NOT in combatlog yet!)
  feedBlock([
    `${iso(baseMs, 5.0)}|0x5470|------------------------------------------------`,
    `${iso(baseMs, 5.0)}|0x5470|${HEADER}`,
    '45.0s   you      111111  player  444444  rifle.ak        ammo.rifle      chest   55.0m    100.0  72.5                      1    1.00      0.10s  0.00m    0ms',
    '',
  ]);

  let items = timeline.getTimeline();
  assert.equal(items.length, 2);
  assert.equal(items[0].type, 'combat');
  assert.equal(items[0].targetId, '444444');
  assert.equal(items[1].type, 'death');
  assert.equal(items[1].killerName, 'ShadowRaider');

  // T+16s: Player presses F2 AGAIN after 10s delay expires!
  // Now the two pre-death hits (at T+0s -> 16.0s ago, and T+1s -> 15.0s ago) finally appear!
  // Also simulate +0.3s server tick jitter on the older hit (56.3s instead of 56.0s).
  feedBlock([
    `${iso(baseMs, 16.0)}|0x5470|------------------------------------------------`,
    `${iso(baseMs, 16.0)}|0x5470|${HEADER}`,
    '56.3s   you      111111  player  444444  rifle.ak        ammo.rifle      chest   55.0m    100.0  72.5                      1    1.00      0.10s  0.00m    0ms',
    '16.0s   you      111111  player  987654  rifle.ak        ammo.rifle      chest   22.1m    100.0  65.0                      1    1.00      0.04s  0.00m    4ms',
    '15.0s   you      111111  player  987654  rifle.ak        ammo.rifle      head    22.0m    65.0   8.0                       1    1.00      0.04s  0.00m    4ms',
    '',
  ]);

  items = timeline.getTimeline();
  assert.equal(items.length, 4, 'No duplicate of 444444 hit, and both pre-death hits added');
  assert.deepEqual(
    items.map((x) => (x.type === 'death' ? `DEATH:${x.killerName}` : `HIT:${x.targetId}:${x.newHp}`)),
    [
      'HIT:444444:72.5',
      'HIT:987654:65',
      'HIT:987654:8',
      'DEATH:ShadowRaider', // Pre-death hits MUST slot ABOVE the death!
    ]
  );

  // T+50s: Player respawned, shot someone else at T+35s (15.0s ago), and presses F2 a 3rd time!
  feedBlock([
    `${iso(baseMs, 50.0)}|0x5470|------------------------------------------------`,
    `${iso(baseMs, 50.0)}|0x5470|${HEADER}`,
    '90.1s   you      111111  player  444444  rifle.ak        ammo.rifle      chest   55.0m    100.0  72.5                      1    1.00      0.10s  0.00m    0ms',
    '49.9s   you      111111  player  987654  rifle.ak        ammo.rifle      chest   22.1m    100.0  65.0                      1    1.00      0.04s  0.00m    4ms',
    '48.9s   you      111111  player  987654  rifle.ak        ammo.rifle      head    22.0m    65.0   8.0                       1    1.00      0.04s  0.00m    4ms',
    '15.0s   you      111111  player  777777  smg.mp5         ammo.pistol     chest   14.2m    100.0  78.0                      1    1.00      0.03s  0.00m    0ms',
    '',
  ]);

  items = timeline.getTimeline();
  assert.equal(items.length, 5);
  assert.deepEqual(
    items.map((x) => (x.type === 'death' ? `DEATH:${x.killerName}` : `HIT:${x.targetId}:${x.newHp}`)),
    [
      'HIT:444444:72.5',
      'HIT:987654:65',
      'HIT:987654:8',
      'DEATH:ShadowRaider', // Still locked right between Life 1 and Life 2!
      'HIT:777777:78',
    ]
  );
  assert.equal(items[2].lifeIndex, 1);
  assert.equal(items[3].lifeIndex, 1);
  assert.equal(items[4].lifeIndex, 2);

  // T+62s: 4th F2 press with no new hits -> exact same IDs and exact same order!
  const prevIds = items.map((x) => x.id);
  feedBlock([
    `${iso(baseMs, 62.0)}|0x5470|${HEADER}`,
    '62.2s   you      111111  player  987654  rifle.ak        ammo.rifle      chest   22.1m    100.0  65.0                      1    1.00      0.04s  0.00m    4ms',
    '61.2s   you      111111  player  987654  rifle.ak        ammo.rifle      head    22.0m    65.0   8.0                       1    1.00      0.04s  0.00m    4ms',
    '27.1s   you      111111  player  777777  smg.mp5         ammo.pistol     chest   14.2m    100.0  78.0                      1    1.00      0.03s  0.00m    0ms',
    '',
  ]);

  const itemsAfter4th = timeline.getTimeline();
  assert.deepEqual(
    itemsAfter4th.map((x) => x.id),
    prevIds
  );
});

test('CORE ALIGNMENT: full combatlog binds death permanently to fatal incoming hit & backfills killer name', () => {
  const baseMs = Date.parse('2026-12-03T23:00:00.000Z');
  const parser = new RustLogStreamParser();
  const timeline = new CombatTimeline();

  const feedBlock = (lines) => {
    for (const l of lines) {
      for (const evt of parser.feedLine(l)) {
        timeline.ingestEvent(evt);
      }
    }
    for (const evt of parser.flush()) {
      timeline.ingestEvent(evt);
    }
  };

  // T+4s: Death line logged immediately
  feedBlock([
    `${iso(baseMs, 4.0)}|0x5470|You were killed by SweatLord (76561198999999999)`,
  ]);

  // T+18s: Full `combatlog` arrives containing both outgoing & incoming hits, including fatal hit at T+3.5s
  feedBlock([
    `${iso(baseMs, 18.0)}|0x5470|${HEADER}`,
    '17.0s   you      111111  player  555555  rifle.ak        ammo.rifle      chest   30.0m    100.0  65.0                      1    1.00      0.05s  0.00m    0ms',
    '16.0s   player   555555  you     111111  rifle.lr300     ammo.rifle      chest   30.1m    100.0  60.0                      1    1.00      0.05s  0.00m    0ms',
    '14.5s   player   555555  you     111111  rifle.lr300     ammo.rifle      head    30.1m    60.0   0.0    killed             1    1.00      0.05s  0.00m    0ms',
    '',
  ]);

  const items = timeline.getTimeline();
  assert.equal(items.length, 4);
  assert.equal(items[2].isKill, true);
  assert.equal(items[3].type, 'death');
  assert.equal(items[3].matchMethod, 'fatal_hit');
  assert.equal(items[3].anchorCombatEventId, items[2].id);
  assert.equal(items[3].weapon, 'LR-300');
  assert.equal(items[3].distance, 30.1);

  // Killer name back-filled onto BOTH earlier incoming hit AND your outgoing hit against entity 555555!
  assert.equal(items[0].targetResolvedName, 'SweatLord');
  assert.equal(items[1].attackerResolvedName, 'SweatLord');
  assert.equal(items[2].attackerResolvedName, 'SweatLord');
});

test('REAL 2026 RUST FORMAT: combined actor_id (player_94895173), entity weapons, and integer desync', () => {
  const modernHeader =
    'time  attacker        target          weapon        ammo         area     distance old_hp new_hp info               hits integrity travel mismatch desync';
  const parser = new RustLogStreamParser();
  const timeline = new CombatTimeline();
  const baseMs = Date.parse('2026-12-04T21:16:00.000Z');

  const lines = [
    `${iso(baseMs, 0)}|0x5470|${modernHeader}`,
    '39s   player_94895173 you             ak47u.entity  riflebullet  hand     9.3m     100.0  77.1                      0    1.00      0.02s  0.00m    12',
    '38s   player_94895173 you             ak47u.entity  riflebullet  head     9.5m     10.0   100.0                     0    1.00      0.03s  0.00m    14',
    '30s   you             player_75931050 ak47u.entity  riflebullet  arm      17.6m    100.0  77.5                      0    1.00      0.05s  0.00m    9',
    '28s   you             player_75931050 N/A           N/A          generic  18.6m    0.0    500.0  projectile_invalid 0    0.00      0.05s  0.00m    18',
    '',
  ];

  for (const l of lines) {
    for (const evt of parser.feedLine(l)) timeline.ingestEvent(evt);
  }
  for (const evt of parser.flush()) timeline.ingestEvent(evt);

  const items = timeline.getTimeline();
  assert.equal(items.length, 4);

  // Incoming hit
  assert.equal(items[0].direction, 'incoming');
  assert.equal(items[0].attacker, 'player');
  assert.equal(items[0].attackerId, '94895173');
  assert.equal(items[0].target, 'you');
  assert.equal(items[0].weaponDisplay, 'AK-47');
  assert.equal(items[0].ammoDisplay, '5.56');
  assert.equal(items[0].area, 'hand');
  assert.equal(items[0].distance, 9.3);
  assert.equal(items[0].info, '');
  assert.equal(items[0].desync, '12ms');
  assert.equal(items[0].isInvalid, false);

  // Aim-train headshot reset (10 -> 100) is NOT marked invalid
  assert.equal(items[1].direction, 'incoming');
  assert.equal(items[1].area, 'head');
  assert.equal(items[1].isHeadshot, true);
  assert.equal(items[1].info, '');
  assert.equal(items[1].isInvalid, false);

  // Outgoing hit
  assert.equal(items[2].direction, 'outgoing');
  assert.equal(items[2].attacker, 'you');
  assert.equal(items[2].target, 'player');
  assert.equal(items[2].targetId, '75931050');
  assert.equal(items[2].weaponDisplay, 'AK-47');
  assert.equal(items[2].area, 'arm');
  assert.equal(items[2].info, '');
  assert.equal(items[2].isInvalid, false);

  // Invalid projectile row keeps ONLY "projectile_invalid" in info (no metric bleed!)
  assert.equal(items[3].direction, 'outgoing');
  assert.equal(items[3].weaponDisplay, 'N/A');
  assert.equal(items[3].info, 'projectile_invalid');
  assert.equal(items[3].isInvalid, true);
  assert.equal(items[3].desync, '18ms');

  const stats = timeline.getStats();
  assert.equal(stats.lastDumpMode, 'full');
  assert.equal(stats.outgoingInvalids, 1);
  assert.equal(stats.outgoingHits, 1);
  assert.equal(stats.incomingHits, 2);
});

test('RustLogWatcher tails file appends and resets cleanly on file truncation (Rust restart)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rust-combatlog-test-'));
  const logFile = path.join(tmpDir, 'output_log.txt');
  const baseMs = Date.parse('2026-12-03T23:30:00.000Z');

  fs.writeFileSync(
    logFile,
    [
      `${iso(baseMs, 0)}|0x5470|SteamID: 76561198000000001 (TestPlayer)`,
      `${iso(baseMs, 10)}|0x5470|${HEADER}`,
      '12.0s   you      111111  player  333333  rifle.ak        ammo.rifle      head    20.0m    100.0  20.0                      1    1.00      0.03s  0.00m    0ms',
      '',
    ].join('\n'),
    'utf8'
  );

  const watcher = new RustLogWatcher({ filePath: logFile });
  watcher.start(logFile);
  assert.equal(watcher.timeline.getTimeline().length, 1);

  // Append a death event
  fs.appendFileSync(
    logFile,
    `${iso(baseMs, 15)}|0x5470|You were killed by RoofCamper (76561198111111111)\n`,
    'utf8'
  );
  watcher.pollNow(false);
  assert.equal(watcher.timeline.getTimeline().length, 2);

  // Simulate Rust restarting (truncates output_log.txt to smaller file)
  fs.writeFileSync(logFile, `${iso(baseMs, 100)}|0x5470|Bootstrap Startup\n`, 'utf8');
  watcher.pollNow(false);
  assert.equal(watcher.timeline.getTimeline().length, 0);

  watcher.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('parseDeathLine and parseKillLine reject chat & other-player killfeed false positives', () => {
  assert.equal(parseDeathLine('[CHAT] Bob: I got killed by a bear'), null);
  assert.equal(parseDeathLine('[DeathNotes] Alice was killed by Bob (76561198000000001)'), null);
  assert.equal(parseDeathLine('SomePlayer was killed by Auto Turret'), null);
  assert.equal(parseKillLine('[CHAT] Alice: hey you killed me!'), null);
  assert.equal(parseKillLine('Player: you killed my horse'), null);

  // Legitimate standalone & custom regex lines still match
  const standalone = parseDeathLine('Killed by Bear');
  assert.ok(standalone);
  assert.equal(standalone.killerName, 'Bear');

  const { regex, error } = compileCustomDeathRegex('slain by (?<killer>.+?) \\((?<steamid>7656119\\d{10})\\)');
  assert.equal(error, null);
  const custom = parseDeathLine('slain by ModBoss (76561198123456789)', regex);
  assert.equal(custom.killerName, 'ModBoss');
  assert.equal(custom.killerSteamId, '76561198123456789');

  const bad = compileCustomDeathRegex('[unclosed');
  assert.equal(bad.regex, null);
  assert.ok(bad.error);
});

test('same-second sandwiched hits keep chronological order without timestamp inversion', () => {
  const modernHeader =
    'time  attacker        target          weapon        ammo         area     distance old_hp new_hp info    hits integrity travel mismatch desync';
  const parser = new RustLogStreamParser();
  const timeline = new CombatTimeline();
  const baseMs = Date.parse('2026-12-04T22:00:00.000Z');

  const feed = (lines) => {
    for (const l of lines) {
      for (const evt of parser.feedLine(l)) timeline.ingestEvent(evt);
    }
    for (const evt of parser.flush()) timeline.ingestEvent(evt);
  };

  // Dump 1 (outgoing only): two hits in the same whole second ("20s")
  feed([
    `${iso(baseMs, 20)}|0x5470|${modernHeader}`,
    '20s   you             player_111      ak47u.entity  riflebullet  chest    20.0m    100.0  70.0            0    1.00      0.04s  0.00m    5',
    '20s   you             player_111      ak47u.entity  riflebullet  head     20.0m    70.0   20.0            0    1.00      0.04s  0.00m    5',
    '',
  ]);

  // Dump 2 (full combatlog): an incoming hit sandwiched between those two same-second outgoing hits
  feed([
    `${iso(baseMs, 30)}|0x5470|${modernHeader}`,
    '30s   you             player_111      ak47u.entity  riflebullet  chest    20.0m    100.0  70.0            0    1.00      0.04s  0.00m    5',
    '30s   player_111      you             lr300.entity  riflebullet  chest    20.0m    100.0  65.0            0    1.00      0.04s  0.00m    5',
    '30s   you             player_111      ak47u.entity  riflebullet  head     20.0m    70.0   20.0            0    1.00      0.04s  0.00m    5',
    '',
  ]);

  const items = timeline.getTimeline();
  assert.equal(items.length, 3);
  assert.ok(items[1].timestampMs <= items[2].timestampMs, 'sandwiched hit must not jump after next anchor');
});

test('summarizeOutgoingFight does not double-count hits from an earlier kill on the same player', () => {
  const modernHeader =
    'time  attacker        target          weapon        ammo         area     distance old_hp new_hp info    hits integrity travel mismatch desync';
  const parser = new RustLogStreamParser();
  const timeline = new CombatTimeline();
  const baseMs = Date.parse('2026-12-04T22:10:00.000Z');

  const lines = [
    `${iso(baseMs, 50)}|0x5470|${modernHeader}`,
    // Fight 1: 2 hits = 100 dmg -> kill #1
    '40s   you             player_555      ak47u.entity  riflebullet  chest    20.0m    100.0  50.0            0    1.00      0.04s  0.00m    5',
    '39s   you             player_555      ak47u.entity  riflebullet  head     20.0m    50.0   0.0    killed   0    1.00      0.04s  0.00m    5',
    // Fight 2 (20s later, same player respawned): 2 hits = 100 dmg -> kill #2
    '20s   you             player_555      ak47u.entity  riflebullet  chest    18.0m    100.0  40.0            0    1.00      0.04s  0.00m    5',
    '19s   you             player_555      ak47u.entity  riflebullet  head     18.0m    40.0   0.0    killed   0    1.00      0.04s  0.00m    5',
    '',
  ];

  for (const l of lines) {
    for (const evt of parser.feedLine(l)) timeline.ingestEvent(evt);
  }
  for (const evt of parser.flush()) timeline.ingestEvent(evt);

  const kills = timeline.getTimeline().filter((i) => i.type === 'kill');
  assert.equal(kills.length, 2);
  assert.equal(kills[0].fightHits, 2);
  assert.equal(kills[0].fightDamage, 100);
  assert.equal(kills[1].fightHits, 2);
  assert.equal(kills[1].fightDamage, 100);
});

test('CombatTimeline prunes oldest events at maxEvents and supports autoClearOnServerSwitch', () => {
  const timeline = new CombatTimeline({ maxEvents: 3, autoClearOnServerSwitch: true });
  const baseMs = Date.parse('2026-12-04T22:20:00.000Z');

  timeline.ingestEvent({ type: 'metadata', timestampMs: baseMs, meta: { type: 'player_identity', userName: 'TestPlayer', steamId: '76561198000000001' } });
  timeline.ingestEvent({ type: 'metadata', timestampMs: baseMs, meta: { type: 'server_connected', server: 'Server A' } });

  const makeRow = (age, newHp) => parseCombatLogRow(
    `${age}s   you             player_999      ak47u.entity  riflebullet  chest    25.0m    100.0  ${newHp.toFixed(1)}            0    1.00      0.05s  0.00m    5`,
    null
  );

  timeline.ingestCombatDump([makeRow(40, 80), makeRow(30, 60), makeRow(20, 40), makeRow(10, 20)], baseMs + 50000);
  assert.equal(timeline.combatEvents.length, 3);
  assert.equal(timeline.combatEvents[0].newHp, 60);

  // Switching servers auto-clears combat events while preserving player identity
  timeline.ingestEvent({ type: 'metadata', timestampMs: baseMs + 60000, meta: { type: 'server_connected', server: 'Server B' } });
  assert.equal(timeline.combatEvents.length, 0);
  assert.equal(timeline.serverName, 'Server B');
  assert.equal(timeline.playerIdentity.userName, 'TestPlayer');
});

test('RustLogWatcher debounces EOF combatlog flush across split writes and decodes UTF-8 safely', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rust-combatlog-split-'));
  const logFile = path.join(tmpDir, 'output_log.txt');
  const baseMs = Date.parse('2026-12-04T22:30:00.000Z');
  const modernHeader =
    'time  attacker        target          weapon        ammo         area     distance old_hp new_hp info    hits integrity travel mismatch desync';

  fs.writeFileSync(logFile, `${iso(baseMs, 0)}|0x5470|Bootstrap Startup\n`, 'utf8');

  const watcher = new RustLogWatcher({ filePath: logFile, idleFlushMs: 60 });
  watcher.start(logFile);

  // Write first half of a combatlog dump WITHOUT trailing blank line
  fs.appendFileSync(
    logFile,
    [
      `${iso(baseMs, 10)}|0x5470|${modernHeader}`,
      '20s   you             player_888      ak47u.entity  riflebullet  chest    25.0m    100.0  70.0            0    1.00      0.05s  0.00m    5',
      '',
    ].join('\n'),
    'utf8'
  );
  watcher.pollNow(false);

  // Immediately append the second half before idleFlushMs expires
  fs.appendFileSync(
    logFile,
    [
      '19s   you             player_888      ak47u.entity  riflebullet  head     25.0m    70.0   20.0            0    1.00      0.05s  0.00m    5',
      `${iso(baseMs, 11)}|0x5470|You died: killed by ☠️Slayer☠️ (76561198123456789)`,
      '',
    ].join('\n'),
    'utf8'
  );
  watcher.pollNow(false);

  // Wait past idleFlushMs just in case
  await new Promise((r) => setTimeout(r, 90));

  const items = watcher.timeline.getTimeline();
  assert.equal(items.length, 3, 'Both split combatlog rows + Unicode death banner must be preserved');
  assert.equal(watcher.timeline.dumpCount, 1, 'Split write should count as a single F2 dump');
  assert.equal(items[2].type, 'death');
  assert.equal(items[2].killerName, '☠️Slayer☠️');

  watcher.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('buildSimulatorSteps produces valid modern combatlog scenarios for both modes', () => {
  for (const mode of ['outgoing', 'full']) {
    const parser = new RustLogStreamParser();
    const timeline = new CombatTimeline();
    for (const step of buildSimulatorSteps(mode)) {
      for (const l of step.lines) {
        for (const evt of parser.feedLine(l)) timeline.ingestEvent(evt);
      }
      for (const evt of parser.flush()) timeline.ingestEvent(evt);
    }
    const items = timeline.getTimeline();
    const deaths = items.filter((i) => i.type === 'death');
    const kills = items.filter((i) => i.type === 'kill');
    assert.equal(deaths.length, 1);
    assert.equal(kills.length, 1);
    assert.equal(timeline.serverName, 'Rustafied EU Main (Demo)');
    if (mode === 'full') {
      assert.equal(deaths[0].matchMethod, 'fatal_hit');
    }
  }
});

test('parseSteamLibraryFolders prioritizes Rust AppID 252490 and supports legacy VDF format', () => {
  const modernVdf = `
"libraryfolders"
{
  "0"
  {
    "path"    "C:\\\\Program Files (x86)\\\\Steam"
    "apps"
    {
      "730"   "12345"
    }
  }
  "1"
  {
    "path"    "D:\\\\SteamLibrary"
    "apps"
    {
      "252490"  "987654321"
    }
  }
}
`;
  const libs = parseSteamLibraryFolders(modernVdf);
  assert.equal(libs.length, 2);
  assert.equal(libs[0].path, path.normalize('D:\\SteamLibrary'));
  assert.equal(libs[0].hasRust, true);
  assert.equal(libs[1].path, path.normalize('C:\\Program Files (x86)\\Steam'));

  const legacyVdf = `
"LibraryFolders"
{
  "1"   "E:\\\\Games\\\\SteamLibrary"
}
`;
  const legacyLibs = parseSteamLibraryFolders(legacyVdf);
  assert.equal(legacyLibs.length, 1);
  assert.equal(legacyLibs[0].path, path.normalize('E:\\Games\\SteamLibrary'));
});

test('detectRustLogPath finds Rust on a non-default drive via libraryfolders.vdf', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pie-steam-detect-'));
  const fakeSteam = path.join(tmpDir, 'Steam');
  const fakeLib = path.join(tmpDir, 'D_SteamLibrary');
  const fakeRust = path.join(fakeLib, 'steamapps', 'common', 'Rust');

  fs.mkdirSync(path.join(fakeSteam, 'steamapps'), { recursive: true });
  fs.mkdirSync(fakeRust, { recursive: true });
  fs.writeFileSync(path.join(fakeRust, 'RustClient.exe'), '', 'utf8');

  const vdf = `"libraryfolders"\n{\n  "0"\n  {\n    "path" "${fakeLib.replace(/\\/g, '\\\\')}"\n    "apps"\n    {\n      "252490" "1"\n    }\n  }\n}\n`;
  fs.writeFileSync(path.join(fakeSteam, 'steamapps', 'libraryfolders.vdf'), vdf, 'utf8');

  const detected = detectRustLogPath({ steamRoots: [fakeSteam], drives: [] });
  assert.equal(detected.found, true);
  assert.equal(detected.source, 'steam_vdf');
  assert.equal(detected.rustDir, path.normalize(fakeRust));
  assert.equal(detected.logPath, path.join(path.normalize(fakeRust), 'output_log.txt'));
  assert.equal(detected.logExists, false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
