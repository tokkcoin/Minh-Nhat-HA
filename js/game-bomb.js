/* ============================================================
   Life Balance — game-bomb.js  v6
   "Đại Chiến Bom" — bomb-placing maze arcade game.
   - Persistent sprite layer (CSS transition movement)
   - SVG limb animations (arm/leg swing via transform-box)
   - Facing direction (scaleX flip)
   - Enemies place bombs (cooldown system)
   ============================================================ */

'use strict';

// ── 1. Constants ───────────────────────────────────────────────

const BOMB_ROWS = 11;
const BOMB_COLS = 13;
const BOMB_FUSE_MS       = 2000;
const BLAST_DURATION_MS  = 400;
const RESPAWN_DELAY_MS   = 900;
const ENEMY_TICK_MS      = 500;
const MOVE_COOLDOWN_MS   = 140;

const POWERUP_SPAWN_CHANCE   = 0.3;
const POWERUP_MAX_RADIUS     = 4;
const POWERUP_MAX_BOMBS      = 4;
const POWERUP_MAX_SPEED_LEVEL = 3;
const SPEED_STEP_MS          = 25;
const MIN_MOVE_COOLDOWN_MS   = 60;

const ENEMY_BOMB_CHANCE   = 0.20;   // per tick after cooldown expires
const ENEMY_BOMB_COOLDOWN = 5;      // ticks before enemy can try again
const ENEMY_BOMB_RADIUS   = 1;

const POWERUP_INFO = {
  radius: { glyph: '💥', label: 'Tầm nổ' },
  bombs:  { glyph: '🧨', label: 'Số bom' },
  speed:  { glyph: '👟', label: 'Tốc độ' },
};
const POWERUP_TYPES = Object.keys(POWERUP_INFO);

const BOMB_SPAWN_CORNERS = [
  { r: 1, c: 1 },
  { r: 1, c: BOMB_COLS - 2 },
  { r: BOMB_ROWS - 2, c: 1 },
  { r: BOMB_ROWS - 2, c: BOMB_COLS - 2 },
];
const BOMB_DIRECTIONS = [
  { dr: -1, dc: 0 }, { dr: 1, dc: 0 },
  { dr: 0, dc: -1 }, { dr: 0, dc: 1 },
];

// ── 1c. Bomb SVG markup ───────────────────────────────────────────
/* viewBox "0 -2 20 22" gives 2 units of headroom above y=0 so the fuse flame (cy=0.8 r=1.8) renders fully */
const PLAYER_BOMB_SVG = `<svg viewBox="0 -2 20 22" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M13.5,5.5 C15,3.5 16.5,2 16,0.5" stroke="#f0c000" stroke-width="1.6" stroke-linecap="round"/><circle cx="16.2" cy="0.8" r="1.8" fill="#ff7700"/><circle cx="16.2" cy="0.8" r=".8" fill="#ffcc00"/><circle cx="10" cy="12" r="6.5" fill="#1c1c1c"/><ellipse cx="8" cy="9.5" rx="2.2" ry="1.4" fill="rgba(255,255,255,0.12)"/></svg>`;
const ENEMY_BOMB_SVG  = `<svg viewBox="0 -2 20 22" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M13.5,5.5 C15,3.5 16.5,2 16,0.5" stroke="#ff5500" stroke-width="1.6" stroke-linecap="round"/><circle cx="16.2" cy="0.8" r="1.8" fill="#ff9900"/><circle cx="16.2" cy="0.8" r=".8" fill="#ffcc00"/><circle cx="10" cy="12" r="6.5" fill="#6b0000"/><ellipse cx="8" cy="9.5" rx="2.2" ry="1.4" fill="rgba(255,100,0,0.2)"/></svg>`;

// ── 1b. Map Configs ────────────────────────────────────────────

const _FORTRESS_WALLS = (() => {
  const w = [];
  for (let c = 4; c <= 8; c++) { w.push({ r: 3, c }); w.push({ r: 7, c }); }
  for (let r = 4; r <= 6; r++) { w.push({ r, c: 4 }); w.push({ r, c: 8 }); }
  return w;
})();
const _CROSS_WALLS = (() => {
  const w = [];
  for (let c = 2; c <= 10; c++) { if (c !== 6) w.push({ r: 5, c }); }
  for (let r = 2; r <= 8;  r++) { if (r !== 5) w.push({ r, c: 6 }); }
  return w;
})();
const MAP_CONFIGS = [
  { name: 'Thành Phố', emoji: '🏙️', softMin: 0.55, softMax: 0.65, extraWalls: [] },
  { name: 'Rừng Rậm',  emoji: '🌳', softMin: 0.72, softMax: 0.82, extraWalls: [] },
  { name: 'Sa Mạc',    emoji: '🏜️', softMin: 0.18, softMax: 0.28, extraWalls: [] },
  { name: 'Pháo Đài',  emoji: '🏯', softMin: 0.50, softMax: 0.60, extraWalls: _FORTRESS_WALLS },
  { name: 'Vũ Trụ',    emoji: '🚀', softMin: 0.42, softMax: 0.52, extraWalls: _CROSS_WALLS },
];

// ── 2. Game State ───────────────────────────────────────────────

let bombGrid        = [];
let bombPlayer      = null;
let bombEnemies     = [];
let bombActiveBombs = [];
let bombBlastCells  = [];
let bombPowerUps    = {};
let bombGameState   = 'playing';
let bombEnemyIntervalId = null;
let bombCellEls     = [];
let currentMapIdx   = -1;

// Sprite layer state
let bombSpriteLayer   = null;
let bombPlayerSprite  = null;
let bombEnemySprites  = [];
let bombPlayerFacing  = 'right';
let bombWalkStopTimer = null;

// DOM refs
let bombBoardEl        = null;
let bombBoardWrapEl    = null;
let bombLivesEl        = null;
let bombEnemiesEl      = null;
let bombPowerEl        = null;
let bombMapNameEl      = null;
let bombOverlayEl      = null;
let bombOverlayIconEl  = null;
let bombOverlayTitleEl = null;
let bombOverlayTextEl  = null;

// ── 3. Board Generation ─────────────────────────────────────────

function buildBombGrid(mapConfig) {
  const grid = [];
  for (let r = 0; r < BOMB_ROWS; r++) {
    const row = [];
    for (let c = 0; c < BOMB_COLS; c++) {
      const isBorder = r === 0 || r === BOMB_ROWS - 1 || c === 0 || c === BOMB_COLS - 1;
      const isPillar  = r % 2 === 0 && c % 2 === 0;
      row.push(isBorder || isPillar ? 'wall' : 'floor');
    }
    grid.push(row);
  }
  const protectedSet = new Set();
  BOMB_SPAWN_CORNERS.forEach(({ r, c }) => {
    protectedSet.add(`${r},${c}`);
    BOMB_DIRECTIONS.forEach(({ dr, dc }) => {
      const nr = r + dr, nc = c + dc;
      if (grid[nr]?.[nc] === 'floor') protectedSet.add(`${nr},${nc}`);
    });
  });
  mapConfig.extraWalls.forEach(({ r, c }) => {
    if (!protectedSet.has(`${r},${c}`) && grid[r]?.[c] === 'floor') grid[r][c] = 'wall';
  });
  const density = mapConfig.softMin + Math.random() * (mapConfig.softMax - mapConfig.softMin);
  for (let r = 0; r < BOMB_ROWS; r++) {
    for (let c = 0; c < BOMB_COLS; c++) {
      if (grid[r][c] !== 'floor' || protectedSet.has(`${r},${c}`)) continue;
      if (Math.random() < density) grid[r][c] = 'soft';
    }
  }
  return grid;
}

// ── 4. Movement Helpers ─────────────────────────────────────────

function isBombWalkable(r, c) {
  if (r < 0 || r >= BOMB_ROWS || c < 0 || c >= BOMB_COLS) return false;
  if (bombGrid[r][c] === 'wall' || bombGrid[r][c] === 'soft') return false;
  if (bombActiveBombs.some(b => b.r === r && b.c === c)) return false;
  return true;
}

// ── 5. SVG Sprite Markup ─────────────────────────────────────────
// Using transform-box:view-box so transform-origin uses SVG user-unit coords.
// Joints defined at the natural pivot point of each limb.

function getPlayerSpriteSVG() {
  return `<svg viewBox="0 0 20 24" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">
    <ellipse cx="10" cy="3.5" rx="4.5" ry="3" fill="#2471a3"/>
    <rect x="4" y="5.5" width="12" height="1.8" rx=".9" fill="#1a5276"/>
    <ellipse cx="10" cy="2.8" rx="3" ry="1.6" fill="#5dade2" opacity=".35"/>
    <circle cx="10" cy="7" r="4.2" fill="#FDEBD0"/>
    <circle cx="8.5" cy="6.4" r=".95" fill="#1a1a1a"/>
    <circle cx="11.5" cy="6.4" r=".95" fill="#1a1a1a"/>
    <circle cx="8.85" cy="6.1" r=".38" fill="#fff"/>
    <circle cx="11.85" cy="6.1" r=".38" fill="#fff"/>
    <circle cx="6.8" cy="8.1" r=".9" fill="#f1948a" opacity=".65"/>
    <circle cx="13.2" cy="8.1" r=".9" fill="#f1948a" opacity=".65"/>
    <path d="M8.5,8.8 Q10,10.3 11.5,8.8" stroke="#c0392b" stroke-width=".8" fill="none" stroke-linecap="round"/>
    <rect x="6.5" y="10.5" width="7" height="5.5" rx="2.2" fill="#f4f6f7"/>
    <rect x="6" y="13.8" width="8" height="1.3" rx=".6" fill="#2471a3"/>
    <g class="bomb-arm-l"><line x1="7" y1="11" x2="4" y2="15.5" stroke="#FDEBD0" stroke-width="2.4" stroke-linecap="round"/></g>
    <g class="bomb-arm-r"><line x1="13" y1="11" x2="16" y2="15.5" stroke="#FDEBD0" stroke-width="2.4" stroke-linecap="round"/></g>
    <g class="bomb-leg-l"><line x1="8.5" y1="16" x2="8.5" y2="23" stroke="#2471a3" stroke-width="2.5" stroke-linecap="round"/></g>
    <g class="bomb-leg-r"><line x1="11.5" y1="16" x2="11.5" y2="23" stroke="#2471a3" stroke-width="2.5" stroke-linecap="round"/></g>
  </svg>`;
}

function getEnemySpriteSVG(id) {
  const colors     = ['#e74c3c', '#a855f7', '#1abc9c'];
  const darkColors = ['#922b21', '#7c3aed', '#0e9f7e'];
  const c  = colors[id % 3];
  const cd = darkColors[id % 3];

  const topFeatures = [
    // id=0 red: angular horns + angry brows
    `<polygon points="7,3 5.5,0 8.5,3" fill="${cd}"/><polygon points="13,3 11.5,0 14.5,3" fill="${cd}"/>
     <line x1="6" y1="8" x2="8.5" y2="7" stroke="${cd}" stroke-width=".9"/><line x1="11.5" y1="7" x2="14" y2="8" stroke="${cd}" stroke-width=".9"/>`,
    // id=1 purple: antennae with ball tips + raised brows
    `<line x1="8.5" y1="1.5" x2="7" y2="-0.5" stroke="${cd}" stroke-width="1.3" stroke-linecap="round"/>
     <circle cx="7" cy="-0.5" r="1.3" fill="${cd}"/>
     <line x1="11.5" y1="1.5" x2="13" y2="-0.5" stroke="${cd}" stroke-width="1.3" stroke-linecap="round"/>
     <circle cx="13" cy="-0.5" r="1.3" fill="${cd}"/>`,
    // id=2 teal: rounded bumps + spots
    `<circle cx="6.5" cy="3.5" r="1.4" fill="${cd}" opacity=".7"/>
     <circle cx="13.5" cy="4" r="1.1" fill="${cd}" opacity=".65"/>
     <circle cx="10" cy="2.5" r="1.2" fill="${cd}" opacity=".6"/>`,
  ];
  const mouths = [
    `<path d="M7.5,14.5 Q10,13 12.5,14.5" stroke="#fff" stroke-width=".9" fill="none" stroke-linecap="round"/>`,
    `<path d="M7,14.5 Q10,17 13,14.5" stroke="#fff" stroke-width=".9" fill="none" stroke-linecap="round"/>`,
    `<path d="M7.5,14 Q10,16.5 12.5,14" stroke="#fff" stroke-width=".9" fill="none" stroke-linecap="round"/>
     <line x1="10" y1="14" x2="10" y2="16" stroke="#fff" stroke-width=".7"/>`,
  ];

  /* viewBox "0 -3 20 27" gives 3 units above y=0 so purple enemy's antenna balls (cy=-0.5 r=1.3) render fully */
  return `<svg viewBox="0 -3 20 27" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">
    <g class="bomb-body">
      <ellipse cx="10" cy="10.5" rx="8" ry="9" fill="${c}"/>
      ${topFeatures[id % 3]}
      <circle cx="7"  cy="9.5" r="2.3" fill="#fff"/>
      <circle cx="13" cy="9.5" r="2.3" fill="#fff"/>
      <circle cx="7.6"  cy="10" r="1.2" fill="#1a1a2e"/>
      <circle cx="13.6" cy="10" r="1.2" fill="#1a1a2e"/>
      <circle cx="8"  cy="9.5" r=".45" fill="#fff"/>
      <circle cx="14" cy="9.5" r=".45" fill="#fff"/>
      ${mouths[id % 3]}
    </g>
    <g class="bomb-leg-l"><line x1="7"  y1="18.5" x2="7"  y2="23.5" stroke="${c}" stroke-width="2.6" stroke-linecap="round"/></g>
    <g class="bomb-leg-r"><line x1="13" y1="18.5" x2="13" y2="23.5" stroke="${c}" stroke-width="2.6" stroke-linecap="round"/></g>
  </svg>`;
}

// ── 6. Sprite Layer ──────────────────────────────────────────────

function createSpriteLayer() {
  bombSpriteLayer?.remove();
  bombSpriteLayer = document.createElement('div');
  bombSpriteLayer.className = 'bomb-sprite-layer';
  bombBoardWrapEl.appendChild(bombSpriteLayer);

  bombPlayerSprite = document.createElement('div');
  bombPlayerSprite.className = 'bomb-sprite bomb-sprite--player';
  bombPlayerSprite.innerHTML = getPlayerSpriteSVG();
  bombSpriteLayer.appendChild(bombPlayerSprite);

  bombEnemySprites = [0, 1, 2].map(id => {
    const el = document.createElement('div');
    el.className = 'bomb-sprite bomb-sprite--enemy';
    el.innerHTML = getEnemySpriteSVG(id);
    bombSpriteLayer.appendChild(el);
    return el;
  });
}

function placeSpriteAt(el, r, c) {
  el.style.left = `${c / BOMB_COLS * 100}%`;
  el.style.top  = `${r / BOMB_ROWS * 100}%`;
}

function updateSpritePositions() {
  if (!bombSpriteLayer || !bombPlayer) return;
  if (bombPlayer.visible) {
    placeSpriteAt(bombPlayerSprite, bombPlayer.r, bombPlayer.c);
    bombPlayerSprite.hidden = false;
  } else {
    bombPlayerSprite.hidden = true;
  }
  bombEnemies.forEach((enemy, i) => {
    const sp = bombEnemySprites[i];
    if (!sp) return;
    if (enemy.alive) {
      placeSpriteAt(sp, enemy.r, enemy.c);
      sp.hidden = false;
    } else {
      sp.hidden = true;
    }
  });
}

function triggerPlayerWalk(dc) {
  if (dc < 0) bombPlayerFacing = 'left';
  else if (dc > 0) bombPlayerFacing = 'right';
  bombPlayerSprite.classList.toggle('bomb-sprite--facing-left', bombPlayerFacing === 'left');
  bombPlayerSprite.classList.add('bomb-sprite--walking');
  if (bombWalkStopTimer) clearTimeout(bombWalkStopTimer);
  bombWalkStopTimer = setTimeout(() => bombPlayerSprite?.classList.remove('bomb-sprite--walking'), 320);
}

function triggerEnemyWalk(sprite) {
  sprite.classList.add('bomb-sprite--walking');
  setTimeout(() => sprite?.classList.remove('bomb-sprite--walking'), 450);
}

function triggerPlaceBomb(sprite) {
  sprite.classList.add('bomb-sprite--placing');
  setTimeout(() => sprite?.classList.remove('bomb-sprite--placing'), 300);
}

// ── 7. Board Rendering (terrain + items only) ───────────────────

function buildBombBoardCells() {
  const fragment = document.createDocumentFragment();
  bombCellEls = [];
  for (let r = 0; r < BOMB_ROWS; r++) {
    const row = [];
    for (let c = 0; c < BOMB_COLS; c++) {
      const cell = document.createElement('div');
      cell.className = 'bomb-cell';
      if ((r + c) % 2 === 1) cell.dataset.alt = '1';
      fragment.appendChild(cell);
      row.push(cell);
    }
    bombCellEls.push(row);
  }
  bombBoardEl.appendChild(fragment);
}

function renderBombBoard() {
  for (let r = 0; r < BOMB_ROWS; r++) {
    for (let c = 0; c < BOMB_COLS; c++) {
      const cell  = bombCellEls[r][c];
      const terrain = bombGrid[r][c];
      let cls   = `bomb-cell bomb-cell--${terrain}`;
      let glyph = '';

      const puType = bombPowerUps[`${r},${c}`];
      if (puType) { cls += ' bomb-cell--powerup'; glyph = POWERUP_INFO[puType].glyph; }

      const bomb = bombActiveBombs.find(b => b.r === r && b.c === c);
      if (bomb) {
        cls  += ' bomb-cell--bomb';
        glyph = bomb.fromEnemy ? ENEMY_BOMB_SVG : PLAYER_BOMB_SVG;
      }

      if (bombBlastCells.some(b => b.r === r && b.c === c)) {
        cls  += ' bomb-cell--blast';
        glyph = '';
      }

      cell.className = cls;
      cell.innerHTML = glyph;
    }
  }
  updateSpritePositions();
}

function updateBombHud() {
  if (bombLivesEl) {
    const lives = Math.max(bombPlayer.lives, 0);
    bombLivesEl.textContent = '❤️'.repeat(lives) + '🖤'.repeat(Math.max(3 - lives, 0));
  }
  if (bombEnemiesEl) bombEnemiesEl.textContent = String(bombEnemies.filter(e => e.alive).length);
  if (bombPowerEl) {
    const parts = [];
    if (bombPlayer.blastRadius > 1) parts.push(`💥×${bombPlayer.blastRadius}`);
    if (bombPlayer.maxBombs > 1)    parts.push(`🧨×${bombPlayer.maxBombs}`);
    if (bombPlayer.speedLevel > 0)  parts.push(`👟×${bombPlayer.speedLevel}`);
    bombPowerEl.textContent = parts.length ? parts.join(' ') : '–';
  }
  if (bombMapNameEl) {
    const m = MAP_CONFIGS[currentMapIdx];
    bombMapNameEl.textContent = m.emoji + ' ' + m.name;
  }
}

// ── 8. Player Actions ────────────────────────────────────────────

function moveBombPlayer(dr, dc) {
  if (bombGameState !== 'playing' || bombPlayer.respawning) return;
  const now = performance.now();
  if (now - bombPlayer.lastMoveAt < bombPlayer.moveCooldownMs) return;
  const nr = bombPlayer.r + dr, nc = bombPlayer.c + dc;
  if (!isBombWalkable(nr, nc)) return;
  bombPlayer.r = nr; bombPlayer.c = nc;
  bombPlayer.lastMoveAt = now;
  triggerPlayerWalk(dc);
  collectPowerUpAt(nr, nc);
  renderBombBoard();
}

function placeBomb() {
  if (bombGameState !== 'playing' || bombPlayer.respawning) return;
  if (bombActiveBombs.length >= bombPlayer.maxBombs) return;
  if (bombActiveBombs.some(b => b.r === bombPlayer.r && b.c === bombPlayer.c)) return;
  const bomb = { r: bombPlayer.r, c: bombPlayer.c, radius: bombPlayer.blastRadius, fromEnemy: false };
  bombActiveBombs.push(bomb);
  triggerPlaceBomb(bombPlayerSprite);
  renderBombBoard();
  setTimeout(() => explodeBomb(bomb), BOMB_FUSE_MS);
}

function explodeBomb(bomb) {
  const idx = bombActiveBombs.indexOf(bomb);
  if (idx === -1) return;
  bombActiveBombs.splice(idx, 1);
  if (bombGameState !== 'playing') { renderBombBoard(); return; }

  const { r: br, c: bc, radius } = bomb;
  const tiles = [{ r: br, c: bc }];
  BOMB_DIRECTIONS.forEach(({ dr, dc }) => {
    for (let step = 1; step <= radius; step++) {
      const nr = br + dr * step, nc = bc + dc * step;
      if (nr < 0 || nr >= BOMB_ROWS || nc < 0 || nc >= BOMB_COLS) break;
      if (bombGrid[nr][nc] === 'wall') break;
      tiles.push({ r: nr, c: nc });
      if (bombGrid[nr][nc] === 'soft') break;
    }
  });

  bombBlastCells = bombBlastCells.concat(tiles);
  tiles.forEach(({ r, c }) => {
    if (bombGrid[r][c] === 'soft') { bombGrid[r][c] = 'floor'; maybeSpawnPowerUp(r, c); }
    if (bombPlayer.visible && bombPlayer.r === r && bombPlayer.c === c) damageBombPlayer();
    bombEnemies.forEach(enemy => { if (enemy.alive && enemy.r === r && enemy.c === c) killBombEnemy(enemy); });
  });

  updateBombHud();
  renderBombBoard();
  setTimeout(() => {
    bombBlastCells = bombBlastCells.filter(cell => !tiles.includes(cell));
    if (bombGameState === 'playing') renderBombBoard();
  }, BLAST_DURATION_MS);
}

// ── 8b. Power-Ups ────────────────────────────────────────────────

function maybeSpawnPowerUp(r, c) {
  if (Math.random() >= POWERUP_SPAWN_CHANCE) return;
  bombPowerUps[`${r},${c}`] = POWERUP_TYPES[Math.floor(Math.random() * POWERUP_TYPES.length)];
}
function collectPowerUpAt(r, c) {
  const type = bombPowerUps[`${r},${c}`];
  if (!type) return;
  delete bombPowerUps[`${r},${c}`];
  applyPowerUp(type);
}
function applyPowerUp(type) {
  if (type === 'radius') {
    if (bombPlayer.blastRadius >= POWERUP_MAX_RADIUS) { showToast('💥 Tầm nổ tối đa!'); return; }
    bombPlayer.blastRadius++;
    showToast(`💥 Tầm nổ +1! (${bombPlayer.blastRadius})`);
  } else if (type === 'bombs') {
    if (bombPlayer.maxBombs >= POWERUP_MAX_BOMBS) { showToast('🧨 Số bom tối đa!'); return; }
    bombPlayer.maxBombs++;
    showToast(`🧨 Số bom +1! (${bombPlayer.maxBombs})`);
  } else if (type === 'speed') {
    if (bombPlayer.speedLevel >= POWERUP_MAX_SPEED_LEVEL) { showToast('👟 Tốc độ tối đa!'); return; }
    bombPlayer.speedLevel++;
    bombPlayer.moveCooldownMs = Math.max(MOVE_COOLDOWN_MS - bombPlayer.speedLevel * SPEED_STEP_MS, MIN_MOVE_COOLDOWN_MS);
    showToast(`👟 Tốc độ +1! (${bombPlayer.speedLevel})`);
  }
  updateBombHud();
}

function damageBombPlayer() {
  bombPlayer.lives--;
  bombPlayer.visible = false;
  bombPlayer.respawning = true;
  if (bombPlayer.lives <= 0) { endBombGame('lost'); return; }
  setTimeout(() => {
    if (bombGameState !== 'playing') return;
    bombPlayer.r = BOMB_SPAWN_CORNERS[0].r;
    bombPlayer.c = BOMB_SPAWN_CORNERS[0].c;
    bombPlayer.visible = true;
    bombPlayer.respawning = false;
    renderBombBoard();
  }, RESPAWN_DELAY_MS);
}

function killBombEnemy(enemy) {
  enemy.alive = false;
  if (bombEnemies.every(e => !e.alive)) endBombGame('won');
}

// ── 9. Enemy AI (move + place bombs) ────────────────────────────

function bombEnemyTick() {
  if (bombGameState !== 'playing') return;
  bombEnemies.forEach((enemy, i) => {
    if (!enemy.alive) return;

    // Move
    const options = BOMB_DIRECTIONS
      .map(({ dr, dc }) => ({ r: enemy.r + dr, c: enemy.c + dc }))
      .filter(({ r, c }) => isBombWalkable(r, c));
    if (options.length > 0) {
      const pick = options[Math.floor(Math.random() * options.length)];
      enemy.r = pick.r;
      enemy.c = pick.c;
      triggerEnemyWalk(bombEnemySprites[i]);
    }

    // Enemy bomb logic (cooldown)
    if (enemy.bombCooldown > 0) {
      enemy.bombCooldown--;
    } else if (Math.random() < ENEMY_BOMB_CHANCE) {
      // Don't place if a bomb already on this cell
      if (!bombActiveBombs.some(b => b.r === enemy.r && b.c === enemy.c)) {
        const bomb = { r: enemy.r, c: enemy.c, radius: ENEMY_BOMB_RADIUS, fromEnemy: true };
        bombActiveBombs.push(bomb);
        triggerPlaceBomb(bombEnemySprites[i]);
        setTimeout(() => explodeBomb(bomb), BOMB_FUSE_MS);
        enemy.bombCooldown = ENEMY_BOMB_COOLDOWN;
      }
    }
  });
  renderBombBoard();
}

// ── 10. Win / Lose / Restart ──────────────────────────────────────

function endBombGame(result) {
  bombGameState = result;
  if (bombEnemyIntervalId) clearInterval(bombEnemyIntervalId);
  bombBlastCells = [];
  renderBombBoard();
  updateBombHud();
  const nextMap = MAP_CONFIGS[(currentMapIdx + 1) % MAP_CONFIGS.length];
  if (result === 'won') {
    showBombOverlay('🏆', 'Chiến thắng!', `Tiếp theo: ${nextMap.emoji} ${nextMap.name}`);
  } else {
    showBombOverlay('💥', 'Trò chơi kết thúc', `Nhấn Chơi lại → ${nextMap.emoji} ${nextMap.name}`);
  }
}
function showBombOverlay(icon, title, text) {
  if (!bombOverlayEl) return;
  if (bombOverlayIconEl)  bombOverlayIconEl.textContent  = icon;
  if (bombOverlayTitleEl) bombOverlayTitleEl.textContent = title;
  if (bombOverlayTextEl)  bombOverlayTextEl.textContent  = text;
  bombOverlayEl.hidden = false;
}
function hideBombOverlay() { if (bombOverlayEl) bombOverlayEl.hidden = true; }

function resetBombGame() {
  currentMapIdx = (currentMapIdx + 1) % MAP_CONFIGS.length;
  const mapConfig = MAP_CONFIGS[currentMapIdx];

  if (bombBoardEl) bombBoardEl.className = `bomb-board bomb-board--map-${currentMapIdx}`;

  bombGrid = buildBombGrid(mapConfig);
  bombPlayer = {
    r: BOMB_SPAWN_CORNERS[0].r, c: BOMB_SPAWN_CORNERS[0].c,
    lives: 3, visible: true, respawning: false, lastMoveAt: 0,
    blastRadius: 1, maxBombs: 1, speedLevel: 0, moveCooldownMs: MOVE_COOLDOWN_MS,
  };
  bombEnemies = BOMB_SPAWN_CORNERS.slice(1).map((pos, i) => ({
    id: i, r: pos.r, c: pos.c, alive: true, bombCooldown: i * 2, // stagger start
  }));
  bombActiveBombs = [];
  bombBlastCells  = [];
  bombPowerUps    = {};
  bombGameState   = 'playing';
  bombPlayerFacing = 'right';

  // Reset sprite states
  bombPlayerSprite?.classList.remove('bomb-sprite--walking', 'bomb-sprite--facing-left', 'bomb-sprite--placing');
  bombEnemySprites.forEach(sp => sp?.classList.remove('bomb-sprite--walking', 'bomb-sprite--placing'));

  hideBombOverlay();
  updateBombHud();
  renderBombBoard();

  if (bombEnemyIntervalId) clearInterval(bombEnemyIntervalId);
  bombEnemyIntervalId = setInterval(bombEnemyTick, ENEMY_TICK_MS);
}

// ── 11. Input Wiring ─────────────────────────────────────────────

const BOMB_KEY_MOVES = {
  arrowup: { dr: -1, dc: 0 }, w: { dr: -1, dc: 0 },
  arrowdown: { dr: 1, dc: 0 }, s: { dr: 1, dc: 0 },
  arrowleft: { dr: 0, dc: -1 }, a: { dr: 0, dc: -1 },
  arrowright: { dr: 0, dc: 1 }, d: { dr: 0, dc: 1 },
};
function handleBombKeydown(e) {
  const key = e.key.toLowerCase();
  const move = BOMB_KEY_MOVES[key];
  if (move) { e.preventDefault(); moveBombPlayer(move.dr, move.dc); return; }
  if (key === ' ' || key === 'b') { e.preventDefault(); placeBomb(); }
}

function wireBombControls() {
  document.addEventListener('keydown', handleBombKeydown);

  const dpadDefs = [
    { id: 'bomb-btn-up',    dr: -1, dc:  0 },
    { id: 'bomb-btn-down',  dr:  1, dc:  0 },
    { id: 'bomb-btn-left',  dr:  0, dc: -1 },
    { id: 'bomb-btn-right', dr:  0, dc:  1 },
  ];
  dpadDefs.forEach(({ id, dr, dc }) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    let holdId = null;
    const start = () => { moveBombPlayer(dr, dc); holdId = setInterval(() => moveBombPlayer(dr, dc), 100); };
    const stop  = () => { if (holdId) { clearInterval(holdId); holdId = null; } };
    btn.addEventListener('touchstart',  e => { e.preventDefault(); start(); }, { passive: false });
    btn.addEventListener('touchend',    stop);
    btn.addEventListener('touchcancel', stop);
    btn.addEventListener('mousedown',   start);
    btn.addEventListener('mouseup',     stop);
    btn.addEventListener('mouseleave',  stop);
  });

  const placeBtn = document.getElementById('bomb-btn-place');
  placeBtn?.addEventListener('click', placeBomb);
  placeBtn?.addEventListener('touchstart', e => { e.preventDefault(); placeBomb(); }, { passive: false });
  document.getElementById('bomb-restart-btn')?.addEventListener('click', resetBombGame);
}

// ── 12. Boot ───────────────────────────────────────────────────────

function initBombGame() {
  bombBoardEl        = document.getElementById('bomb-board');
  bombBoardWrapEl    = document.querySelector('.bomb-board-wrap');
  bombLivesEl        = document.getElementById('bomb-lives');
  bombEnemiesEl      = document.getElementById('bomb-enemies');
  bombPowerEl        = document.getElementById('bomb-power');
  bombMapNameEl      = document.getElementById('bomb-map-name');
  bombOverlayEl      = document.getElementById('bomb-overlay');
  bombOverlayIconEl  = document.getElementById('bomb-overlay-icon');
  bombOverlayTitleEl = document.getElementById('bomb-overlay-title');
  bombOverlayTextEl  = document.getElementById('bomb-overlay-text');

  if (!bombBoardEl || !bombBoardWrapEl) {
    console.warn('game-bomb: board elements not found, skipping init');
    return;
  }

  buildBombBoardCells();
  createSpriteLayer();
  wireBombControls();
  resetBombGame();
}

document.addEventListener('DOMContentLoaded', () => {
  runBootStep(initPiSdk);
  runBootStep(initBombGame);
});
