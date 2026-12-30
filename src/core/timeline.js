'use strict';

/**
 * Canonical Combat Timeline & Death Alignment Engine
 *
 * Solves the two core problems of Rust combatlog apps:
 *  1. Repeated F2 presses shift every row's relative `time` (e.g. 14.2s -> 34.2s).
 *     -> We convert each row to an anchored UTC timestamp (`dumpTs - ageSeconds*1000`)
 *        and perform monotonic signature+delta sequence alignment against the persistent
 *        timeline so old rows keep permanent IDs & locked positions and never duplicate.
 *  2. "You were killed by ..." arrives immediately in output_log.txt at wall-clock time,
 *     while combatlog rows arrive 10+ seconds later on a subsequent F2 press (or never
 *     include incoming fatal hits at all when using `combatlog_outgoing`).
 *     -> Every death gets a permanent ID and exact UTC timestamp from `-timestamps`.
 *     -> If a matching fatal incoming hit appears in a later `combatlog` dump, the death
 *        permanently binds to that exact hit ID (`anchorCombatEventId`) AND resolves the
 *        killer's entity ID -> player name/SteamID across that fight!
 *     -> If using `combatlog_outgoing` (no incoming rows) or environmental death, the
 *        death stays permanently locked at its exact UTC timestamp — pre-death outgoing
 *        hits arriving in later F2 dumps automatically slot ABOVE the death, and next-life
 *        hits slot BELOW it, consistently across unlimited F2 presses!
 */

const TIME_MATCH_TOLERANCE_MS = 4500; // handles 0.1s/1s rounding + server/flush jitter
const DEATH_BIND_BEFORE_MS = 12000;   // fatal/wounded hit can happen up to 12s before death screen (bleedout/downed)
const DEATH_BIND_AFTER_MS = 4000;     // slight clock/flush jitter tolerance
const ENTITY_NAME_WINDOW_MS = 10 * 60 * 1000; // entity ID name resolution stays scoped to 10m fight window
const DEFAULT_MAX_EVENTS = 1000;

// Subtle distinct accent colors for enemy entity IDs so multi-target fights are easy to read
const ENTITY_COLORS = [
  '#38bdf8', // sky
  '#f472b6', // pink
  '#a78bfa', // violet
  '#fb923c', // orange
  '#2dd4bf', // teal
  '#facc15', // yellow
  '#818cf8', // indigo
  '#4ade80', // green
];

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function getEntityColor(entityId) {
  if (!entityId || entityId === '-' || entityId === '0') return '#94a3b8';
  return ENTITY_COLORS[hashString(String(entityId)) % ENTITY_COLORS.length];
}

/**
 * Build an immutable content signature for a combatlog row (excludes relative `time`).
 */
function buildRowSignature(row) {
  return [
    row.attacker.toLowerCase(),
    String(row.attackerId),
    row.target.toLowerCase(),
    String(row.targetId),
    row.weapon.toLowerCase(),
    row.ammo.toLowerCase(),
    row.area.toLowerCase(),
    row.distance.toFixed(1),
    row.oldHp.toFixed(1),
    row.newHp.toFixed(1),
    row.info.toLowerCase(),
    row.hits ?? '',
    row.integrity !== null && row.integrity !== undefined ? row.integrity.toFixed(2) : '',
    row.travel ?? '',
    row.mismatch ?? '',
    row.desync ?? '',
  ].join('|');
}

class CombatTimeline {
  constructor(options = {}) {
    this.maxEvents = options.maxEvents || DEFAULT_MAX_EVENTS;
    this.autoClearOnServerSwitch = Boolean(options.autoClearOnServerSwitch);
    this.reset();
  }

  setAutoClearOnServerSwitch(enabled) {
    this.autoClearOnServerSwitch = Boolean(enabled);
  }

  reset(preserveIdentity = false) {
    const savedIdentity = preserveIdentity ? { ...this.playerIdentity } : { userName: null, steamId: null };
    this.nextCombatSeq = 1;
    this.nextDeathSeq = 1;
    this.nextKillSeq = 1;
    this.combatEvents = []; // sorted chronologically by (timestampMs, seq)
    this.deathEvents = [];  // sorted chronologically by (timestampMs, seq)
    this.killEvents = [];   // explicit "You killed ..." log lines (modded/battlefield)
    this.entityNames = new Map(); // entityId -> Array<{ name, steamId, timestampMs }>
    this.dumpCount = 0;
    this.lastDumpTimestampMs = null;
    this.lastDumpMode = null; // 'outgoing' | 'full'
    this.playerIdentity = savedIdentity;
    this.serverName = null;
  }

  /**
   * Handle parsed stream events from RustLogStreamParser.
   */
  ingestEvent(event) {
    if (!event) return false;
    switch (event.type) {
      case 'combat_dump':
        return this.ingestCombatDump(event.rows, event.timestampMs, event.hasExplicitTimestamp);
      case 'death':
        return this.ingestDeath(event.death, event.timestampMs, event.hasExplicitTimestamp);
      case 'kill':
        return this.ingestKill(event.kill, event.timestampMs, event.hasExplicitTimestamp);
      case 'metadata':
        return this.ingestMetadata(event.meta);
      default:
        return false;
    }
  }

  ingestMetadata(meta) {
    if (!meta) return false;
    if (meta.type === 'player_identity') {
      let changed = false;
      if (meta.userName && this.playerIdentity.userName !== meta.userName) {
        this.playerIdentity.userName = meta.userName;
        changed = true;
      }
      if (meta.steamId && this.playerIdentity.steamId !== meta.steamId) {
        this.playerIdentity.steamId = meta.steamId;
        changed = true;
      }
      return changed;
    }
    if (meta.type === 'server_connected' || meta.type === 'server_connecting') {
      const nextServer = meta.server || null;
      const switched = Boolean(this.serverName && nextServer && this.serverName !== nextServer);
      if (switched && this.autoClearOnServerSwitch && (this.combatEvents.length > 0 || this.deathEvents.length > 0)) {
        this.reset(true);
      }
      if (this.serverName !== nextServer) {
        this.serverName = nextServer;
        return true;
      }
      return switched && this.autoClearOnServerSwitch;
    }
    if (meta.type === 'server_disconnected') {
      if (this.serverName !== null) {
        this.serverName = null;
        return true;
      }
      return false;
    }
    return false;
  }

  /**
   * Keep memory bounded during marathon wipes / aim-train sessions.
   */
  pruneOldEvents() {
    if (this.combatEvents.length <= this.maxEvents) return;

    const removeCount = this.combatEvents.length - this.maxEvents;
    const removed = this.combatEvents.splice(0, removeCount);
    const cutoffMs = this.combatEvents[0] ? this.combatEvents[0].timestampMs : 0;
    const removedIds = new Set(removed.map((e) => e.id));

    this.deathEvents = this.deathEvents.filter(
      (d) => d.timestampMs >= cutoffMs - DEATH_BIND_AFTER_MS && !removedIds.has(d.anchorCombatEventId)
    );
    this.killEvents = this.killEvents.filter(
      (k) => k.timestampMs >= cutoffMs - DEATH_BIND_AFTER_MS && !removedIds.has(k.anchorCombatEventId)
    );

    const nameCutoff = cutoffMs - ENTITY_NAME_WINDOW_MS;
    for (const [key, entries] of this.entityNames.entries()) {
      const kept = entries.filter((e) => e.timestampMs >= nameCutoff);
      if (kept.length > 0) this.entityNames.set(key, kept);
      else this.entityNames.delete(key);
    }
  }

  /**
   * Ingest a full F2 combatlog / combatlog_outgoing dump.
   * Deduplicates against existing events and inserts only genuinely new hits in exact chronological order.
   */
  ingestCombatDump(rows, dumpTimestampMs, hasExplicitTimestamp = true) {
    if (!rows || rows.length === 0) return false;

    this.dumpCount += 1;
    this.lastDumpTimestampMs = dumpTimestampMs;

    const hasIncoming = rows.some((r) => r.direction === 'incoming' || r.direction === 'self');
    this.lastDumpMode = hasIncoming ? 'full' : 'outgoing';

    const prepared = rows.map((row, idx) => ({
      row,
      idx,
      sig: buildRowSignature(row),
      computedTs: Math.round(dumpTimestampMs - row.ageSeconds * 1000),
    }));

    // Normalize ordering to chronological (oldest -> newest) if a modded server printed newest-first
    if (prepared.length >= 2 && prepared[0].row.ageSeconds < prepared[prepared.length - 1].row.ageSeconds) {
      prepared.reverse();
    }

    const matchedExistingByIncomingIdx = new Map();
    const usedExistingIds = new Set();

    // Estimate a single constant clock offset between this dump and existing events
    const candidateOffsets = [];
    for (const p of prepared) {
      const matches = this.combatEvents.filter(
        (e) => e.sig === p.sig && Math.abs(e.timestampMs - p.computedTs) <= TIME_MATCH_TOLERANCE_MS
      );
      if (matches.length === 1) {
        candidateOffsets.push(matches[0].timestampMs - p.computedTs);
      }
    }
    let dumpDriftCorrectionMs = 0;
    if (candidateOffsets.length > 0) {
      candidateOffsets.sort((a, b) => a - b);
      dumpDriftCorrectionMs = candidateOffsets[Math.floor(candidateOffsets.length / 2)];
    }

    if (Math.abs(dumpDriftCorrectionMs) > 2500) {
      dumpDriftCorrectionMs = 0;
    }

    let minExistingIdx = 0;
    for (let i = 0; i < prepared.length; i++) {
      const p = prepared[i];
      const adjustedTs = p.computedTs + dumpDriftCorrectionMs;

      let bestExistingIdx = -1;
      let bestDelta = Infinity;

      for (let j = minExistingIdx; j < this.combatEvents.length; j++) {
        const existing = this.combatEvents[j];
        if (usedExistingIds.has(existing.id)) continue;
        if (existing.sig !== p.sig) continue;

        const delta = Math.abs(existing.timestampMs - adjustedTs);
        if (delta <= TIME_MATCH_TOLERANCE_MS && delta < bestDelta) {
          bestDelta = delta;
          bestExistingIdx = j;
        }
      }

      if (bestExistingIdx !== -1) {
        const existing = this.combatEvents[bestExistingIdx];
        matchedExistingByIncomingIdx.set(i, existing);
        usedExistingIds.add(existing.id);
        minExistingIdx = bestExistingIdx + 1;
        existing.lastSeenDump = this.dumpCount;
      }
    }

    let addedCount = 0;
    for (let i = 0; i < prepared.length; i++) {
      if (matchedExistingByIncomingIdx.has(i)) continue;

      const p = prepared[i];
      let finalTs = p.computedTs + dumpDriftCorrectionMs;

      let prevAnchorIdx = -1;
      for (let k = i - 1; k >= 0; k--) {
        if (matchedExistingByIncomingIdx.has(k)) {
          prevAnchorIdx = k;
          break;
        }
      }
      let nextAnchorIdx = -1;
      for (let k = i + 1; k < prepared.length; k++) {
        if (matchedExistingByIncomingIdx.has(k)) {
          nextAnchorIdx = k;
          break;
        }
      }

      if (prevAnchorIdx !== -1 && nextAnchorIdx !== -1) {
        const prevAnchor = matchedExistingByIncomingIdx.get(prevAnchorIdx);
        const nextAnchor = matchedExistingByIncomingIdx.get(nextAnchorIdx);
        const ageDiffFromPrev = (prepared[prevAnchorIdx].row.ageSeconds - p.row.ageSeconds) * 1000;
        const estimated = Math.round(prevAnchor.timestampMs + ageDiffFromPrev);
        // Clamp inclusively so same-second anchors (lo === hi) never invert chronological order
        const lo = prevAnchor.timestampMs;
        const hi = nextAnchor.timestampMs;
        finalTs = lo <= hi ? Math.max(lo, Math.min(hi, estimated)) : estimated;
      } else if (prevAnchorIdx !== -1) {
        const prevAnchor = matchedExistingByIncomingIdx.get(prevAnchorIdx);
        const ageDiffFromPrev = (prepared[prevAnchorIdx].row.ageSeconds - p.row.ageSeconds) * 1000;
        if (ageDiffFromPrev >= 0) {
          finalTs = Math.round(prevAnchor.timestampMs + ageDiffFromPrev);
        }
      } else if (nextAnchorIdx !== -1) {
        const nextAnchor = matchedExistingByIncomingIdx.get(nextAnchorIdx);
        const ageDiffToNext = (p.row.ageSeconds - prepared[nextAnchorIdx].row.ageSeconds) * 1000;
        if (ageDiffToNext >= 0) {
          finalTs = Math.round(nextAnchor.timestampMs - ageDiffToNext);
        }
      }

      const seq = this.nextCombatSeq++;
      this.combatEvents.push({
        id: `hit_${seq}`,
        seq,
        type: 'combat',
        timestampMs: finalTs,
        hasExplicitTimestamp,
        firstSeenDump: this.dumpCount,
        lastSeenDump: this.dumpCount,
        sig: p.sig,
        ...p.row,
      });
      addedCount += 1;
    }

    if (addedCount > 0) {
      this.combatEvents.sort((a, b) => a.timestampMs - b.timestampMs || a.seq - b.seq);
      this.pruneOldEvents();
    }

    this.reconcileDeaths();
    this.reconcileKills();

    return true;
  }

  /**
   * Shared binder for matching death or explicit kill log lines to their fatal combatlog hit
   * and registering the entityId -> real player name mapping for that fight window.
   */
  reconcileBoundEvents(events, { matchDirection, entityIdField, nameField, steamIdField }) {
    const alreadyBoundCombatIds = new Set(
      events.filter((e) => e.anchorCombatEventId).map((e) => e.anchorCombatEventId)
    );

    for (const evt of events) {
      if (evt.anchorCombatEventId) continue;

      let bestCandidate = null;
      let bestScore = Infinity;

      for (const hit of this.combatEvents) {
        if (alreadyBoundCombatIds.has(hit.id)) continue;
        if (!matchDirection(hit.direction)) continue;
        if (hit.isInvalid) continue;
        if (!hit.isKill && hit.newHp > 0 && !hit.isWounded) continue;

        const deltaMs = evt.timestampMs - hit.timestampMs;
        if (deltaMs < -DEATH_BIND_AFTER_MS || deltaMs > DEATH_BIND_BEFORE_MS) continue;

        const killPenalty = hit.isKill || hit.newHp <= 0 ? 0 : 6000;
        const score = Math.abs(deltaMs) + killPenalty;
        if (score < bestScore) {
          bestScore = score;
          bestCandidate = hit;
        }
      }

      if (bestCandidate) {
        const entityId = bestCandidate[entityIdField];
        evt.anchorCombatEventId = bestCandidate.id;
        evt.matchedEntityId = entityId;
        evt.matchMethod = 'fatal_hit';
        alreadyBoundCombatIds.add(bestCandidate.id);

        if (!evt.weapon && bestCandidate.weaponDisplay && bestCandidate.weaponDisplay !== '—') {
          evt.weapon = bestCandidate.weaponDisplay;
        }
        if (evt.distance === null && Number.isFinite(bestCandidate.distance)) {
          evt.distance = bestCandidate.distance;
        }

        if (entityId && entityId !== '-' && entityId !== '0') {
          this.registerEntityName(entityId, evt[nameField], evt[steamIdField], evt.timestampMs);
        }
      }
    }
  }

  /**
   * Ingest an explicit "You killed <Name> ..." line (if present on modded/battlefield servers).
   */
  ingestKill(kill, timestampMs, hasExplicitTimestamp = true) {
    if (!kill) return false;

    const duplicate = this.killEvents.find(
      (k) =>
        k.victimName.toLowerCase() === kill.victimName.toLowerCase() &&
        Math.abs(k.timestampMs - timestampMs) <= 2000
    );
    if (duplicate) {
      if (!duplicate.victimSteamId && kill.victimSteamId) duplicate.victimSteamId = kill.victimSteamId;
      if (!duplicate.weapon && kill.weapon) duplicate.weapon = kill.weapon;
      if (duplicate.distance === null && kill.distance !== null) duplicate.distance = kill.distance;
      this.reconcileKills();
      return true;
    }

    const seq = this.nextKillSeq++;
    this.killEvents.push({
      id: `kill_${seq}`,
      seq,
      type: 'kill',
      timestampMs,
      hasExplicitTimestamp,
      victimName: kill.victimName,
      victimSteamId: kill.victimSteamId || null,
      weapon: kill.weapon || null,
      distance: kill.distance ?? null,
      raw: kill.raw,
      anchorCombatEventId: null,
      matchedEntityId: null,
      matchMethod: 'timestamp',
    });
    this.killEvents.sort((a, b) => a.timestampMs - b.timestampMs || a.seq - b.seq);

    this.reconcileKills();
    return true;
  }

  reconcileKills() {
    this.reconcileBoundEvents(this.killEvents, {
      matchDirection: (dir) => dir === 'outgoing',
      entityIdField: 'targetId',
      nameField: 'victimName',
      steamIdField: 'victimSteamId',
    });
  }

  /**
   * Ingest a "You were killed by ..." death line.
   */
  ingestDeath(death, timestampMs, hasExplicitTimestamp = true) {
    if (!death) return false;

    const duplicate = this.deathEvents.find(
      (d) =>
        d.killerName.toLowerCase() === death.killerName.toLowerCase() &&
        Math.abs(d.timestampMs - timestampMs) <= 2000
    );
    if (duplicate) {
      if (!duplicate.killerSteamId && death.killerSteamId) duplicate.killerSteamId = death.killerSteamId;
      if (!duplicate.weapon && death.weapon) duplicate.weapon = death.weapon;
      if (duplicate.distance === null && death.distance !== null) duplicate.distance = death.distance;
      this.reconcileDeaths();
      return true;
    }

    const seq = this.nextDeathSeq++;
    this.deathEvents.push({
      id: `death_${seq}`,
      seq,
      type: 'death',
      timestampMs,
      hasExplicitTimestamp,
      killerName: death.killerName,
      killerSteamId: death.killerSteamId || null,
      weapon: death.weapon || null,
      distance: death.distance ?? null,
      cause: death.cause || 'killed_by',
      raw: death.raw,
      anchorCombatEventId: null,
      matchedEntityId: null,
      matchMethod: 'timestamp',
    });
    this.deathEvents.sort((a, b) => a.timestampMs - b.timestampMs || a.seq - b.seq);

    this.reconcileDeaths();
    return true;
  }

  reconcileDeaths() {
    this.reconcileBoundEvents(this.deathEvents, {
      matchDirection: (dir) => dir === 'incoming' || dir === 'self',
      entityIdField: 'attackerId',
      nameField: 'killerName',
      steamIdField: 'killerSteamId',
    });
  }

  registerEntityName(entityId, name, steamId, timestampMs) {
    const key = String(entityId);
    if (!this.entityNames.has(key)) {
      this.entityNames.set(key, []);
    }
    const entries = this.entityNames.get(key);
    const exists = entries.find(
      (e) => e.name === name && Math.abs(e.timestampMs - timestampMs) <= ENTITY_NAME_WINDOW_MS
    );
    if (!exists) {
      entries.push({ name, steamId, timestampMs });
    }
  }

  resolveEntityName(entityId, atTimestampMs) {
    const key = String(entityId);
    const entries = this.entityNames.get(key);
    if (!entries || entries.length === 0) return null;

    let best = null;
    let bestDiff = Infinity;
    for (const entry of entries) {
      const diff = Math.abs(entry.timestampMs - atTimestampMs);
      if (diff <= ENTITY_NAME_WINDOW_MS && diff < bestDiff) {
        bestDiff = diff;
        best = entry;
      }
    }
    return best;
  }

  /**
   * Compute hits & total outgoing damage dealt to a specific target during the fight leading up to a kill hit.
   * Walks backwards from `killIdx`, stopping at 60s, a prior kill on that target, or a player death.
   */
  summarizeOutgoingFight(killHit, killIdx) {
    const startIdx = typeof killIdx === 'number' ? killIdx : this.combatEvents.indexOf(killHit);
    if (startIdx < 0) return { fightHits: 0, fightDamage: 0 };

    const windowMs = 60 * 1000;
    let lastDeathBeforeMs = -Infinity;
    for (let i = this.deathEvents.length - 1; i >= 0; i--) {
      if (this.deathEvents[i].timestampMs < killHit.timestampMs) {
        lastDeathBeforeMs = this.deathEvents[i].timestampMs;
        break;
      }
    }

    let hits = 0;
    let totalDamage = 0;

    for (let i = startIdx; i >= 0; i--) {
      const e = this.combatEvents[i];
      if (killHit.timestampMs - e.timestampMs > windowMs) break;
      if (e.timestampMs < lastDeathBeforeMs) break;
      if (e.direction !== 'outgoing' || e.isInvalid) continue;
      if (e.targetId !== killHit.targetId) continue;
      if (i < startIdx && e.isKill) break;

      hits += 1;
      totalDamage += e.damage;
    }

    return {
      fightHits: hits,
      fightDamage: Math.round(totalDamage),
    };
  }

  /**
   * Build the unified, deterministically ordered timeline (oldest -> newest).
   */
  getTimeline() {
    const boundDeathsByCombatId = new Map();
    const unboundEvents = [];

    for (const d of this.deathEvents) {
      if (d.anchorCombatEventId) {
        if (!boundDeathsByCombatId.has(d.anchorCombatEventId)) {
          boundDeathsByCombatId.set(d.anchorCombatEventId, []);
        }
        boundDeathsByCombatId.get(d.anchorCombatEventId).push(d);
      } else {
        unboundEvents.push(d);
      }
    }

    const boundKillsByCombatId = new Map();
    for (const k of this.killEvents) {
      if (k.anchorCombatEventId) {
        boundKillsByCombatId.set(k.anchorCombatEventId, k);
      } else {
        unboundEvents.push(k);
      }
    }

    unboundEvents.sort((a, b) => a.timestampMs - b.timestampMs || a.seq - b.seq);

    const items = [];
    let ci = 0;
    let ui = 0;

    while (ci < this.combatEvents.length || ui < unboundEvents.length) {
      const nextCombat = ci < this.combatEvents.length ? this.combatEvents[ci] : null;
      const nextUnbound = ui < unboundEvents.length ? unboundEvents[ui] : null;

      if (nextCombat && (!nextUnbound || nextCombat.timestampMs <= nextUnbound.timestampMs)) {
        const attackerResolved =
          nextCombat.direction === 'incoming'
            ? this.resolveEntityName(nextCombat.attackerId, nextCombat.timestampMs)
            : null;
        const targetResolved =
          nextCombat.direction === 'outgoing'
            ? this.resolveEntityName(nextCombat.targetId, nextCombat.timestampMs)
            : null;

        const enemyId =
          nextCombat.direction === 'outgoing'
            ? nextCombat.targetId
            : nextCombat.direction === 'incoming'
              ? nextCombat.attackerId
              : null;

        items.push({
          ...nextCombat,
          attackerResolvedName: attackerResolved ? attackerResolved.name : null,
          attackerResolvedSteamId: attackerResolved ? attackerResolved.steamId : null,
          targetResolvedName: targetResolved ? targetResolved.name : null,
          targetResolvedSteamId: targetResolved ? targetResolved.steamId : null,
          enemyColor: getEntityColor(enemyId),
        });

        const boundKill = boundKillsByCombatId.get(nextCombat.id);
        if (boundKill || (nextCombat.direction === 'outgoing' && nextCombat.isKill && !nextCombat.isInvalid)) {
          const fightSummary = this.summarizeOutgoingFight(nextCombat, ci);
          const victimName = boundKill
            ? boundKill.victimName
            : targetResolved
              ? targetResolved.name
              : nextCombat.target.toLowerCase() === 'player'
                ? `#${nextCombat.targetId}`
                : nextCombat.targetId && nextCombat.targetId !== '-'
                  ? `${nextCombat.target} #${nextCombat.targetId}`
                  : nextCombat.target;
          const victimSteamId = boundKill
            ? boundKill.victimSteamId
            : targetResolved
              ? targetResolved.steamId
              : null;

          items.push({
            id: boundKill ? boundKill.id : `autokill_${nextCombat.id}`,
            type: 'kill',
            timestampMs: nextCombat.timestampMs,
            victimName,
            victimEntityId: nextCombat.targetId,
            victimSteamId,
            weapon: (boundKill && boundKill.weapon) || nextCombat.weaponDisplay,
            distance: boundKill && boundKill.distance !== null ? boundKill.distance : nextCombat.distance,
            isHeadshot: nextCombat.isHeadshot,
            fightHits: fightSummary.fightHits,
            fightDamage: fightSummary.fightDamage,
            enemyColor: getEntityColor(nextCombat.targetId),
            anchorCombatEventId: nextCombat.id,
            hasResolvedName: Boolean(boundKill || targetResolved),
          });
        }

        const attachedDeaths = boundDeathsByCombatId.get(nextCombat.id);
        if (attachedDeaths) {
          for (const d of attachedDeaths) {
            items.push({ ...d });
          }
        }
        ci += 1;
      } else if (nextUnbound) {
        items.push({ ...nextUnbound });
        ui += 1;
      }
    }

    let lifeIndex = 1;
    for (const item of items) {
      item.lifeIndex = lifeIndex;
      if (item.type === 'death') {
        lifeIndex += 1;
      }
    }

    return items;
  }

  getStats() {
    let outgoingHits = 0;
    let outgoingDamage = 0;
    let outgoingHeadshots = 0;
    let outgoingKills = 0;
    let outgoingInvalids = 0;
    let incomingHits = 0;
    let incomingDamage = 0;

    for (const e of this.combatEvents) {
      if (e.direction === 'outgoing') {
        if (e.isInvalid) {
          outgoingInvalids += 1;
        } else {
          outgoingHits += 1;
          outgoingDamage += e.damage;
          if (e.isHeadshot) outgoingHeadshots += 1;
          if (e.isKill) outgoingKills += 1;
        }
      } else if (e.direction === 'incoming') {
        if (!e.isInvalid) {
          incomingHits += 1;
          incomingDamage += e.damage;
        }
      }
    }

    // Include explicit modded "You killed ..." lines that haven't bound to an outgoing combatlog hit yet
    const unboundExplicitKills = this.killEvents.filter((k) => !k.anchorCombatEventId).length;
    outgoingKills += unboundExplicitKills;

    const headshotPct = outgoingHits > 0 ? Math.round((outgoingHeadshots / outgoingHits) * 100) : 0;

    return {
      combatCount: this.combatEvents.length,
      outgoingHits,
      outgoingDamage: Math.round(outgoingDamage),
      outgoingHeadshots,
      headshotPct,
      outgoingKills,
      outgoingInvalids,
      incomingHits,
      incomingDamage: Math.round(incomingDamage),
      deaths: this.deathEvents.length,
      currentLifeIndex: this.deathEvents.length + 1,
      dumpCount: this.dumpCount,
      lastDumpTimestampMs: this.lastDumpTimestampMs,
      lastDumpMode: this.lastDumpMode,
    };
  }

  getSnapshot() {
    const items = this.getTimeline();
    return {
      items,
      stats: {
        ...this.getStats(),
        totalEvents: items.length,
      },
      playerIdentity: { ...this.playerIdentity },
      serverName: this.serverName,
    };
  }
}

module.exports = {
  CombatTimeline,
  buildRowSignature,
  getEntityColor,
};
