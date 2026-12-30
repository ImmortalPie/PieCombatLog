'use strict';

/**
 * Built-in Live Simulator script generator using modern Rust combatlog format.
 * Demonstrates:
 *  - Immediate death arrival during the 10s combatlog delay
 *  - Later F2 dump bringing in pre-death hits that slot ABOVE the death banner
 *  - Next-life hits slotting BELOW the death banner with a clean Life #2 divider
 *  - Repeated F2 dumps with shifting relative timestamps & zero duplicates
 */

const MODERN_HEADER =
  'time  attacker        target          weapon        ammo         area     distance old_hp new_hp info               hits integrity travel mismatch desync';

function buildSimulatorSteps(mode = 'outgoing', baseMs = Date.now() - 45000) {
  const iso = (offsetSec) => new Date(baseMs + Math.round(offsetSec * 1000)).toISOString();

  const step4Rows = [
    `${iso(35.0)}|0x5470|------------------------------------------------`,
    `${iso(35.0)}|0x5470|${MODERN_HEADER}`,
    '55s   you             player_412890   ak47u.entity  riflebullet  chest    52.4m    100.0  72.5                      0    1.00      0.10s  0.00m    6',
    '55s   you             player_412890   ak47u.entity  riflebullet  head     52.6m    72.5   15.0                      0    1.00      0.10s  0.00m    6',
    '16s   you             player_987654   ak47u.entity  riflebullet  chest    24.8m    100.0  65.0                      0    1.00      0.05s  0.00m    9',
    '15s   you             player_987654   ak47u.entity  riflebullet  head     24.9m    65.0   65.0   projectile_los     0    1.00      0.05s  0.18m    42',
    '15s   you             player_987654   ak47u.entity  riflebullet  chest    25.1m    65.0   30.0                      0    1.00      0.05s  0.00m    8',
  ];

  if (mode === 'full') {
    step4Rows.push(
      '14s   player_987654   you             lr300.entity  riflebullet  chest    25.2m    100.0  60.0                      0    1.00      0.05s  0.00m    5',
      '13s   player_987654   you             lr300.entity  riflebullet  head     25.2m    60.0   0.0    killed             0    1.00      0.05s  0.00m    5'
    );
  }
  step4Rows.push('');

  const step5Rows = [
    `${iso(58.0)}|0x5470|------------------------------------------------`,
    `${iso(58.0)}|0x5470|${MODERN_HEADER}`,
    '39s   you             player_987654   ak47u.entity  riflebullet  chest    24.8m    100.0  65.0                      0    1.00      0.05s  0.00m    9',
    '38s   you             player_987654   ak47u.entity  riflebullet  head     24.9m    65.0   65.0   projectile_los     0    1.00      0.05s  0.18m    42',
    '38s   you             player_987654   ak47u.entity  riflebullet  chest    25.1m    65.0   30.0                      0    1.00      0.05s  0.00m    8',
  ];

  if (mode === 'full') {
    step5Rows.push(
      '37s   player_987654   you             lr300.entity  riflebullet  chest    25.2m    100.0  60.0                      0    1.00      0.05s  0.00m    5',
      '36s   player_987654   you             lr300.entity  riflebullet  head     25.2m    60.0   0.0    killed             0    1.00      0.05s  0.00m    5'
    );
  }
  step5Rows.push(
    '13s   you             player_774120   mp5.entity    pistolbullet chest    16.4m    100.0  74.0                      0    1.00      0.03s  0.00m    4',
    '12s   you             player_774120   mp5.entity    pistolbullet head     16.2m    74.0   0.0    killed             0    1.00      0.03s  0.00m    4',
    ''
  );

  return [
    {
      delayMs: 250,
      label: 'F2 #1 — Early skirmish hits logged',
      lines: [
        `${iso(-60)}|0x5470|SteamID: 76561198000000001 (PieDemo)`,
        `${iso(-50)}|0x5470|Connected to Rustafied EU Main (Demo)`,
        `${iso(5)}|0x5470|------------------------------------------------`,
        `${iso(5)}|0x5470|${MODERN_HEADER}`,
        '25s   you             player_412890   ak47u.entity  riflebullet  chest    52.4m    100.0  72.5                      0    1.00      0.10s  0.00m    6',
        '25s   you             player_412890   ak47u.entity  riflebullet  head     52.6m    72.5   15.0                      0    1.00      0.10s  0.00m    6',
        '',
      ],
    },
    {
      delayMs: 1800,
      label: 'DEATH — "You died: killed by ShadowRaider" logged immediately (10s delay active)',
      lines: [`${iso(22.0)}|0x5470|You died: killed by ShadowRaider (76561198123456789)`],
    },
    {
      delayMs: 3300,
      label: 'F2 #2 — Pressed right after dying (still inside 10s delay, no duplicates)',
      lines: [
        `${iso(24.0)}|0x5470|------------------------------------------------`,
        `${iso(24.0)}|0x5470|${MODERN_HEADER}`,
        '44s   you             player_412890   ak47u.entity  riflebullet  chest    52.4m    100.0  72.5                      0    1.00      0.10s  0.00m    6',
        '44s   you             player_412890   ak47u.entity  riflebullet  head     52.6m    72.5   15.0                      0    1.00      0.10s  0.00m    6',
        '',
      ],
    },
    {
      delayMs: 5200,
      label:
        mode === 'full'
          ? 'F2 #3 — 10s delay cleared: fatal hit locks Death & labels #987654 as ShadowRaider!'
          : 'F2 #3 — 10s delay cleared: pre-death shots auto-slot ABOVE Death banner!',
      lines: step4Rows,
    },
    {
      delayMs: 7600,
      label: 'F2 #4 — Next life kill added BELOW Death banner (zero drift, zero duplicates!)',
      lines: step5Rows,
    },
  ];
}

module.exports = {
  buildSimulatorSteps,
};
