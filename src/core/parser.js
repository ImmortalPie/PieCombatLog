'use strict';

/**
 * Rust output_log.txt parser
 * Handles:
 *  - Unity 6 `-timestamps` lines: `2026-12-03T21:36:38.451Z|0x5470|<message>`
 *  - Plain / non-timestamped log lines (uses fallback wall-clock timestamp)
 *  - Multi-line Unity Debug.Log blocks (header line has timestamp, table rows follow without prefix)
 *  - Both modern Rust `combatlog` (`player_94895173`, combined actor+id) AND legacy separate-`id` columns
 *  - Both `combatlog` and `combatlog_outgoing` tables, including empty `info` cells & integer `desync`
 *  - Death lines (`You were killed by ...`, `You died: killed by ...`, `You died ...`, plus custom regex)
 *  - Session metadata (SteamID, username, Rust restart markers, server connect/disconnect)
 */

const UNITY_PREFIX_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z)\|(?:0x[0-9a-fA-F]+)\|(.*)$/;
const CHAT_LINE_RE = /^\[?(?:chat|global|team)\]?[\s:]/i;

// Known Rust weapon shortnames & .entity prefab names -> clean display names
const WEAPON_DISPLAY_NAMES = {
  // Shortnames
  'rifle.ak': 'AK-47',
  'rifle.ak.ice': 'AK-47 (Ice)',
  'rifle.ak.diver': 'AK-47 (Diver)',
  'rifle.lr300': 'LR-300',
  'rifle.bolt': 'Bolt Action',
  'rifle.l96': 'L96',
  'rifle.m39': 'M39',
  'rifle.semiauto': 'SAR',
  'rifle.sks': 'SKS',
  'smg.mp5': 'MP5A4',
  'smg.thompson': 'Thompson',
  'smg.2': 'Custom SMG',
  'lmg.m249': 'M249',
  'hmlmg': 'HMLMG',
  'pistol.python': 'Python',
  'pistol.semiauto': 'P250',
  'pistol.m92': 'M92',
  'pistol.revolver': 'Revolver',
  'pistol.eoka': 'Eoka',
  'pistol.nailgun': 'Nailgun',
  'pistol.prototype17': 'Prototype 17',
  'shotgun.pump': 'Pump Shotgun',
  'shotgun.double': 'Double Barrel',
  'shotgun.spas12': 'Spas-12',
  'shotgun.waterpipe': 'Waterpipe',
  'shotgun.m4': 'M4 Shotgun',
  'bow.hunting': 'Hunting Bow',
  'bow.compound': 'Compound Bow',
  'crossbow': 'Crossbow',
  'multiplegrenadelauncher': 'MGL',
  'rocket.launcher': 'Rocket Launcher',
  'homingmissile.launcher': 'Homing Missile',
  'minigun': 'Minigun',
  'speargun': 'Speargun',
  'grenade.f1': 'F1 Grenade',
  'grenade.beancan': 'Beancan',
  'explosive.satchel': 'Satchel',
  'explosive.timed': 'C4',
  'spear.wooden': 'Wooden Spear',
  'spear.stone': 'Stone Spear',
  'machete': 'Machete',
  'knife.combat': 'Combat Knife',
  'knife.bone': 'Bone Knife',
  'longsword': 'Longsword',
  'salvaged.cleaver': 'Salvaged Cleaver',
  'salvaged.sword': 'Salvaged Sword',
  'paddle': 'Paddle',
  'rock': 'Rock',
  'torch': 'Torch',
  'hatchet': 'Hatchet',
  'pickaxe': 'Pickaxe',
  'jackhammer': 'Jackhammer',
  'chainsaw': 'Chainsaw',
  // Entity names logged in Rust combatlog (with `.entity` stripped)
  'ak47u': 'AK-47',
  'ak47u_ice': 'AK-47 (Ice)',
  'ak47u_diver': 'AK-47 (Diver)',
  'lr300': 'LR-300',
  'semi_auto_rifle': 'SAR',
  'bolt_rifle': 'Bolt Action',
  'l96': 'L96',
  'm39': 'M39',
  'sks': 'SKS',
  'mp5': 'MP5A4',
  'thompson': 'Thompson',
  'smg': 'Custom SMG',
  'm249': 'M249',
  'python': 'Python',
  'p250': 'P250',
  'semi_auto_pistol': 'P250',
  'm92': 'M92',
  'revolver': 'Revolver',
  'eoka': 'Eoka',
  'nailgun': 'Nailgun',
  'prototype17': 'Prototype 17',
  'pump_shotgun': 'Pump Shotgun',
  'double_shotgun': 'Double Barrel',
  'spas12': 'Spas-12',
  'waterpipe_shotgun': 'Waterpipe',
  'm4_shotgun': 'M4 Shotgun',
  'bow_hunting': 'Hunting Bow',
  'compound_bow': 'Compound Bow',
  'autoturret_deployed': 'Auto Turret',
  'guntrap.deployed': 'Shotgun Trap',
  'flameturret.deployed': 'Flame Turret',
  'sam_site_turret_deployed': 'SAM Site',
  'sentry.scientist.static': 'Outpost Turret',
};

const AMMO_DISPLAY_NAMES = {
  'ammo.rifle': '5.56',
  'ammo.rifle.explosive': '5.56 Explo',
  'ammo.rifle.incendiary': '5.56 Incen',
  'ammo.rifle.hv': '5.56 HV',
  'ammo.pistol': 'Pistol',
  'ammo.pistol.fire': 'Pistol Incen',
  'ammo.pistol.hv': 'Pistol HV',
  'ammo.shotgun': 'Buckshot',
  'ammo.shotgun.slug': 'Slug',
  'ammo.shotgun.fire': 'Incen Shell',
  'ammo.handmade.shell': 'Handmade',
  'arrow.wooden': 'Arrow',
  'arrow.hv': 'HV Arrow',
  'arrow.fire': 'Fire Arrow',
  'arrow.bone': 'Bone Arrow',
  'ammo.nailgun.nails': 'Nails',
  'ammo.rocket.basic': 'Rocket',
  'ammo.rocket.hv': 'HV Rocket',
  'ammo.rocket.fire': 'Incen Rocket',
  // Rust projectile shortnames logged in combatlog
  'riflebullet': '5.56',
  'riflebullet_explosive': '5.56 Explo',
  'riflebullet_fire': '5.56 Incen',
  'riflebullet_hv': '5.56 HV',
  'pistolbullet': 'Pistol',
  'pistolbullet_fire': 'Pistol Incen',
  'pistolbullet_hv': 'Pistol HV',
  'shotgunslug': 'Slug',
  'shotgun_slug': 'Slug',
  'shotgun_buckshot': 'Buckshot',
  'buckshot': 'Buckshot',
  'shotgun_fire': 'Incen Shell',
  'handmade_shell': 'Handmade',
  'arrow_wooden': 'Arrow',
  'arrow_hv': 'HV Arrow',
  'arrow_fire': 'Fire Arrow',
  'arrow_bone': 'Bone Arrow',
  'nailgun_nails': 'Nails',
};

function formatWeaponName(raw) {
  if (!raw || raw === '-' || raw === 'generic') return '—';
  if (raw.toUpperCase() === 'N/A') return 'N/A';
  const stripped = raw.replace(/\.entity$/i, '');
  return WEAPON_DISPLAY_NAMES[stripped.toLowerCase()] || stripped;
}

function formatAmmoName(raw) {
  if (!raw || raw === '-' || raw === 'generic' || raw.toUpperCase() === 'N/A') return '';
  return AMMO_DISPLAY_NAMES[raw.toLowerCase()] || raw;
}

function compileCustomDeathRegex(regexStr) {
  const trimmed = (regexStr || '').trim();
  if (!trimmed) return { regex: null, error: null };
  try {
    return { regex: new RegExp(trimmed, 'i'), error: null };
  } catch (err) {
    return { regex: null, error: err.message };
  }
}

/**
 * Split a combined Rust actor token like "player_94895173" or "scientistnpc_12345"
 * into { role: 'player', id: '94895173' }.
 * Leaves "you" as { role: 'you', id: '-' }.
 */
function splitActorToken(token) {
  const s = (token || '').trim();
  if (!s) return { role: 'unknown', id: '-' };
  if (s.toLowerCase() === 'you') return { role: 'you', id: '-' };

  const m = /^(.+?)_(\d+)$/.exec(s);
  if (m) {
    return { role: m[1], id: m[2] };
  }
  return { role: s, id: '-' };
}

/**
 * Strip Unity `-timestamps` prefix if present.
 */
function stripUnityPrefix(rawLine, fallbackTimestampMs = Date.now()) {
  const line = rawLine.replace(/\r$/, '');
  const m = UNITY_PREFIX_RE.exec(line);
  if (m) {
    const parsed = Date.parse(m[1]);
    return {
      timestampMs: Number.isFinite(parsed) ? parsed : fallbackTimestampMs,
      hasExplicitTimestamp: true,
      text: m[2],
      raw: line,
    };
  }
  return {
    timestampMs: fallbackTimestampMs,
    hasExplicitTimestamp: false,
    text: line,
    raw: line,
  };
}

/**
 * Parse a relative combatlog age token into seconds.
 * Supports:
 *  - "14.2s", "14s", "14.2"
 *  - "1m14s", "1m14.2s", "2h3m4s"
 *  - "-01:33.71", "01:33.71"
 */
function parseAgeSeconds(token) {
  if (!token) return null;
  const s = token.trim();

  let m = /^(\d+(?:\.\d+)?)s?$/i.exec(s);
  if (m) return parseFloat(m[1]);

  m = /^(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s$/i.exec(s);
  if (m && (m[1] !== undefined || m[2] !== undefined)) {
    const hours = m[1] ? parseInt(m[1], 10) : 0;
    const mins = m[2] ? parseInt(m[2], 10) : 0;
    const secs = parseFloat(m[3]);
    return Number((hours * 3600 + mins * 60 + secs).toFixed(3));
  }

  m = /^-?(\d+):(\d+(?:\.\d+)?)$/.exec(s);
  if (m) {
    return Number((parseInt(m[1], 10) * 60 + parseFloat(m[2])).toFixed(3));
  }

  return null;
}

/**
 * Check if a line is a Rust combatlog table header.
 * Supports BOTH modern (combined actor+id) and legacy (separate id columns) formats.
 */
function parseCombatLogHeader(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const tokens = trimmed.split(/\s+/).map((t) => t.toLowerCase());
  if (
    tokens.length >= 8 &&
    tokens[0] === 'time' &&
    tokens.includes('attacker') &&
    tokens.includes('target') &&
    tokens.includes('weapon') &&
    tokens.includes('old_hp') &&
    tokens.includes('new_hp')
  ) {
    let idCount = 0;
    const columnNames = tokens.map((name) => {
      if (name === 'id') {
        idCount += 1;
        return idCount === 1 ? 'attacker_id' : 'target_id';
      }
      return name;
    });
    return {
      columnNames,
      hasSeparateIdColumns: idCount >= 2,
    };
  }
  return null;
}

/**
 * Parse a single combatlog row using smart left-and-right typed token parsing.
 */
function parseCombatLogRow(text, header) {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (
    trimmed.startsWith('---') ||
    trimmed.startsWith('+') ||
    trimmed.startsWith('UnityEngine.') ||
    trimmed.startsWith('(') ||
    trimmed.toLowerCase().startsWith('time ')
  ) {
    return null;
  }

  const tokens = trimmed.split(/\s+/);
  if (tokens.length < 9) return null;

  const ageSeconds = parseAgeSeconds(tokens[0]);
  if (ageSeconds === null) return null;

  // Locate the distance + old_hp + new_hp anchor triad: e.g. "9.3m  100.0  77.1"
  let distIdx = -1;
  for (let i = 5; i <= Math.min(tokens.length - 3, 12); i++) {
    if (
      /^\d+(?:\.\d+)?m$/i.test(tokens[i]) &&
      /^-?\d+(?:\.\d+)?$/.test(tokens[i + 1]) &&
      /^-?\d+(?:\.\d+)?$/.test(tokens[i + 2])
    ) {
      distIdx = i;
      break;
    }
  }

  if (distIdx === -1) return null;

  const useSeparateIds =
    header
      ? header.hasSeparateIdColumns
      : distIdx >= 8 && (/^\d+$/.test(tokens[2]) || tokens[2] === '-') && (/^\d+$/.test(tokens[4]) || tokens[4] === '-');

  let attacker;
  let attackerId;
  let target;
  let targetId;
  let weaponStartIdx;

  if (useSeparateIds) {
    attacker = tokens[1];
    attackerId = tokens[2];
    target = tokens[3];
    targetId = tokens[4];
    weaponStartIdx = 5;
  } else {
    const atk = splitActorToken(tokens[1]);
    const tgt = splitActorToken(tokens[2]);
    attacker = atk.role;
    attackerId = atk.id;
    target = tgt.role;
    targetId = tgt.id;
    weaponStartIdx = 3;
  }

  let weapon = '-';
  let ammo = '-';
  let area = 'generic';

  const middleCount = distIdx - weaponStartIdx;
  if (middleCount === 3) {
    weapon = tokens[weaponStartIdx];
    ammo = tokens[weaponStartIdx + 1];
    area = tokens[weaponStartIdx + 2];
  } else if (middleCount === 2) {
    weapon = tokens[weaponStartIdx];
    area = tokens[weaponStartIdx + 1];
  } else if (middleCount > 3) {
    area = tokens[distIdx - 1];
    ammo = tokens[distIdx - 2];
    weapon = tokens.slice(weaponStartIdx, distIdx - 2).join(' ');
  } else if (middleCount === 1) {
    weapon = tokens[weaponStartIdx];
  }

  const distance = parseFloat(tokens[distIdx].replace(/m$/i, ''));
  const oldHp = parseFloat(tokens[distIdx + 1]);
  const newHp = parseFloat(tokens[distIdx + 2]);

  // Tail after new_hp: [info...] [hits] [integrity] [travel] [mismatch] [desync] [ad?]
  const tail = tokens.slice(distIdx + 3);
  let desync = null;
  let mismatch = null;
  let travel = null;
  let integrity = null;
  let hits = null;

  const hasAd = Boolean(header && header.columnNames.includes('ad'));

  const isHits = (t) => /^\d+$/.test(t);
  const isIntegrity = (t) => /^\d+\.\d+$/.test(t);
  const isTravel = (t) => /^-?\d+(?:\.\d+)?s$/i.test(t);
  const isMismatch = (t) => /^-?\d+(?:\.\d+)?m$/i.test(t);
  const isDesync = (t) => /^-?\d+(?:\.\d+)?(?:ms)?$/i.test(t);

  // Strip optional trailing `ad` column so it never pollutes `info`
  if (hasAd && tail.length > 0 && /^-?\d+(?:\.\d+)?(?:ms|s)?$/i.test(tail[tail.length - 1])) {
    tail.pop();
  }

  if (
    tail.length >= 5 &&
    isDesync(tail[tail.length - 1]) &&
    isMismatch(tail[tail.length - 2]) &&
    isTravel(tail[tail.length - 3]) &&
    isIntegrity(tail[tail.length - 4]) &&
    isHits(tail[tail.length - 5])
  ) {
    const rawDesync = tail.pop();
    desync = /ms$/i.test(rawDesync) ? rawDesync : `${rawDesync}ms`;
    mismatch = tail.pop();
    travel = tail.pop();
    integrity = parseFloat(tail.pop());
    hits = parseInt(tail.pop(), 10);
  } else if (
    tail.length >= 4 &&
    isMismatch(tail[tail.length - 1]) &&
    isTravel(tail[tail.length - 2]) &&
    isIntegrity(tail[tail.length - 3]) &&
    isHits(tail[tail.length - 4])
  ) {
    mismatch = tail.pop();
    travel = tail.pop();
    integrity = parseFloat(tail.pop());
    hits = parseInt(tail.pop(), 10);
  } else {
    if (tail.length > 0 && /^-?\d+(?:\.\d+)?ms$/i.test(tail[tail.length - 1])) desync = tail.pop();
    if (tail.length > 0 && isMismatch(tail[tail.length - 1])) mismatch = tail.pop();
    if (tail.length > 0 && isTravel(tail[tail.length - 1])) travel = tail.pop();
    if (tail.length > 0 && isIntegrity(tail[tail.length - 1])) integrity = parseFloat(tail.pop());
    if (tail.length > 0 && isHits(tail[tail.length - 1])) hits = parseInt(tail.pop(), 10);
  }

  const info = tail.join(' ').trim();
  const damage = Math.max(0, Number((oldHp - newHp).toFixed(1)));

  const attackerLower = attacker.toLowerCase();
  const targetLower = target.toLowerCase();
  let direction = 'other';
  if (attackerLower === 'you' && targetLower === 'you') {
    direction = 'self';
  } else if (attackerLower === 'you') {
    direction = 'outgoing';
  } else if (targetLower === 'you') {
    direction = 'incoming';
  }

  const infoLower = info.toLowerCase();
  const isInvalid =
    infoLower.includes('invalid') ||
    infoLower.includes('los') ||
    infoLower.includes('projectile_') ||
    infoLower.includes('distance') ||
    infoLower.includes('cooldown') ||
    infoLower.includes('desync') ||
    infoLower.includes('eye_') ||
    infoLower.includes('ricochet') ||
    (damage === 0 && infoLower.length > 0 && !infoLower.includes('wounded') && !infoLower.includes('killed'));

  const isKill = infoLower.includes('killed') || (newHp <= 0 && oldHp > 0 && !isInvalid);
  const isWounded = infoLower.includes('wounded');
  const isHeadshot = area.toLowerCase() === 'head';

  return {
    ageRaw: tokens[0],
    ageSeconds,
    attacker,
    attackerId,
    target,
    targetId,
    weapon,
    weaponDisplay: formatWeaponName(weapon),
    ammo,
    ammoDisplay: formatAmmoName(ammo),
    area: area.toLowerCase(),
    distance,
    oldHp,
    newHp,
    damage,
    info,
    hits,
    integrity,
    travel,
    mismatch,
    desync,
    direction,
    isInvalid,
    isKill,
    isWounded,
    isHeadshot,
    raw: trimmed,
  };
}

/**
 * Shared extractor for `<Name> (<SteamID>) [with <Weapon>] [from <Dist>m]` fragments
 * used by both death and outgoing kill log lines.
 */
function parseActorDetails(rawRest) {
  let rest = rawRest.trim().replace(/[.!]+$/, '').trim();
  let steamId = null;
  let weapon = null;
  let distance = null;

  const steamMatch = /[\(\[]\s*(7656119\d{10})\s*[\)\]]?/.exec(rest);
  if (steamMatch) {
    steamId = steamMatch[1];
    rest = rest.replace(steamMatch[0], ' ').replace(/\s+/g, ' ').trim();
  }

  const distMatch = /(?:from|at|\()\s*(\d+(?:\.\d+)?)\s*m\)?/i.exec(rest);
  if (distMatch) {
    distance = parseFloat(distMatch[1]);
    rest = rest.replace(distMatch[0], ' ').replace(/\s+/g, ' ').trim();
  }

  const weaponMatch = /\s+(?:with|using)\s+(?:a\s+|an\s+)?(.+)$/i.exec(rest);
  if (weaponMatch) {
    weapon = weaponMatch[1].trim().replace(/[)\]]+$/, '').trim();
    rest = rest.slice(0, weaponMatch.index).trim();
  }

  rest = rest.replace(/^[(\[]+/, '').replace(/[)\]]+$/, '').trim();
  const name = rest || (steamId ? `Player (${steamId})` : 'Unknown');

  return {
    name,
    steamId,
    weapon: weapon ? formatWeaponName(weapon) : null,
    distance,
  };
}

function isIgnoredNonCombatLine(trimmed) {
  return (
    trimmed.startsWith('[CrashSessionMarker]') ||
    trimmed.startsWith('UnityEngine.') ||
    trimmed.startsWith('Command Line:') ||
    trimmed.startsWith('Shader ') ||
    CHAT_LINE_RE.test(trimmed)
  );
}

/**
 * Parse a death line from Rust's output_log.txt.
 * Accepts either a pre-compiled RegExp or a regex string for `customRegex`.
 */
function parseDeathLine(text, customRegex = null) {
  const trimmed = text.trim();
  if (!trimmed || isIgnoredNonCombatLine(trimmed)) return null;

  // 1. Custom user regex if configured
  if (customRegex) {
    const compiled = customRegex instanceof RegExp ? customRegex : compileCustomDeathRegex(customRegex).regex;
    if (compiled) {
      const cm = compiled.exec(trimmed);
      if (cm) {
        const killerName = (cm.groups && cm.groups.killer) || cm[1] || trimmed;
        const killerSteamId = (cm.groups && cm.groups.steamid) || cm[2] || null;
        const weapon = (cm.groups && cm.groups.weapon) || null;
        return {
          killerName: killerName.trim(),
          killerSteamId: killerSteamId ? killerSteamId.trim() : null,
          weapon: weapon ? formatWeaponName(weapon.trim()) : null,
          distance: null,
          cause: 'custom',
          raw: trimmed,
        };
      }
    }
  }

  // 2. Standard Rust client death lines (guarded against other-player killfeeds & chat):
  //    "You were killed by <Name> (<SteamID>)"
  //    "You died: killed by <Name> (<SteamID>)" / "You died (killed by ...)"
  //    "Killed by <Name> (<SteamID>)" (at start of line or after a log tag)
  let m =
    /\bYou were killed by\s+(.+)$/i.exec(trimmed) ||
    /\bYou died\b.*?\bkilled by\s+(.+)$/i.exec(trimmed) ||
    /^(?:\[[^\]]+\]\s*)?killed by\s+(.+)$/i.exec(trimmed);

  if (m) {
    const details = parseActorDetails(m[1]);
    return {
      killerName: details.name,
      killerSteamId: details.steamId,
      weapon: details.weapon,
      distance: details.distance,
      cause: 'killed_by',
      raw: trimmed,
    };
  }

  // 3. Self / environmental deaths
  m = /^(?:\[[^\]]+\]\s*)?You (?:died(?:\s+(?:from|to|of)\s+|\s*\(([^)]+)\)|\s*:\s*)?(.*)|committed suicide)$/i.exec(trimmed);
  if (m) {
    const causeText = (m[1] || m[2] || '').trim().replace(/[.!)]+$/, '');
    const isSuicide = /suicide/i.test(trimmed);
    return {
      killerName: isSuicide ? 'Suicide' : causeText || 'Environment',
      killerSteamId: null,
      weapon: null,
      distance: null,
      cause: isSuicide ? 'suicide' : 'environment',
      raw: trimmed,
    };
  }

  return null;
}

/**
 * Parse an outgoing kill line if logged (e.g. modded/battlefield servers that print
 * "You killed <Victim> (<SteamID>)" to client console/log).
 */
function parseKillLine(text) {
  const trimmed = text.trim();
  if (!trimmed || isIgnoredNonCombatLine(trimmed)) return null;

  const m = /^(?:\[[^\]]+\]\s*)?You killed\s+(.+)$/i.exec(trimmed);
  if (!m) return null;

  const details = parseActorDetails(m[1]);
  return {
    victimName: details.name,
    victimSteamId: details.steamId,
    weapon: details.weapon,
    distance: details.distance,
    raw: trimmed,
  };
}

/**
 * Parse session metadata lines (player SteamID/name, engine restart, server connect/disconnect).
 */
function parseMetadataLine(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('Initialize engine version:') || trimmed === 'Bootstrap Startup') {
    return { type: 'session_start', raw: trimmed };
  }

  let m = /^SteamID:\s*(7656119\d{10})\s*\((.+)\)$/.exec(trimmed);
  if (m) {
    return { type: 'player_identity', steamId: m[1], userName: m[2].trim() };
  }

  if (trimmed.startsWith('[CrashSessionMarker]')) {
    try {
      const json = JSON.parse(trimmed.slice('[CrashSessionMarker]'.length));
      if (json.UserName || json.UserId) {
        return {
          type: 'player_identity',
          steamId: json.UserId || null,
          userName: json.UserName || null,
        };
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  m = /^Connecting\s+(.+)$/i.exec(trimmed);
  if (m) {
    return { type: 'server_connecting', server: m[1].trim() };
  }
  m = /^Connected to\s+(.+)$/i.exec(trimmed);
  if (m) {
    return { type: 'server_connected', server: m[1].trim() };
  }
  if (/^Disconnected\b/i.test(trimmed)) {
    return { type: 'server_disconnected', raw: trimmed };
  }

  return null;
}

/**
 * Stateful streaming line parser that groups multi-line combatlog dumps
 * and emits structured events.
 */
class RustLogStreamParser {
  constructor(options = {}) {
    this.customDeathRegex = null;
    this.customDeathRe = null;
    this.activeTable = null;
    this.setCustomDeathRegex(options.customDeathRegex || null);
  }

  setCustomDeathRegex(regexStr) {
    this.customDeathRegex = (regexStr || '').trim() || null;
    const { regex } = compileCustomDeathRegex(this.customDeathRegex);
    this.customDeathRe = regex;
  }

  hasActiveTable() {
    return Boolean(this.activeTable && this.activeTable.rows.length > 0);
  }

  flush() {
    if (this.activeTable && this.activeTable.rows.length > 0) {
      const dump = {
        type: 'combat_dump',
        timestampMs: this.activeTable.timestampMs,
        hasExplicitTimestamp: this.activeTable.hasExplicitTimestamp,
        header: this.activeTable.header,
        rows: this.activeTable.rows,
      };
      this.activeTable = null;
      return [dump];
    }
    this.activeTable = null;
    return [];
  }

  feedLine(rawLine, fallbackTimestampMs = Date.now()) {
    const events = [];
    const parsed = stripUnityPrefix(rawLine, fallbackTimestampMs);
    const { text, timestampMs, hasExplicitTimestamp } = parsed;

    const header = parseCombatLogHeader(text);
    if (header) {
      events.push(...this.flush());
      this.activeTable = {
        timestampMs,
        hasExplicitTimestamp,
        header,
        rows: [],
      };
      return events;
    }

    if (this.activeTable) {
      const row = parseCombatLogRow(text, this.activeTable.header);
      if (row) {
        this.activeTable.rows.push(row);
        return events;
      }
      events.push(...this.flush());
    }

    const death = parseDeathLine(text, this.customDeathRe);
    if (death) {
      events.push({
        type: 'death',
        timestampMs,
        hasExplicitTimestamp,
        death,
      });
      return events;
    }

    const kill = parseKillLine(text);
    if (kill) {
      events.push({
        type: 'kill',
        timestampMs,
        hasExplicitTimestamp,
        kill,
      });
      return events;
    }

    const meta = parseMetadataLine(text);
    if (meta) {
      events.push({
        type: 'metadata',
        timestampMs,
        hasExplicitTimestamp,
        meta,
      });
    }

    return events;
  }
}

module.exports = {
  RustLogStreamParser,
  compileCustomDeathRegex,
  stripUnityPrefix,
  parseAgeSeconds,
  parseCombatLogHeader,
  parseCombatLogRow,
  parseDeathLine,
  parseKillLine,
  parseMetadataLine,
  formatWeaponName,
  formatAmmoName,
  splitActorToken,
};
