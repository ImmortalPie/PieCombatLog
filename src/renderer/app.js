'use strict';

(() => {
  const state = {
    config: null,
    snapshot: {
      items: [],
      stats: {},
      playerIdentity: {},
      serverName: null,
      status: 'waiting',
      filePath: '',
      simActive: false,
    },
    filter: 'all',
    search: '',
    entityFilter: null, // { id, label, color }
    activeDrawerTab: 'settings',
  };

  // DOM references
  const els = {
    statusPill: document.getElementById('statusPill'),
    statusText: document.getElementById('statusText'),
    playerBadge: document.getElementById('playerBadge'),
    modeBadge: document.getElementById('modeBadge'),

    btnDemoMenu: document.getElementById('btnDemoMenu'),
    demoMenu: document.getElementById('demoMenu'),
    btnSimOutgoing: document.getElementById('btnSimOutgoing'),
    btnSimFull: document.getElementById('btnSimFull'),
    btnStopSim: document.getElementById('btnStopSim'),
    btnPin: document.getElementById('btnPin'),
    btnSettings: document.getElementById('btnSettings'),
    btnMin: document.getElementById('btnMin'),
    btnMax: document.getElementById('btnMax'),
    btnClose: document.getElementById('btnClose'),

    simBanner: document.getElementById('simBanner'),
    simStepText: document.getElementById('simStepText'),

    kpiDmgOut: document.getElementById('kpiDmgOut'),
    kpiHitsOut: document.getElementById('kpiHitsOut'),
    kpiHsPct: document.getElementById('kpiHsPct'),
    kpiKills: document.getElementById('kpiKills'),
    kpiDeaths: document.getElementById('kpiDeaths'),
    kpiDeathsCard: document.getElementById('kpiDeathsCard'),
    kpiDmgIn: document.getElementById('kpiDmgIn'),
    kpiInvalids: document.getElementById('kpiInvalids'),
    kpiSyncs: document.getElementById('kpiSyncs'),
    kpiLastSync: document.getElementById('kpiLastSync'),

    filterGroup: document.getElementById('filterGroup'),
    searchInput: document.getElementById('searchInput'),
    btnOrder: document.getElementById('btnOrder'),
    btnCompact: document.getElementById('btnCompact'),
    opacitySlider: document.getElementById('opacitySlider'),
    btnClear: document.getElementById('btnClear'),

    entityFilterBar: document.getElementById('entityFilterBar'),
    entityFilterPill: document.getElementById('entityFilterPill'),
    entityFilterStats: document.getElementById('entityFilterStats'),
    btnCopyEntitySummary: document.getElementById('btnCopyEntitySummary'),
    btnClearEntityFilter: document.getElementById('btnClearEntityFilter'),

    tableViewport: document.getElementById('tableViewport'),
    tableHeaderRow: document.getElementById('tableHeaderRow'),
    tableBody: document.getElementById('tableBody'),
    emptyState: document.getElementById('emptyState'),
    emptyPathHint: document.getElementById('emptyPathHint'),
    btnEmptySimOut: document.getElementById('btnEmptySimOut'),
    btnEmptySimFull: document.getElementById('btnEmptySimFull'),
    btnEmptyDetect: document.getElementById('btnEmptyDetect'),
    emptyDetectFeedback: document.getElementById('emptyDetectFeedback'),

    footerServer: document.getElementById('footerServer'),
    footerPath: document.getElementById('footerPath'),
    footerCount: document.getElementById('footerCount'),

    drawerBackdrop: document.getElementById('drawerBackdrop'),
    settingsDrawer: document.getElementById('settingsDrawer'),
    btnCloseDrawer: document.getElementById('btnCloseDrawer'),
    inputLogPath: document.getElementById('inputLogPath'),
    btnDetectLog: document.getElementById('btnDetectLog'),
    btnBrowseLog: document.getElementById('btnBrowseLog'),
    btnReloadLog: document.getElementById('btnReloadLog'),
    detectFeedback: document.getElementById('detectFeedback'),
    btnCopyLaunchOpts: document.getElementById('btnCopyLaunchOpts'),
    chkLifeDividers: document.getElementById('chkLifeDividers'),
    chkAutoClearServer: document.getElementById('chkAutoClearServer'),
    columnCheckboxes: document.getElementById('columnCheckboxes'),
    inputCustomRegex: document.getElementById('inputCustomRegex'),
    btnSaveRegex: document.getElementById('btnSaveRegex'),
    regexFeedback: document.getElementById('regexFeedback'),
    rawLogView: document.getElementById('rawLogView'),
    detectedBindsList: document.getElementById('detectedBindsList'),
    detectedBindsPath: document.getElementById('detectedBindsPath'),
    btnRefreshBinds: document.getElementById('btnRefreshBinds'),
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatClock(tsMs) {
    if (!tsMs) return '--:--:--';
    const d = new Date(tsMs);
    return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function formatRelAge(tsMs) {
    if (!tsMs) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
    if (diffSec < 60) return `${diffSec}s`;
    const mins = Math.floor(diffSec / 60);
    const rem = diffSec % 60;
    if (mins < 60) return `${mins}m${rem < 10 ? '0' : ''}${rem}s`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}h${mins % 60}m`;
  }

  async function copyTextWithFeedback(text, buttonEl) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if (buttonEl) {
        const orig = buttonEl.dataset.origLabel || buttonEl.textContent;
        buttonEl.dataset.origLabel = orig;
        buttonEl.textContent = 'Copied!';
        buttonEl.classList.add('copied');
        clearTimeout(buttonEl._copyTimer);
        buttonEl._copyTimer = setTimeout(() => {
          buttonEl.textContent = orig;
          buttonEl.classList.remove('copied');
        }, 1200);
      }
    } catch {
      // Ignore clipboard errors
    }
  }

  function isDrawerOpen() {
    return !els.settingsDrawer.classList.contains('hidden');
  }

  function isRawTabVisible() {
    return isDrawerOpen() && state.activeDrawerTab === 'raw';
  }

  async function refreshRawLogIfVisible() {
    if (!isRawTabVisible()) return;
    const lines = await window.rustHud.getRawLines();
    if (lines && lines.length > 0) {
      els.rawLogView.textContent = lines.join('\n');
      els.rawLogView.scrollTop = els.rawLogView.scrollHeight;
    } else {
      els.rawLogView.textContent = 'No lines received yet.';
    }
  }

  function applyConfigUI() {
    const cfg = state.config;
    if (!cfg) return;

    els.btnPin.classList.toggle('active', Boolean(cfg.alwaysOnTop));
    els.btnCompact.classList.toggle('active', Boolean(cfg.compactMode));
    document.body.classList.toggle('compact-mode', Boolean(cfg.compactMode));
    els.btnOrder.textContent = cfg.newestFirst ? 'Order: Newest Top' : 'Order: Chronological';
    els.opacitySlider.value = Math.round((cfg.opacity || 1) * 100);
    els.inputLogPath.value = cfg.logPath || '';
    els.inputCustomRegex.value = cfg.customDeathRegex || '';
    els.chkLifeDividers.checked = cfg.showLifeDividers !== false;
    els.chkAutoClearServer.checked = Boolean(cfg.autoClearOnServerSwitch);
    els.emptyPathHint.textContent = cfg.logPath || 'No log path configured';
    els.footerPath.textContent = cfg.logPath || '';

    const cols = cfg.visibleColumns || {};
    els.columnCheckboxes.querySelectorAll('input[data-col-toggle]').forEach((cb) => {
      const col = cb.dataset.colToggle;
      cb.checked = cols[col] !== false;
    });

    els.tableHeaderRow.querySelectorAll('th[data-col]').forEach((th) => {
      const col = th.dataset.col;
      th.classList.toggle('hide-col', cols[col] === false);
    });
  }

  function updateStatusUI(statusObj) {
    const status = statusObj.simActive ? 'simulator' : statusObj.status || 'waiting';
    els.statusPill.className = `status-pill status-${status}`;
    if (status === 'watching') {
      els.statusText.textContent = 'LIVE';
    } else if (status === 'simulator') {
      els.statusText.textContent = 'DEMO';
    } else if (status === 'error') {
      els.statusText.textContent = 'ERROR';
    } else {
      els.statusText.textContent = 'WAITING';
    }
    els.statusPill.title = statusObj.message || statusObj.filePath || '';

    const isSim = Boolean(statusObj.simActive);
    els.btnStopSim.classList.toggle('hidden', !isSim);
    els.simBanner.classList.toggle('hidden', !isSim);
  }

  function getVisibleColumnCount() {
    const cols = (state.config && state.config.visibleColumns) || {};
    let count = 0;
    els.tableHeaderRow.querySelectorAll('th[data-col]').forEach((th) => {
      if (cols[th.dataset.col] !== false) count += 1;
    });
    return Math.max(1, count);
  }

  function itemMatchesEntity(item, entityId) {
    if (!entityId) return true;
    if (item.type === 'combat') {
      return String(item.targetId) === entityId || String(item.attackerId) === entityId;
    }
    if (item.type === 'kill') {
      return String(item.victimEntityId) === entityId || String(item.matchedEntityId) === entityId;
    }
    if (item.type === 'death') {
      return String(item.matchedEntityId) === entityId;
    }
    return false;
  }

  function summarizeEntityEngagement(allItems, entityId) {
    let outHits = 0;
    let outHs = 0;
    let outDmg = 0;
    let outInvalids = 0;
    let inHits = 0;
    let inDmg = 0;
    let resolvedName = null;

    for (const item of allItems) {
      if (item.type !== 'combat') continue;
      if (item.direction === 'outgoing' && String(item.targetId) === entityId) {
        if (item.targetResolvedName) resolvedName = item.targetResolvedName;
        if (item.isInvalid) {
          outInvalids += 1;
        } else {
          outHits += 1;
          outDmg += item.damage;
          if (item.isHeadshot) outHs += 1;
        }
      } else if (item.direction === 'incoming' && String(item.attackerId) === entityId) {
        if (item.attackerResolvedName) resolvedName = item.attackerResolvedName;
        if (!item.isInvalid) {
          inHits += 1;
          inDmg += item.damage;
        }
      }
    }

    return {
      outHits,
      outHs,
      outDmg: Math.round(outDmg),
      outInvalids,
      inHits,
      inDmg: Math.round(inDmg),
      resolvedName,
    };
  }

  function formatEntitySummaryText(label, stats) {
    const parts = [];
    const hsText = stats.outHs > 0 ? ` (${stats.outHs} HS)` : '';
    parts.push(`${stats.outHits} ${stats.outHits === 1 ? 'hit' : 'hits'}${hsText} — ${stats.outDmg} dmg`);
    if (stats.outInvalids > 0) {
      parts.push(`${stats.outInvalids} ${stats.outInvalids === 1 ? 'invalid' : 'invalids'}`);
    }
    if (stats.inDmg > 0) {
      parts.push(`${stats.inDmg} dmg taken (${stats.inHits} ${stats.inHits === 1 ? 'hit' : 'hits'})`);
    }
    return `vs ${label}: ${parts.join(', ')}`;
  }

  function filterItems(items, currentLifeIndex) {
    const q = state.search.trim().toLowerCase();
    const entityId = state.entityFilter ? state.entityFilter.id : null;

    return items.filter((item) => {
      if (state.filter === 'life' && item.lifeIndex !== currentLifeIndex) return false;
      if (state.filter === 'outgoing' && item.type !== 'death' && item.type !== 'kill' && item.direction !== 'outgoing') return false;
      if (state.filter === 'incoming' && item.type !== 'death' && item.direction !== 'incoming') return false;
      if (state.filter === 'deaths' && item.type !== 'death') return false;
      if (state.filter === 'kills' && item.type !== 'kill' && (item.type !== 'combat' || !item.isKill || item.direction !== 'outgoing')) return false;
      if (state.filter === 'invalids' && (item.type !== 'combat' || !item.isInvalid)) return false;

      if (entityId && !itemMatchesEntity(item, entityId)) return false;

      if (q) {
        const hay =
          item.type === 'death'
            ? `${item.killerName} ${item.killerSteamId || ''} ${item.weapon || ''} death killed`
            : item.type === 'kill'
              ? `${item.victimName} ${item.victimEntityId || ''} ${item.victimSteamId || ''} ${item.weapon || ''} kill killed`
              : `${item.attacker} ${item.attackerId} ${item.attackerResolvedName || ''} ${item.target} ${item.targetId} ${item.targetResolvedName || ''} ${item.weapon} ${item.weaponDisplay} ${item.ammo} ${item.area} ${item.info}`;
        if (!hay.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }

  function renderActorPill(role, id, resolvedName, color) {
    if (role.toLowerCase() === 'you') {
      return '<span class="you-tag">YOU</span>';
    }
    const cleanRole = role.toLowerCase() === 'player' ? '' : `${escapeHtml(role)} `;
    const nameHtml = resolvedName ? `<span class="resolved-name">${escapeHtml(resolvedName)}</span>` : '';
    const hasId = id && id !== '-' && id !== '0';
    const idHtml = hasId ? `#${escapeHtml(id)}` : escapeHtml(role);

    if (!hasId) {
      return `<span class="entity-pill" style="border-color:${color}55;color:${color}">${nameHtml}${cleanRole}${idHtml}</span>`;
    }

    const label = resolvedName ? `${resolvedName} (#${id})` : `${role.toLowerCase() === 'player' ? '' : `${role} `}#${id}`;
    const selected = state.entityFilter && state.entityFilter.id === String(id) ? ' is-selected' : '';
    return `<span class="entity-pill is-clickable${selected}" data-entity-id="${escapeHtml(id)}" data-entity-label="${escapeHtml(label)}" data-entity-color="${escapeHtml(color)}" title="Click to filter by ${escapeHtml(label)}" style="border-color:${color}55;color:${color}">${nameHtml}${cleanRole}${idHtml}</span>`;
  }

  function renderCombatRow(item, cols, rowIdx, isFightBreak) {
    const colHide = (name) => (cols[name] === false ? ' hide-col' : '');
    const rowClasses = ['hit-row', `dir-${item.direction}`, rowIdx % 2 === 0 ? 'zebra-odd' : 'zebra-even'];
    if (isFightBreak) rowClasses.push('fight-break');
    if (item.isInvalid) rowClasses.push('row-invalid');
    else if (item.isKill && item.direction === 'outgoing') rowClasses.push('row-kill-out');
    else if (item.isKill && item.direction === 'incoming') rowClasses.push('row-kill-in');

    const dirBadge =
      item.direction === 'outgoing'
        ? '<span class="dir-badge dir-badge-out">OUT</span>'
        : item.direction === 'incoming'
          ? '<span class="dir-badge dir-badge-in">IN</span>'
          : item.direction === 'self'
            ? '<span class="dir-badge dir-badge-self">SELF</span>'
            : '<span class="dir-badge dir-badge-self">OTHER</span>';

    const attackerHtml = renderActorPill(item.attacker, item.attackerId, item.attackerResolvedName, item.enemyColor);
    const targetHtml = renderActorPill(item.target, item.targetId, item.targetResolvedName, item.enemyColor);

    const areaHtml = item.isHeadshot
      ? `<span class="area-badge area-head">HEAD</span>`
      : `<span class="area-badge">${escapeHtml(item.area)}</span>`;

    const dmgClass = item.damage <= 0 ? 'dmg-zero' : item.direction === 'incoming' ? 'dmg-in' : 'dmg-out';
    const dmgText = item.damage > 0 ? `-${item.damage.toFixed(1)}` : '0.0';

    const oldPct = Math.max(0, Math.min(100, item.oldHp));
    const newPct = Math.max(0, Math.min(100, item.newHp));
    const barClass = newPct <= 25 ? 'hp-low' : newPct <= 60 ? 'hp-mid' : '';
    const newHpClass = item.newHp <= 0 ? 'hp-text-zero' : 'hp-text-new';

    let infoHtml = '';
    if (item.isInvalid) {
      infoHtml = `<span class="info-badge info-invalid">${escapeHtml(item.info || 'invalid')}</span>`;
    } else if (item.isKill) {
      const cls = item.direction === 'outgoing' ? 'info-killed-out' : 'info-killed-in';
      infoHtml = `<span class="info-badge ${cls}">KILLED</span>`;
    } else if (item.isWounded) {
      infoHtml = `<span class="info-badge info-wounded">WOUNDED</span>`;
    } else if (item.info) {
      infoHtml = `<span class="info-badge info-other">${escapeHtml(item.info)}</span>`;
    }

    const ammoSub = item.ammoDisplay ? `<span class="ammo-sub">${escapeHtml(item.ammoDisplay)}</span>` : '';

    return `
      <tr class="${rowClasses.join(' ')}" data-id="${escapeHtml(item.id)}">
        <td class="time-cell${colHide('time')}">
          ${formatClock(item.timestampMs)}<span class="time-rel" data-ts="${item.timestampMs}">${formatRelAge(item.timestampMs)}</span>
        </td>
        <td class="${colHide('direction')}">${dirBadge}</td>
        <td class="${colHide('actors')}">
          <span class="actor-wrap">${attackerHtml}<span class="arrow-sep">&rarr;</span>${targetHtml}</span>
        </td>
        <td class="${colHide('weapon')}" title="${escapeHtml(item.weapon)} (${escapeHtml(item.ammo)})">
          <span class="weapon-name">${escapeHtml(item.weaponDisplay)}</span>${ammoSub}
        </td>
        <td class="${colHide('area')}">${areaHtml}</td>
        <td class="mono-num${colHide('distance')}">${item.distance.toFixed(1)}m</td>
        <td class="dmg-val ${dmgClass}${colHide('damage')}">${dmgText}</td>
        <td class="${colHide('hp')}">
          <span class="hp-cell">
            <span class="hp-bar-track">
              <span class="hp-bar-old" style="width:${oldPct}%"></span>
              <span class="hp-bar-new ${barClass}" style="width:${newPct}%"></span>
            </span>
            <span><span class="hp-text-old">${item.oldHp.toFixed(0)}</span> &rarr; <span class="${newHpClass}">${item.newHp.toFixed(1)}</span></span>
          </span>
        </td>
        <td class="${colHide('info')}">${infoHtml}</td>
        <td class="mono-num${colHide('desync')}">${escapeHtml(item.desync || '—')}</td>
      </tr>
    `;
  }

  function renderDeathRow(item, colSpan) {
    const steamBtn = item.killerSteamId
      ? `<button class="steam-link" data-steamid="${escapeHtml(item.killerSteamId)}" title="Open Steam profile">${escapeHtml(item.killerSteamId)}</button>`
      : '';

    const weaponChip = item.weapon ? `<span class="death-meta">${escapeHtml(item.weapon)}</span>` : '';
    const distChip =
      item.distance !== null && item.distance !== undefined
        ? `<span class="death-meta">${Number(item.distance).toFixed(1)}m</span>`
        : '';

    const lockChip =
      item.matchMethod === 'fatal_hit'
        ? `<span class="lock-chip lock-fatal" title="Permanently locked onto fatal combatlog row ${escapeHtml(item.anchorCombatEventId)}">LOCKED TO FATAL HIT</span>`
        : `<span class="lock-chip lock-utc" title="Locked by exact Rust UTC timestamp (immune to F2 updates)">UTC LOCKED</span>`;

    const summaryParts = [`Killed by ${item.killerName}`];
    if (item.killerSteamId) summaryParts[0] += ` (${item.killerSteamId})`;
    if (item.weapon) summaryParts.push(`with ${item.weapon}`);
    if (item.distance !== null && item.distance !== undefined) summaryParts.push(`from ${Number(item.distance).toFixed(1)}m`);
    const copySummary = summaryParts.join(' ');

    return `
      <tr class="death-row" data-id="${escapeHtml(item.id)}">
        <td colspan="${colSpan}">
          <div class="death-banner">
            <div class="death-left">
              <span class="death-skull" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/>
                  <path d="M8 20v2h8v-2"/>
                  <path d="M12.5 17l-.5-1-.5 1h1z"/>
                  <path d="M16 20a2 2 0 0 0 1.56-3.25 8 8 0 1 0-11.12 0A2 2 0 0 0 8 20"/>
                </svg>
              </span>
              <span class="death-label">You were killed by</span>
              <span class="death-killer">${escapeHtml(item.killerName)}</span>
              ${steamBtn}
              ${weaponChip}
              ${distChip}
            </div>
            <div class="death-right">
              <button class="copy-row-btn" data-copy-text="${escapeHtml(copySummary)}" title="Copy callout for Discord">Copy</button>
              ${lockChip}
              <span class="time-cell">${formatClock(item.timestampMs)}<span class="time-rel" data-ts="${item.timestampMs}">${formatRelAge(item.timestampMs)}</span></span>
            </div>
          </div>
        </td>
      </tr>
    `;
  }

  function renderKillRow(item, colSpan) {
    const steamBtn = item.victimSteamId
      ? `<button class="steam-link" data-steamid="${escapeHtml(item.victimSteamId)}" title="Open Steam profile">${escapeHtml(item.victimSteamId)}</button>`
      : '';

    const idSub =
      item.hasResolvedName && item.victimEntityId && item.victimEntityId !== '-'
        ? `<span class="kill-entity-sub">#${escapeHtml(item.victimEntityId)}</span>`
        : '';

    const weaponChip = item.weapon ? `<span class="death-meta">${escapeHtml(item.weapon)}</span>` : '';
    const distChip =
      item.distance !== null && item.distance !== undefined
        ? `<span class="death-meta">${Number(item.distance).toFixed(1)}m</span>`
        : '';
    const hsChip = item.isHeadshot ? `<span class="area-badge area-head">HEADSHOT</span>` : '';
    const fightChip =
      item.fightHits > 0
        ? `<span class="kill-fight-chip">${item.fightHits} ${item.fightHits === 1 ? 'hit' : 'hits'} &bull; ${item.fightDamage} dmg</span>`
        : '';

    const statusChip = item.hasResolvedName
      ? `<span class="lock-chip lock-fatal">NAME LINKED</span>`
      : `<span class="lock-chip lock-fatal">KILL CONFIRMED</span>`;

    const summaryParts = [`Killed ${item.victimName}`];
    if (item.weapon) summaryParts.push(`with ${item.weapon}`);
    if (item.distance !== null && item.distance !== undefined) summaryParts.push(`(${Number(item.distance).toFixed(1)}m)`);
    if (item.isHeadshot) summaryParts.push('[HS]');
    if (item.fightHits > 0) {
      summaryParts.push(`— ${item.fightHits} ${item.fightHits === 1 ? 'hit' : 'hits'}, ${item.fightDamage} dmg`);
    }
    const copySummary = summaryParts.join(' ');

    return `
      <tr class="kill-row" data-id="${escapeHtml(item.id)}">
        <td colspan="${colSpan}">
          <div class="kill-banner">
            <div class="death-left">
              <span class="kill-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2">
                  <circle cx="12" cy="12" r="8"/>
                  <line x1="12" y1="2" x2="12" y2="6"/>
                  <line x1="12" y1="18" x2="12" y2="22"/>
                  <line x1="2" y1="12" x2="6" y2="12"/>
                  <line x1="18" y1="12" x2="22" y2="12"/>
                </svg>
              </span>
              <span class="kill-label">You killed</span>
              <span class="kill-victim">${escapeHtml(item.victimName)}</span>
              ${idSub}
              ${steamBtn}
              ${weaponChip}
              ${distChip}
              ${hsChip}
              ${fightChip}
            </div>
            <div class="death-right">
              <button class="copy-row-btn" data-copy-text="${escapeHtml(copySummary)}" title="Copy callout for Discord">Copy</button>
              ${statusChip}
              <span class="time-cell">${formatClock(item.timestampMs)}<span class="time-rel" data-ts="${item.timestampMs}">${formatRelAge(item.timestampMs)}</span></span>
            </div>
          </div>
        </td>
      </tr>
    `;
  }

  function renderLifeDividerRow(lifeIndex, colSpan) {
    return `
      <tr class="life-divider-row">
        <td colspan="${colSpan}">
          <div class="life-divider">LIFE #${lifeIndex}</div>
        </td>
      </tr>
    `;
  }

  function updateEntityFilterBar(allItems) {
    if (!state.entityFilter) {
      els.entityFilterBar.classList.add('hidden');
      return;
    }

    const ef = state.entityFilter;
    const stats = summarizeEntityEngagement(allItems, ef.id);
    const displayLabel = stats.resolvedName ? `${stats.resolvedName} (#${ef.id})` : ef.label;
    ef.label = displayLabel;

    els.entityFilterPill.textContent = displayLabel;
    els.entityFilterPill.style.borderColor = `${ef.color}55`;
    els.entityFilterPill.style.color = ef.color;

    const summary = formatEntitySummaryText(displayLabel, stats);
    els.entityFilterStats.textContent = summary.replace(/^vs [^:]+:\s*/, '');
    els.btnCopyEntitySummary.dataset.copyText = summary;
    els.entityFilterBar.classList.remove('hidden');
  }

  function resetAllFilters() {
    state.filter = 'all';
    state.search = '';
    state.entityFilter = null;
    els.searchInput.value = '';
    els.filterGroup.querySelectorAll('.filter-pill').forEach((p) => {
      p.classList.toggle('active', p.dataset.filter === 'all');
    });
    render();
  }

  function render() {
    const snap = state.snapshot;
    const stats = snap.stats || {};
    const cfg = state.config || {};
    const cols = cfg.visibleColumns || {};

    // KPIs
    els.kpiDmgOut.textContent = stats.outgoingDamage ?? 0;
    els.kpiHitsOut.textContent = stats.outgoingHits ?? 0;
    els.kpiHsPct.textContent = `${stats.headshotPct ?? 0}%`;
    els.kpiKills.textContent = stats.outgoingKills ?? 0;
    els.kpiDeaths.textContent = stats.deaths ?? 0;
    els.kpiInvalids.textContent = stats.outgoingInvalids ?? 0;
    els.kpiSyncs.textContent = stats.dumpCount ?? 0;
    els.kpiLastSync.textContent = stats.lastDumpTimestampMs
      ? `Last F2: ${formatClock(stats.lastDumpTimestampMs)}`
      : 'Waiting for F2';

    if ((stats.incomingDamage || 0) > 0 || (stats.incomingHits || 0) > 0) {
      els.kpiDmgIn.textContent = `${stats.incomingDamage} dmg taken`;
      els.kpiDmgIn.classList.remove('hidden');
      els.kpiDeathsCard.title = `Incoming: ${stats.incomingHits} hits, ${stats.incomingDamage} dmg taken`;
    } else {
      els.kpiDmgIn.classList.add('hidden');
      els.kpiDeathsCard.title = '';
    }

    // Identity, mode, and server badges
    if (snap.playerIdentity && snap.playerIdentity.userName) {
      els.playerBadge.textContent = snap.playerIdentity.userName;
      els.playerBadge.classList.remove('hidden');
    } else {
      els.playerBadge.classList.add('hidden');
    }

    if (stats.lastDumpMode) {
      els.modeBadge.textContent = stats.lastDumpMode === 'full' ? 'FULL LOG' : 'OUTGOING ONLY';
      els.modeBadge.classList.remove('hidden');
    } else {
      els.modeBadge.classList.add('hidden');
    }

    if (snap.serverName) {
      els.footerServer.textContent = snap.serverName;
      els.footerServer.classList.remove('hidden');
    } else {
      els.footerServer.classList.add('hidden');
    }

    // Filter + order timeline
    const allItems = snap.items || [];
    const currentLifeIndex = stats.currentLifeIndex || (allItems.length > 0 ? allItems[allItems.length - 1].lifeIndex : 1);
    updateEntityFilterBar(allItems);

    const filtered = filterItems(allItems, currentLifeIndex);
    const ordered = cfg.newestFirst ? [...filtered].reverse() : filtered;

    const wasNearBottom =
      els.tableViewport.scrollHeight - els.tableViewport.scrollTop - els.tableViewport.clientHeight < 60;
    const wasNearTop = els.tableViewport.scrollTop < 60;

    if (allItems.length === 0) {
      els.tableBody.innerHTML = '';
      els.emptyState.classList.remove('hidden');
      els.footerCount.textContent = '0 entries';
      return;
    }

    els.emptyState.classList.add('hidden');
    const colSpan = getVisibleColumnCount();

    if (ordered.length === 0) {
      els.tableBody.innerHTML = `
        <tr class="empty-filter-row">
          <td colspan="${colSpan}">
            <div class="empty-filter-box">
              <span>No entries match the current filter.</span>
              <button class="secondary-btn btn-xs" id="btnResetFilters">Reset Filters</button>
            </div>
          </td>
        </tr>
      `;
      els.footerCount.textContent = `0 of ${allItems.length} entries`;
      return;
    }

    const showDividers = cfg.showLifeDividers !== false;
    let hitRowIndex = 0;
    const htmlParts = [];

    for (let idx = 0; idx < ordered.length; idx++) {
      const item = ordered[idx];
      const prev = idx > 0 ? ordered[idx - 1] : null;

      if (showDividers && prev && prev.lifeIndex && item.lifeIndex && prev.lifeIndex !== item.lifeIndex) {
        hitRowIndex = 0;
        htmlParts.push(renderLifeDividerRow(item.lifeIndex, colSpan));
      }

      if (item.type === 'death') {
        hitRowIndex = 0;
        htmlParts.push(renderDeathRow(item, colSpan));
        continue;
      }
      if (item.type === 'kill') {
        hitRowIndex = 0;
        htmlParts.push(renderKillRow(item, colSpan));
        continue;
      }

      const isFightBreak =
        prev &&
        prev.type === 'combat' &&
        prev.lifeIndex === item.lifeIndex &&
        Math.abs((item.timestampMs || 0) - (prev.timestampMs || 0)) >= 6000;

      htmlParts.push(renderCombatRow(item, cols, hitRowIndex, isFightBreak));
      hitRowIndex += 1;
    }

    els.tableBody.innerHTML = htmlParts.join('');
    els.footerCount.textContent =
      filtered.length === allItems.length
        ? `${allItems.length} entries`
        : `${filtered.length} of ${allItems.length} entries`;

    // Respect user scroll position in both chronological and newest-first order
    if (!cfg.newestFirst && wasNearBottom) {
      els.tableViewport.scrollTop = els.tableViewport.scrollHeight;
    } else if (cfg.newestFirst && wasNearTop) {
      els.tableViewport.scrollTop = 0;
    }
  }

  // Live relative-time ticker (1s) — pauses when window is hidden and skips unchanged nodes
  setInterval(() => {
    if (document.hidden) return;
    document.querySelectorAll('.time-rel[data-ts]').forEach((el) => {
      const ts = Number(el.dataset.ts);
      if (!ts) return;
      const next = formatRelAge(ts);
      if (el.textContent !== next) {
        el.textContent = next;
      }
    });
  }, 1000);

  function renderDetectedBinds(detected) {
    if (!els.detectedBindsList) return;
    const binds = (detected && detected.binds) || [];
    els.detectedBindsPath.textContent = detected && detected.keysCfgPath
      ? `Read from: ${detected.keysCfgPath}`
      : 'Could not find cfg\\keys.cfg next to your log file.';

    if (binds.length === 0) {
      els.detectedBindsList.innerHTML = '<div class="field-hint">No <code>combatlog</code> keybinds found in <code>cfg\\keys.cfg</code> yet. (Run <code>writecfg</code> in Rust F1 console after changing binds to save them to disk.)</div>';
      return;
    }

    els.detectedBindsList.innerHTML = binds
      .map((b) => {
        const badge =
          b.mode === 'full'
            ? '<span class="lock-chip lock-fatal">FULL COMBATLOG</span>'
            : b.mode === 'outgoing'
              ? '<span class="lock-chip lock-utc">OUTGOING ONLY</span>'
              : '<span class="info-badge info-other">CUSTOM</span>';
        return `
          <div class="detected-bind-item">
            <div class="detected-bind-top">
              <span class="bind-key-pill">${escapeHtml(b.key.toUpperCase())}</span>
              ${badge}
            </div>
            <code class="bind-code">${escapeHtml(b.raw)}</code>
          </div>
        `;
      })
      .join('');
  }

  async function refreshDetectedBinds() {
    const detected = await window.rustHud.getBinds();
    renderDetectedBinds(detected);
  }

  // Drawer & demo menu helpers
  function closeDemoMenu() {
    els.demoMenu.classList.add('hidden');
  }

  function openDrawer() {
    closeDemoMenu();
    els.drawerBackdrop.classList.remove('hidden');
    els.settingsDrawer.classList.remove('hidden');
    refreshDetectedBinds();
    refreshRawLogIfVisible();
  }

  function closeDrawer() {
    els.drawerBackdrop.classList.add('hidden');
    els.settingsDrawer.classList.add('hidden');
  }

  function showFeedback(el, message, isError = false) {
    if (!el) return;
    el.textContent = message;
    el.classList.remove('hidden', 'is-ok', 'is-err');
    el.classList.add(isError ? 'is-err' : 'is-ok');
  }

  async function runAutoDetect(feedbackEl) {
    const res = await window.rustHud.detectLog();
    if (!res) return;
    if (res.config) {
      state.config = res.config;
      applyConfigUI();
    }
    if (res.detectedBinds) {
      renderDetectedBinds(res.detectedBinds);
    }
    if (res.detected && res.detected.found) {
      const note = res.detected.logExists
        ? `Found Rust log: ${res.detected.logPath}`
        : `Found Rust in ${res.detected.rustDir} (waiting for output_log.txt — ensure Steam launch options are set).`;
      showFeedback(feedbackEl, note, false);
    } else {
      showFeedback(feedbackEl, 'Could not auto-detect Rust across Steam libraries — click Browse to select output_log.txt manually.', true);
    }
  }

  // Window controls
  els.btnMin.addEventListener('click', () => window.rustHud.minimize());
  els.btnMax.addEventListener('click', () => window.rustHud.maximize());
  els.btnClose.addEventListener('click', () => window.rustHud.close());

  els.btnDemoMenu.addEventListener('click', (e) => {
    e.stopPropagation();
    els.demoMenu.classList.toggle('hidden');
  });

  document.addEventListener('click', (e) => {
    if (!els.demoMenu.classList.contains('hidden') && !e.target.closest('.demo-menu-wrap')) {
      closeDemoMenu();
    }
  });

  els.btnPin.addEventListener('click', async () => {
    state.config = await window.rustHud.updateConfig({ alwaysOnTop: !state.config.alwaysOnTop });
    applyConfigUI();
  });

  els.btnCompact.addEventListener('click', async () => {
    state.config = await window.rustHud.updateConfig({ compactMode: !state.config.compactMode });
    applyConfigUI();
  });

  els.btnOrder.addEventListener('click', async () => {
    state.config = await window.rustHud.updateConfig({ newestFirst: !state.config.newestFirst });
    applyConfigUI();
    render();
  });

  els.opacitySlider.addEventListener('input', async (e) => {
    const val = Number(e.target.value) / 100;
    state.config = await window.rustHud.updateConfig({ opacity: val });
  });

  els.btnClear.addEventListener('click', () => {
    state.entityFilter = null;
    window.rustHud.clearTimeline();
  });

  els.filterGroup.addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-pill');
    if (!btn) return;
    state.filter = btn.dataset.filter;
    els.filterGroup.querySelectorAll('.filter-pill').forEach((p) => p.classList.toggle('active', p === btn));
    render();
  });

  els.searchInput.addEventListener('input', (e) => {
    state.search = e.target.value;
    render();
  });

  els.btnClearEntityFilter.addEventListener('click', () => {
    state.entityFilter = null;
    render();
  });

  els.btnCopyEntitySummary.addEventListener('click', () => {
    copyTextWithFeedback(els.btnCopyEntitySummary.dataset.copyText || '', els.btnCopyEntitySummary);
  });

  // Table click delegation (Steam profile, Copy banner summary, Click-to-filter enemy ID, Reset filters)
  els.tableBody.addEventListener('click', (e) => {
    const steamBtn = e.target.closest('.steam-link');
    if (steamBtn && steamBtn.dataset.steamid) {
      window.rustHud.openExternal(`https://steamcommunity.com/profiles/${steamBtn.dataset.steamid}`);
      return;
    }

    const copyBtn = e.target.closest('.copy-row-btn');
    if (copyBtn && copyBtn.dataset.copyText) {
      copyTextWithFeedback(copyBtn.dataset.copyText, copyBtn);
      return;
    }

    const entityPill = e.target.closest('.entity-pill.is-clickable');
    if (entityPill && entityPill.dataset.entityId) {
      const id = entityPill.dataset.entityId;
      if (state.entityFilter && state.entityFilter.id === id) {
        state.entityFilter = null;
      } else {
        state.entityFilter = {
          id,
          label: entityPill.dataset.entityLabel || `#${id}`,
          color: entityPill.dataset.entityColor || '#38bdf8',
        };
      }
      render();
      return;
    }

    if (e.target.closest('#btnResetFilters')) {
      resetAllFilters();
    }
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
      return;
    }
    if (e.key === 'Escape') {
      if (!els.demoMenu.classList.contains('hidden')) {
        closeDemoMenu();
      } else if (isDrawerOpen()) {
        closeDrawer();
      } else if (state.entityFilter) {
        state.entityFilter = null;
        render();
      } else if (state.search) {
        state.search = '';
        els.searchInput.value = '';
        render();
      }
    }
  });

  // Simulator triggers
  const startSim = (mode) => {
    closeDemoMenu();
    state.entityFilter = null;
    els.simStepText.textContent = `Starting ${mode === 'full' ? 'full combatlog' : 'combatlog_outgoing'} demo...`;
    window.rustHud.startSimulator(mode);
  };
  els.btnSimOutgoing.addEventListener('click', () => startSim('outgoing'));
  els.btnSimFull.addEventListener('click', () => startSim('full'));
  els.btnEmptySimOut.addEventListener('click', () => startSim('outgoing'));
  els.btnEmptySimFull.addEventListener('click', () => startSim('full'));
  els.btnStopSim.addEventListener('click', () => {
    state.entityFilter = null;
    window.rustHud.stopSimulator();
  });

  // Settings drawer
  els.btnSettings.addEventListener('click', openDrawer);
  els.btnCloseDrawer.addEventListener('click', closeDrawer);
  els.drawerBackdrop.addEventListener('click', closeDrawer);

  document.querySelectorAll('.drawer-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      state.activeDrawerTab = target;
      document.querySelectorAll('.drawer-tab').forEach((t) => t.classList.toggle('active', t === tab));
      document.getElementById('tabSettings').classList.toggle('hidden', target !== 'settings');
      document.getElementById('tabRaw').classList.toggle('hidden', target !== 'raw');
      document.getElementById('tabBinds').classList.toggle('hidden', target !== 'binds');
      if (target === 'raw') {
        refreshRawLogIfVisible();
      }
    });
  });

  els.btnDetectLog.addEventListener('click', () => runAutoDetect(els.detectFeedback));
  els.btnEmptyDetect.addEventListener('click', () => runAutoDetect(els.emptyDetectFeedback));
  els.btnCopyLaunchOpts.addEventListener('click', () => {
    copyTextWithFeedback(els.btnCopyLaunchOpts.dataset.copy || '', els.btnCopyLaunchOpts);
  });

  els.btnBrowseLog.addEventListener('click', async () => {
    const res = await window.rustHud.browseLog();
    if (res && res.config) {
      state.config = res.config;
      applyConfigUI();
      if (res.detectedBinds) renderDetectedBinds(res.detectedBinds);
    }
  });

  els.btnReloadLog.addEventListener('click', () => window.rustHud.reloadLog());

  els.chkLifeDividers.addEventListener('change', async () => {
    state.config = await window.rustHud.updateConfig({ showLifeDividers: els.chkLifeDividers.checked });
    applyConfigUI();
    render();
  });

  els.chkAutoClearServer.addEventListener('change', async () => {
    state.config = await window.rustHud.updateConfig({ autoClearOnServerSwitch: els.chkAutoClearServer.checked });
    applyConfigUI();
  });

  els.columnCheckboxes.addEventListener('change', async (e) => {
    const cb = e.target.closest('input[data-col-toggle]');
    if (!cb) return;
    const col = cb.dataset.colToggle;
    state.config = await window.rustHud.updateConfig({
      visibleColumns: { [col]: cb.checked },
    });
    applyConfigUI();
    render();
  });

  els.btnSaveRegex.addEventListener('click', async () => {
    const pattern = els.inputCustomRegex.value.trim();
    if (pattern) {
      try {
        new RegExp(pattern, 'i');
      } catch (err) {
        showFeedback(els.regexFeedback, `Invalid regex: ${err.message}`, true);
        return;
      }
    }
    state.config = await window.rustHud.updateConfig({
      customDeathRegex: pattern,
    });
    applyConfigUI();
    showFeedback(els.regexFeedback, pattern ? 'Saved custom death regex.' : 'Cleared custom death regex.', false);
  });

  els.btnRefreshBinds.addEventListener('click', () => refreshDetectedBinds());

  document.querySelectorAll('.copy-bind-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      copyTextWithFeedback(btn.dataset.copy || '', btn);
    });
  });

  // IPC listeners
  window.rustHud.onUpdate((snapshot) => {
    state.snapshot = snapshot;
    updateStatusUI(snapshot);
    render();
    refreshRawLogIfVisible();
  });

  window.rustHud.onStatus((statusObj) => {
    state.snapshot.status = statusObj.status;
    state.snapshot.simActive = statusObj.simActive;
    updateStatusUI(statusObj);
  });

  window.rustHud.onSimStep((step) => {
    els.simStepText.textContent = step.label;
  });

  // Bootstrap
  window.rustHud.init().then(({ config, snapshot, detectedBinds }) => {
    state.config = config;
    if (snapshot) state.snapshot = snapshot;
    applyConfigUI();
    updateStatusUI(state.snapshot);
    renderDetectedBinds(detectedBinds);
    render();
  });
})();
