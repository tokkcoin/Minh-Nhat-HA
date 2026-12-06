/* ============================================================
   Life Balance — game-bomb.js  v4
   "Đại Chiến Bom" — bomb-placing maze arcade game.
   5 maps · SVG character with limbs · hold-to-move D-pad
   ============================================================ */

'use strict';

// ── 1. Board Constants ─────────────────────────────────────────

const BOMB_ROWS = 11;
const BOMB_COLS = 13;
const BOMB_FUSE_MS = 2000;
const BLAST_DURATION_MS = 400;
const RESPAWN_DELAY_MS = 900;
const ENEMY_TICK_MS = 500;
const MOVE_COOLDOWN_MS = 140;

const POWERUP_SPAWN_CHANCE = 0.3;
const POWERUP_MAX_RADIUS = 4;
const POWERUP_MAX_BOMBS = 4;
const POWERUP_MAX_SPEED_LEVEL = 3;
const SPEED_STEP_MS = 25;
const MIN_MOVE_COOLDOWN_MS = 60;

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
  { dr: -1, dc: 0 },
  { dr: 1,  dc: 0 },
  { dr: 0,  dc: -1 },
  { dr: 0,  dc: 1 },
];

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

let bombGrid       = [];
let bombPlayer     = null;
let bombEnemies    = [];
let bombActiveBombs = [];
let bombBlastCells = [];
let bombPowerUps   = {};
let bombGameState  = 'playing';
let bombEnemyIntervalId = null;
let bombCellEls    = [];
let bombWalkFrame  = 0;      // 0|1 — alternates on each step
let currentMapIdx  = -1;     // first resetBombGame() wraps to 0

// DOM refs
let bombBoardEl        = null;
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
      const isPillar = r % 2 === 0 && c % 2 === 0;
      row.push(isBorder || isPillar ? 'wall' : 'floor');
    }
    grid.push(row);
  }

  // Protected cells: spawn corners + their immediate neighbors
  const protectedSet = new Set();
  BOMB_SPAWN_CORNERS.forEach(({ r, c }) => {
    protectedSet.add(`${r},${c}`);
    BOMB_DIRECTIONS.forEach(({ dr, dc }) => {
      const nr = r + dr, nc = c + dc;
      if (grid[nr]?.[nc] === 'floor') protectedSet.add(`${nr},${nc}`);
    });
  });

  // Extra hard walls (map-specific pattern)
  mapConfig.extraWalls.forEach(({ r, c }) => {
    if (!protectedSet.has(`${r},${c}`) && grid[r]?.[c] === 'floor') {
      grid[r][c] = 'wall';
    }
  });

  // Soft blocks
  const density = mapConfig.softMin + Math.random() * (mapConfig.softMax - mapConfig.softMin);
  for (let r = 0; r < BOMB_ROWS; r++) {
    for (let c = 0; c < BOMB_COLS; c++) {
      if (grid[r][c] !== 'floor') continue;
      if (protectedSet.has(`${r},${c}`)) continue;
      if (Math.random() < density) grid[r][c] = 'soft';
    }
  }
  return grid;
}

// ── 4. Movement Helpers ─────────────────────────────────────────

function isBombWalkable(r, c) {
  if (r < 0 || r >= BOMB_ROWS || c < 0 || c >= BOMB_COLS) return false;
  const terrain = bombGrid[r][c];
  if (terrain === 'wall' || terrain === 'soft') return false;
  if (bombActiveBombs.some((b) => b.r === r && b.c === c)) return false;
  return true;
}

// ── 5. SVG Character Helpers ────────────────────────────────────

function getPlayerSVG() {
  const f = bombWalkFrame;
  const legL = f === 0 ? 'M8,16 L6,23'  : 'M8,16 L10,23';
  const legR = f === 0 ? 'M12,16 L14,23' : 'M12,16 L10,23';
  const armL = f === 0 ? 'M7,11 L4,15'  : 'M7,11 L4.5,16.5';
  const armR = f === 0 ? 'M13,11 L16,15' : 'M13,11 L15.5,16.5';
  return '<svg viewBox="0 0 20 24" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">'
    // Hair
    + '<ellipse cx="10" cy="3.8" rx="4.2" ry="2.6" fill="#2c3e50"/>'
    // Head
    + '<circle cx="10" cy="6" r="4.2" fill="#FFD6A5"/>'
    // Eyes
    + '<circle cx="8.5" cy="5.4" r=".95" fill="#2c3e50"/>'
    + '<circle cx="11.5" cy="5.4" r=".95" fill="#2c3e50"/>'
    + '<circle cx="8.85" cy="5.1" r=".38" fill="#fff"/>'
    + '<circle cx="11.85" cy="5.1" r=".38" fill="#fff"/>'
    // Blush
    + '<circle cx="7" cy="7" r=".9" fill="#f1948a" opacity=".55"/>'
    + '<circle cx="13" cy="7" r=".9" fill="#f1948a" opacity=".55"/>'
    // Smile
    + '<path d="M8.5,7.8 Q10,9.5 11.5,7.8" stroke="#c0392b" stroke-width=".8" fill="none" stroke-linecap="round"/>'
    // Body
    + '<rect x="6.5" y="10.5" width="7" height="5.5" rx="2.2" fill="#3498db"/>'
    // Arms
    + '<path d="' + armL + '" stroke="#FFD6A5" stroke-width="2.4" stroke-linecap="round" fill="none"/>'
    + '<path d="' + armR + '" stroke="#FFD6A5" stroke-width="2.4" stroke-linecap="round" fill="none"/>'
    // Legs
    + '<path d="' + legL + '" stroke="#2c3e50" stroke-width="2.5" stroke-linecap="round" fill="none"/>'
    + '<path d="' + legR + '" stroke="#2c3e50" stroke-width="2.5" stroke-linecap="round" fill="none"/>'
    + '</svg>';
}

function getEnemySVG(id) {
  const bodyColors = ['#e74c3c', '#9b59b6', '#16a085'];
  const c = bodyColors[id % 3];
  return '<svg viewBox="0 0 20 24" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">'
    // Body
    + '<ellipse cx="10" cy="10.5" rx="8" ry="9" fill="' + c + '"/>'
    // Eyes (white sclera)
    + '<circle cx="7" cy="9.5" r="2.3" fill="#fff"/>'
    + '<circle cx="13" cy="9.5" r="2.3" fill="#fff"/>'
    // Pupils
    + '<circle cx="7.6" cy="10" r="1.1" fill="#1a1a2e"/>'
    + '<circle cx="13.6" cy="10" r="1.1" fill="#1a1a2e"/>'
    // Eye highlights
    + '<circle cx="8" cy="9.5" r=".42" fill="#fff"/>'
    + '<circle cx="14" cy="9.5" r=".42" fill="#fff"/>'
    // Mouth
    + '<path d="M7.5,14 Q10,16 12.5,14" stroke="#fff" stroke-width=".9" fill="none" stroke-linecap="round"/>'
    // Legs
    + '<line x1="7" y1="18.5" x2="5" y2="23" stroke="' + c + '" stroke-width="2.6" stroke-linecap="round"/>'
    + '<line x1="13" y1="18.5" x2="15" y2="23" stroke="' + c + '" stroke-width="2.6" stroke-linecap="round"/>'
    + '</svg>';
}

// ── 6. Rendering ─────────────────────────────────────────────────

function buildBombBoardCells() {
  const fragment = document.createDocumentFragment();
  bombCellEls = [];
  for (let r = 0; r < BOMB_ROWS; r++) {
    const row = [];
    for (let c = 0; c < BOMB_COLS; c++) {
      const cell = document.createElement('div');
      cell.className = 'bomb-cell';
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
      const cell = bombCellEls[r][c];
      const terrain = bombGrid[r][c];
      let cls = 'bomb-cell bomb-cell--' + terrain;
      let glyph = '';
      let useSVG = false;

      const powerUpType = bombPowerUps[`${r},${c}`];
      if (powerUpType) {
        cls += ' bomb-cell--powerup';
        glyph = POWERUP_INFO[powerUpType].glyph;
      }

      if (bombActiveBombs.some((b) => b.r === r && b.c === c)) {
        cls += ' bomb-cell--bomb';
        glyph = '💣';
      }

      const liveEnemy = bombEnemies.find((e) => e.alive && e.r === r && e.c === c);
      if (liveEnemy) {
        cls += ' bomb-cell--enemy';
        glyph = getEnemySVG(liveEnemy.id);
        useSVG = true;
      }

      if (bombPlayer.visible && bombPlayer.r === r && bombPlayer.c === c) {
        cls += ' bomb-cell--player';
        glyph = getPlayerSVG();
        useSVG = true;
      }

      if (bombBlastCells.some((b) => b.r === r && b.c === c)) {
        cls += ' bomb-cell--blast';
        glyph = '🔥';
        useSVG = false;
      }

      cell.className = cls;
      if (useSVG) {
        cell.innerHTML = glyph;
      } else {
        cell.textContent = glyph;
      }
    }
  }
}

function updateBombHud() {
  if (bombLivesEl) {
    const lives = Math.max(bombPlayer.lives, 0);
    bombLivesEl.textContent = '❤️'.repeat(lives) + '🖤'.repeat(Math.max(3 - lives, 0));
  }
  if (bombEnemiesEl) {
    bombEnemiesEl.textContent = String(bombEnemies.filter((e) => e.alive).length);
  }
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

// ── 7. Player Actions ────────────────────────────────────────────

function moveBombPlayer(dr, dc) {
  if (bombGameState !== 'playing' || bombPlayer.respawning) return;
  const now = performance.now();
  if (now - bombPlayer.lastMoveAt < bombPlayer.moveCooldownMs) return;
  const nr = bombPlayer.r + dr;
  const nc = bombPlayer.c + dc;
  if (!isBombWalkable(nr, nc)) return;
  bombPlayer.r = nr;
  bombPlayer.c = nc;
  bombPlayer.lastMoveAt = now;
  bombWalkFrame = 1 - bombWalkFrame;   // toggle walk animation frame
  collectPowerUpAt(nr, nc);
  renderBombBoard();
}

function placeBomb() {
  if (bombGameState !== 'playing' || bombPlayer.respawning) return;
  if (bombActiveBombs.length >= bombPlayer.maxBombs) return;
  if (bombActiveBombs.some((b) => b.r === bombPlayer.r && b.c === bombPlayer.c)) return;
  const bomb = { r: bombPlayer.r, c: bombPlayer.c, radius: bombPlayer.blastRadius };
  bombActiveBombs.push(bomb);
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
      const nr = br + dr * step;
      const nc = bc + dc * step;
      if (nr < 0 || nr >= BOMB_ROWS || nc < 0 || nc >= BOMB_COLS) break;
      if (bombGrid[nr][nc] === 'wall') break;
      tiles.push({ r: nr, c: nc });
      if (bombGrid[nr][nc] === 'soft') break;
    }
  });

  bombBlastCells = bombBlastCells.concat(tiles);

  tiles.forEach(({ r, c }) => {
    if (bombGrid[r][c] === 'soft') {
      bombGrid[r][c] = 'floor';
      maybeSpawnPowerUp(r, c);
    }
    if (bombPlayer.visible && bombPlayer.r === r && bombPlayer.c === c) damageBombPlayer();
    bombEnemies.forEach((enemy) => {
      if (enemy.alive && enemy.r === r && enemy.c === c) killBombEnemy(enemy);
    });
  });

  updateBombHud();
  renderBombBoard();

  setTimeout(() => {
    bombBlastCells = bombBlastCells.filter((cell) => !tiles.includes(cell));
    if (bombGameState === 'playing') renderBombBoard();
  }, BLAST_DURATION_MS);
}

// ── 7b. Power-Ups ────────────────────────────────────────────────

function maybeSpawnPowerUp(r, c) {
  if (Math.random() >= POWERUP_SPAWN_CHANCE) return;
  const type = POWERUP_TYPES[Math.floor(Math.random() * POWERUP_TYPES.length)];
  bombPowerUps[`${r},${c}`] = type;
}

function collectPowerUpAt(r, c) {
  const key = `${r},${c}`;
  const type = bombPowerUps[key];
  if (!type) return;
  delete bombPowerUps[key];
  applyPowerUp(type);
}

function applyPowerUp(type) {
  if (type === 'radius') {
    if (bombPlayer.blastRadius >= POWERUP_MAX_RADIUS) { showToast('💥 Tầm nổ đã đạt mức tối đa!'); return; }
    bombPlayer.blastRadius += 1;
    showToast(`💥 Tầm nổ bom +1! (${bombPlayer.blastRadius})`);
  } else if (type === 'bombs') {
    if (bombPlayer.maxBombs >= POWERUP_MAX_BOMBS) { showToast('🧨 Số bom tối đa!'); return; }
    bombPlayer.maxBombs += 1;
    showToast(`🧨 Số bom tối đa +1! (${bombPlayer.maxBombs})`);
  } else if (type === 'speed') {
    if (bombPlayer.speedLevel >= POWERUP_MAX_SPEED_LEVEL) { showToast('👟 Tốc độ đã tối đa!'); return; }
    bombPlayer.speedLevel += 1;
    bombPlayer.moveCooldownMs = Math.max(MOVE_COOLDOWN_MS - bombPlayer.speedLevel * SPEED_STEP_MS, MIN_MOVE_COOLDOWN_MS);
    showToast(`👟 Tốc độ +1! (${bombPlayer.speedLevel})`);
  }
  updateBombHud();
}

function damageBombPlayer() {
  bombPlayer.lives -= 1;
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
  if (bombEnemies.every((e) => !e.alive)) endBombGame('won');
}

// ── 8. Enemy AI ───────────────────────────────────────────────────

function bombEnemyTick() {
  if (bombGameState !== 'playing') return;
  bombEnemies.forEach((enemy) => {
    if (!enemy.alive) return;
    const options = BOMB_DIRECTIONS
      .map(({ dr, dc }) => ({ r: enemy.r + dr, c: enemy.c + dc }))
      .filter(({ r, c }) => isBombWalkable(r, c));
    if (options.length === 0) return;
    const pick = options[Math.floor(Math.random() * options.length)];
    enemy.r = pick.r;
    enemy.c = pick.c;
  });
  renderBombBoard();
}

// ── 9. Win / Lose / Restart ────────────────────────────────────────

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

function hideBombOverlay() {
  if (bombOverlayEl) bombOverlayEl.hidden = true;
}

function resetBombGame() {
  currentMapIdx = (currentMapIdx + 1) % MAP_CONFIGS.length;
  const mapConfig = MAP_CONFIGS[currentMapIdx];

  // Visual theme per map
  if (bombBoardEl) {
    bombBoardEl.className = `bomb-board bomb-board--map-${currentMapIdx}`;
  }

  bombGrid = buildBombGrid(mapConfig);
  bombPlayer = {
    r: BOMB_SPAWN_CORNERS[0].r,
    c: BOMB_SPAWN_CORNERS[0].c,
    lives: 3,
    visible: true,
    respawning: false,
    lastMoveAt: 0,
    blastRadius: 1,
    maxBombs: 1,
    speedLevel: 0,
    moveCooldownMs: MOVE_COOLDOWN_MS,
  };
  bombEnemies = BOMB_SPAWN_CORNERS.slice(1).map((pos, i) => ({
    id: i, r: pos.r, c: pos.c, alive: true,
  }));
  bombActiveBombs = [];
  bombBlastCells  = [];
  bombPowerUps    = {};
  bombGameState   = 'playing';
  bombWalkFrame   = 0;

  hideBombOverlay();
  updateBombHud();
  renderBombBoard();

  if (bombEnemyIntervalId) clearInterval(bombEnemyIntervalId);
  bombEnemyIntervalId = setInterval(bombEnemyTick, ENEMY_TICK_MS);
}

// ── 10. Input Wiring ─────────────────────────────────────────────────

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

  // D-pad: tap + hold-to-move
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

    const start = () => {
      moveBombPlayer(dr, dc);
      holdId = setInterval(() => moveBombPlayer(dr, dc), 100);
    };
    const stop = () => { if (holdId) { clearInterval(holdId); holdId = null; } };

    btn.addEventListener('touchstart',  (e) => { e.preventDefault(); start(); }, { passive: false });
    btn.addEventListener('touchend',    stop);
    btn.addEventListener('touchcancel', stop);
    btn.addEventListener('mousedown',   start);
    btn.addEventListener('mouseup',     stop);
    btn.addEventListener('mouseleave',  stop);
  });

  // Bomb button
  const placeBtn = document.getElementById('bomb-btn-place');
  placeBtn?.addEventListener('click', () => placeBomb());
  placeBtn?.addEventListener('touchstart', (e) => { e.preventDefault(); placeBomb(); }, { passive: false });

  document.getElementById('bomb-restart-btn')?.addEventListener('click', () => resetBombGame());
}

// ── 11. Boot ───────────────────────────────────────────────────────

function initBombGame() {
  bombBoardEl        = document.getElementById('bomb-board');
  bombLivesEl        = document.getElementById('bomb-lives');
  bombEnemiesEl      = document.getElementById('bomb-enemies');
  bombPowerEl        = document.getElementById('bomb-power');
  bombMapNameEl      = document.getElementById('bomb-map-name');
  bombOverlayEl      = document.getElementById('bomb-overlay');
  bombOverlayIconEl  = document.getElementById('bomb-overlay-icon');
  bombOverlayTitleEl = document.getElementById('bomb-overlay-title');
  bombOverlayTextEl  = document.getElementById('bomb-overlay-text');

  if (!bombBoardEl) {
    console.warn('game-bomb: #bomb-board not found, skipping init');
    return;
  }

  buildBombBoardCells();
  wireBombControls();
  resetBombGame();   // currentMapIdx was -1, wraps to 0
}

document.addEventListener('DOMContentLoaded', () => {
  runBootStep(initPiSdk);
  runBootStep(initBombGame);
});
