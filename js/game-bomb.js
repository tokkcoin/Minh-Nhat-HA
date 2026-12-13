/* ============================================================
   Life Balance — game-bomb.js  v9
   "Đại Chiến Bom" — bomb-placing maze arcade game.
   - Persistent sprite layer (CSS transition movement)
   - SVG limb animations (arm/leg swing via transform-box)
   - Facing direction (scaleX flip), player + enemies
   - Redrawn chibi sprites: 3 distinct enemy silhouettes
   - Enemy AI: BFS chase, blast-danger map, escape-checked bombing
   - Items: ⚡ 10s max-speed dash + 💫 stun trap, no pickup toasts
   - Enemies collect items too (and path around the 💫 trap)
   - 27x21 map (~4x) scrolled by a camera that keeps the player centred
   - Defeated enemies leave the map
   ============================================================ */

'use strict';

// ── 1. Constants ───────────────────────────────────────────────

/* Map size vs camera window. The board is 27x21 = 567 cells, just under 4x the
   old 13x11 = 143, and the camera still shows exactly 13x11 so cells keep the
   size they had. Both dimensions must stay ODD: the pillar grid is "even row
   AND even column", so an even dimension would put a row of pillars flush
   against the border and wall off the lane that runs along that edge. */
const BOMB_ROWS = 21;
const BOMB_COLS = 27;
const VIEW_ROWS = 11;
const VIEW_COLS = 13;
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

/* Timed items. The dash deliberately beats MIN_MOVE_COOLDOWN_MS so "tốc độ tối
   đa" really is faster than a fully stacked 👟, and the sprite's glide is driven
   off the same number (--bomb-move-ms) so it can never trail behind the moves. */
const DASH_DURATION_MS = 10000;
const DASH_COOLDOWN_MS = 50;
const STUN_DURATION_MS = 2000;

/* The D-pad repeats faster than any move cooldown on purpose: moveBombPlayer()
   is the single throttle, so a repeat slower than the cooldown would silently
   cap the speed items. The extra calls just no-op. */
const DPAD_REPEAT_MS = 50;

const ENEMY_BOMB_COOLDOWN = 4;      // ticks before enemy can try again
/* Enemies pick items up too, but with their own caps. Blast radius stops at 2
   because an enemy needs radius+1 steps to clear its own blast and only gets
   BOMB_FUSE_MS / ENEMY_TICK_MS = 4 steps before it goes off: radius 2 leaves a
   spare step for the maze changing mid-fuse, radius 3 leaves none. Measured —
   at radius 3 the enemies killed themselves 1-3 per match instead of 0-1. */
const ENEMY_MAX_BLAST_RADIUS = 2;
const ENEMY_MAX_BOMBS        = 3;
const ENEMY_SPEED_STEP       = 0.25;  // extra steps per tick per 👟 picked up
const ENEMY_ITEM_RANGE       = 6;     // how far an enemy will detour for an item

// Enemy AI tuning
const ENEMY_SIGHT_RANGE    = 7;    // clear line-of-sight distance used for aiming
const ENEMY_CHASE_RANGE    = 8;    // Manhattan distance within which an enemy hunts
const ENEMY_CHASE_CHANCE   = 0.8;  // chance per tick to path toward the player
const ENEMY_BOMB_CHANCE_AIMED = 0.8;  // player lined up and in bomb range
const ENEMY_BOMB_CHANCE_DIG   = 0.22; // next to a soft block, nothing better to do
/* Items, with their spawn weights. `bad: true` marks a trap: it is the one item
   the enemies deliberately path around, and the only one that hurts to collect. */
const POWERUP_INFO = {
  radius: { glyph: '💥', label: 'Tầm nổ',       weight: 26 },
  bombs:  { glyph: '🧨', label: 'Số bom',       weight: 26 },
  speed:  { glyph: '👟', label: 'Tốc độ',       weight: 20 },
  dash:   { glyph: '⚡', label: 'Tăng tốc 10s', weight: 14 },
  stun:   { glyph: '💫', label: 'Choáng',       weight: 14, bad: true },
};
const POWERUP_TYPES = Object.keys(POWERUP_INFO);
const POWERUP_WEIGHT_TOTAL = POWERUP_TYPES.reduce((sum, t) => sum + POWERUP_INFO[t].weight, 0);

/* Spawn points, player first. Every one sits on odd/odd so it is never a pillar
   and always has open neighbours. Four corners plus three along the middle
   column: on a map this size, four corner spawns alone leave the player walking
   for a minute before meeting anything. */
/* `| 1` forces odd. At 27x21 these land on 9 and 13 anyway, but the midpoint of
   an odd dimension is only odd for some sizes (floor(25/2) = 12), and a spawn
   point on an even/even cell IS a pillar — an enemy sealed inside a wall can
   never be killed, so the match becomes unwinnable. */
const _MID_R = (Math.floor(BOMB_ROWS / 2) - 1) | 1;   // 9
const _MID_C = Math.floor(BOMB_COLS / 2) | 1;         // 13
const BOMB_SPAWN_POINTS = [
  { r: 1, c: 1 },                                   // player
  { r: 1, c: BOMB_COLS - 2 },
  { r: BOMB_ROWS - 2, c: 1 },
  { r: BOMB_ROWS - 2, c: BOMB_COLS - 2 },
  { r: 1, c: _MID_C },
  { r: BOMB_ROWS - 2, c: _MID_C },
  { r: _MID_R, c: _MID_C },
];
/* Six enemies on ~4x the area — half the old density, because these enemies
   hunt and bomb rather than wander, and the camera only shows a quarter of the
   map at a time. One constant to turn up if matches feel empty. */
const ENEMY_COUNT = Math.min(6, BOMB_SPAWN_POINTS.length - 1);
const BOMB_DIRECTIONS = [
  { dr: -1, dc: 0 }, { dr: 1, dc: 0 },
  { dr: 0, dc: -1 }, { dr: 0, dc: 1 },
];

// ── 1c. Bomb SVG markup ───────────────────────────────────────────
/* viewBox "0 -2 20 22" gives 2 units of headroom above y=0 so the fuse flame (cy=0.8 r=1.8) renders fully */
const PLAYER_BOMB_SVG = `<svg viewBox="0 -2 20 22" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M13.5,5.5 C15,3.5 16.5,2 16,0.5" stroke="#f0c000" stroke-width="1.6" stroke-linecap="round"/><circle cx="16.2" cy="0.8" r="1.8" fill="#ff7700"/><circle cx="16.2" cy="0.8" r=".8" fill="#ffcc00"/><circle cx="10" cy="12" r="6.5" fill="#1c1c1c"/><ellipse cx="8" cy="9.5" rx="2.2" ry="1.4" fill="rgba(255,255,255,0.12)"/></svg>`;
const ENEMY_BOMB_SVG  = `<svg viewBox="0 -2 20 22" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M13.5,5.5 C15,3.5 16.5,2 16,0.5" stroke="#ff5500" stroke-width="1.6" stroke-linecap="round"/><circle cx="16.2" cy="0.8" r="1.8" fill="#ff9900"/><circle cx="16.2" cy="0.8" r=".8" fill="#ffcc00"/><circle cx="10" cy="12" r="6.5" fill="#6b0000"/><ellipse cx="8" cy="9.5" rx="2.2" ry="1.4" fill="rgba(255,100,0,0.2)"/></svg>`;

// ── 1b. Map Configs ────────────────────────────────────────────

/* Both layouts are derived from the map size rather than hardcoded cell
   numbers: they were drawn for the old 13x11 board and would otherwise sit as a
   small blob in one corner of the 27x21 one. Each now leaves gates, so neither
   can seal a region off — anything walled in (a spawn point, or a power-up from
   a soft block nobody can reach) would be lost for the whole match. */
const _MAP_MID_R = (BOMB_ROWS - 1) / 2;   // 10 — whole numbers because both
const _MAP_MID_C = (BOMB_COLS - 1) / 2;   // 13 — dimensions are odd

const _FORTRESS_WALLS = (() => {
  const w = [];
  const r0 = _MAP_MID_R - 4, r1 = _MAP_MID_R + 4;
  const c0 = _MAP_MID_C - 6, c1 = _MAP_MID_C + 6;
  for (let c = c0; c <= c1; c++) {
    if (c === _MAP_MID_C) continue;              // north + south gate
    w.push({ r: r0, c }); w.push({ r: r1, c });
  }
  /* The side gates sit one row ABOVE centre because _MAP_MID_R is even, and an
     even row is a pillar row — a gate there opens onto pillars on both sides
     and seals itself shut. (Measured: it left 2 dead cells on the Pháo Đài map.)
     The north/south gates are fine on _MAP_MID_C, which is odd. */
  const gateR = _MAP_MID_R - 1;
  for (let r = r0 + 1; r < r1; r++) {
    if (r === gateR) continue;                   // west + east gate
    w.push({ r, c: c0 }); w.push({ r, c: c1 });
  }
  return w;
})();
const _CROSS_WALLS = (() => {
  const w = [];
  // every 5th cell left open, so the four quadrants stay connected
  for (let c = 2; c <= BOMB_COLS - 3; c++) {
    if (c !== _MAP_MID_C && c % 5 !== 0) w.push({ r: _MAP_MID_R, c });
  }
  for (let r = 2; r <= BOMB_ROWS - 3; r++) {
    if (r !== _MAP_MID_R && r % 5 !== 0) w.push({ r, c: _MAP_MID_C });
  }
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
let bombCellCache   = [];   // last class+glyph written per cell — see renderBombBoard
let currentMapIdx   = -1;
/* Bumped by every resetBombGame(). Timers that capture a specific enemy object
   check it before firing, so a step queued in the last half-second of a match
   can't move a dead enemy around — or eat an item — on the next board. */
let bombGeneration  = 0;

// Sprite layer state
let bombSpriteLayer   = null;
let bombPlayerSprite  = null;
let bombEnemySprites  = [];
let bombPlayerFacing  = 'right';
let bombWalkStopTimer = null;

// DOM refs
let bombBoardEl        = null;
let bombBoardWrapEl    = null;
let bombCameraEl       = null;   // the panned layer: board + sprites move together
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
  BOMB_SPAWN_POINTS.forEach(({ r, c }) => {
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
  /* Chibi bomber: big helmeted head (reads at ~22px), white suit, booted legs.
     Draw order is back-to-front: shadow → legs → arms → torso → head, so the
     head overlaps the shoulders the way a chibi silhouette should.
     Limb pivots must stay at the CSS transform-origin values in game-bomb.css §4a:
     arm-l 7,11 · arm-r 13,11 · leg-l 8.5,16 · leg-r 11.5,16 */
  return `<svg viewBox="0 0 20 24" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">
    <ellipse cx="10" cy="23.1" rx="5" ry="1.1" fill="#000" opacity=".3"/>
    <g class="bomb-leg-l">
      <line x1="8.5" y1="16" x2="8.3" y2="20.9" stroke="#1f618d" stroke-width="3.2" stroke-linecap="round"/>
      <ellipse cx="7.9" cy="22" rx="2.1" ry="1.5" fill="#17202a"/>
    </g>
    <g class="bomb-leg-r">
      <line x1="11.5" y1="16" x2="11.7" y2="20.9" stroke="#1f618d" stroke-width="3.2" stroke-linecap="round"/>
      <ellipse cx="12.1" cy="22" rx="2.1" ry="1.5" fill="#17202a"/>
    </g>
    <g class="bomb-arm-l">
      <line x1="7" y1="11" x2="4.6" y2="14.8" stroke="#2471a3" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="4.3" cy="15.4" r="1.35" fill="#fdebd0"/>
    </g>
    <g class="bomb-arm-r">
      <line x1="13" y1="11" x2="15.4" y2="14.8" stroke="#2471a3" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="15.7" cy="15.4" r="1.35" fill="#fdebd0"/>
    </g>
    <rect x="5.6" y="10.4" width="8.8" height="6.6" rx="2.8" fill="#f4f6f7"/>
    <rect x="5.2" y="14.6" width="9.6" height="2" rx="1" fill="#2471a3"/>
    <circle cx="10" cy="15.6" r=".85" fill="#f7dc6f"/>
    <circle cx="10" cy="7.1" r="5.2" fill="#fdebd0"/>
    <path d="M4.9,7 A5.1,5.1 0 0 1 15.1,7 Z" fill="#2471a3"/>
    <ellipse cx="7.7" cy="4.2" rx="1.7" ry=".95" transform="rotate(-24 7.7 4.2)" fill="#85c1e9" opacity=".5"/>
    <rect x="3.5" y="6.1" width="13" height="2" rx="1" fill="#1a5276"/>
    <ellipse cx="7.9" cy="9.1" rx="1.35" ry="1.7" fill="#17202a"/>
    <ellipse cx="12.1" cy="9.1" rx="1.35" ry="1.7" fill="#17202a"/>
    <circle cx="8.35" cy="8.5" r=".55" fill="#fff"/>
    <circle cx="12.55" cy="8.5" r=".55" fill="#fff"/>
    <ellipse cx="6.7" cy="9.9" rx="1" ry=".75" fill="#f1948a" opacity=".6"/>
    <ellipse cx="13.3" cy="9.9" rx="1" ry=".75" fill="#f1948a" opacity=".6"/>
    <path d="M9.1,11.2 Q10,12.1 10.9,11.2" stroke="#a93226" stroke-width=".7" fill="none" stroke-linecap="round"/>
  </svg>`;
}

/* Three enemies with deliberately different silhouettes so they stay
   distinguishable at ~22px: horned demon · antenna ghost · one-eyed slime.
   Each skin keeps the same pivots as game-bomb.css §4a:
   body 10,19 · leg-l 7,18.5 · leg-r 13,18.5 */
const ENEMY_SKINS = [
  {
    // 0 — red demon: horns, heavy brows, fangs
    body: '#e74c3c', dark: '#922b21', ink: '#4a1008',
    shape: `<ellipse cx="10" cy="11" rx="8" ry="8.3" fill="#e74c3c"/>
      <path d="M2.2,12.4 A8,8.3 0 0 0 17.8,12.4 Z" fill="#c0392b" opacity=".45"/>`,
    crown: `<path d="M5.5,3.6 C4.1,1 4.4,-1.3 5.9,-2 C6.1,0.3 7.2,2.1 8.4,3 Z" fill="#922b21"/>
      <path d="M14.5,3.6 C15.9,1 15.6,-1.3 14.1,-2 C13.9,0.3 12.8,2.1 11.6,3 Z" fill="#922b21"/>`,
    face: `<path d="M4.5,7.4 L8.2,8.9" stroke="#7b241c" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M15.5,7.4 L11.8,8.9" stroke="#7b241c" stroke-width="1.5" stroke-linecap="round"/>
      <ellipse cx="6.9" cy="11.4" rx="2.6" ry="2.9" fill="#fff"/>
      <ellipse cx="13.1" cy="11.4" rx="2.6" ry="2.9" fill="#fff"/>
      <circle cx="7.4" cy="11.8" r="1.45" fill="#17202a"/>
      <circle cx="13.6" cy="11.8" r="1.45" fill="#17202a"/>
      <circle cx="7.9" cy="11.2" r=".55" fill="#fff"/>
      <circle cx="14.1" cy="11.2" r=".55" fill="#fff"/>
      <path d="M6.9,15.4 L13.1,15.4 Q13.1,18.5 10,18.5 Q6.9,18.5 6.9,15.4 Z" fill="#4a1008"/>
      <polygon points="8,15.8 9.2,15.8 8.6,17.6" fill="#fff"/>
      <polygon points="10.8,15.8 12,15.8 11.4,17.6" fill="#fff"/>`,
  },
  {
    // 1 — purple ghost: glowing antennae, huge almond eyes, smirk
    body: '#a855f7', dark: '#7c3aed', ink: '#2d1b4e',
    shape: `<ellipse cx="10" cy="10.6" rx="7.5" ry="8.9" fill="#a855f7"/>
      <ellipse cx="10" cy="14.4" rx="7.1" ry="4.8" fill="#7c3aed" opacity=".4"/>`,
    crown: `<line x1="8" y1="2.6" x2="6.3" y2="-0.6" stroke="#7c3aed" stroke-width="1.3" stroke-linecap="round"/>
      <circle cx="6.2" cy="-1.1" r="1.6" fill="#d9b3ff"/>
      <circle cx="5.7" cy="-1.6" r=".55" fill="#fff"/>
      <line x1="12" y1="2.6" x2="13.7" y2="-0.6" stroke="#7c3aed" stroke-width="1.3" stroke-linecap="round"/>
      <circle cx="13.8" cy="-1.1" r="1.6" fill="#d9b3ff"/>
      <circle cx="13.3" cy="-1.6" r=".55" fill="#fff"/>`,
    face: `<ellipse cx="6.8" cy="10.6" rx="2.9" ry="3.4" fill="#fff"/>
      <ellipse cx="13.2" cy="10.6" rx="2.9" ry="3.4" fill="#fff"/>
      <ellipse cx="7.2" cy="11.1" rx="1.5" ry="1.85" fill="#2d1b4e"/>
      <ellipse cx="13.6" cy="11.1" rx="1.5" ry="1.85" fill="#2d1b4e"/>
      <circle cx="6.6" cy="10" r=".62" fill="#fff"/>
      <circle cx="13" cy="10" r=".62" fill="#fff"/>
      <path d="M7.3,16.2 Q8.6,15.1 10,16.2 Q11.4,17.3 12.7,16.2" stroke="#2d1b4e" stroke-width="1.05" fill="none" stroke-linecap="round"/>`,
  },
  {
    // 2 — teal slime: tall blob, single big eye, drip on top
    body: '#1abc9c', dark: '#0e9f7e', ink: '#0b3b33',
    shape: `<path d="M10,1.8 C15.5,1.8 18,6.2 18,11.5 C18,16.7 14.6,19.6 10,19.6 C5.4,19.6 2,16.7 2,11.5 C2,6.2 4.5,1.8 10,1.8 Z" fill="#1abc9c"/>
      <path d="M2.3,13.6 C3.4,17.4 6.4,19.6 10,19.6 C13.6,19.6 16.6,17.4 17.7,13.6 Z" fill="#0e9f7e" opacity=".42"/>`,
    crown: `<line x1="10" y1="2.4" x2="10" y2="0.2" stroke="#1abc9c" stroke-width="1.2" stroke-linecap="round"/>
      <circle cx="10" cy="-0.9" r="1.6" fill="#76e8cf"/>
      <circle cx="9.5" cy="-1.4" r=".55" fill="#fff"/>
      <ellipse cx="6.6" cy="5.4" rx="2.1" ry="1.3" fill="#fff" opacity=".3"/>`,
    face: `<circle cx="10" cy="10.6" r="4.5" fill="#fff"/>
      <circle cx="10.3" cy="11" r="2.35" fill="#0b3b33"/>
      <circle cx="9.3" cy="9.8" r=".95" fill="#fff"/>
      <circle cx="11.4" cy="12.2" r=".42" fill="#fff" opacity=".8"/>
      <path d="M6.9,16.6 Q10,19.2 13.1,16.6" stroke="#0b3b33" stroke-width="1.15" fill="none" stroke-linecap="round"/>`,
  },
];

function getEnemySpriteSVG(id) {
  const s = ENEMY_SKINS[id % ENEMY_SKINS.length];
  /* viewBox "0 -3 20 27" gives 3 units above y=0 so antennae/horns render fully */
  return `<svg viewBox="0 -3 20 27" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">
    <ellipse cx="10" cy="23.4" rx="5.2" ry="1.1" fill="#000" opacity=".28"/>
    <g class="bomb-leg-l">
      <line x1="7" y1="18.5" x2="6.7" y2="22.3" stroke="${s.dark}" stroke-width="2.9" stroke-linecap="round"/>
      <ellipse cx="6.3" cy="23.1" rx="1.9" ry="1.2" fill="${s.ink}"/>
    </g>
    <g class="bomb-leg-r">
      <line x1="13" y1="18.5" x2="13.3" y2="22.3" stroke="${s.dark}" stroke-width="2.9" stroke-linecap="round"/>
      <ellipse cx="13.7" cy="23.1" rx="1.9" ry="1.2" fill="${s.ink}"/>
    </g>
    <g class="bomb-body">
      ${s.crown}
      ${s.shape}
      ${s.face}
    </g>
  </svg>`;
}

// ── 6. Sprite Layer ──────────────────────────────────────────────

function createSpriteLayer() {
  bombSpriteLayer?.remove();
  bombSpriteLayer = document.createElement('div');
  bombSpriteLayer.className = 'bomb-sprite-layer';
  // Inside the camera, not the viewport: sprites are placed in MAP coordinates
  // and have to be panned by exactly the same transform as the terrain
  bombCameraEl.appendChild(bombSpriteLayer);

  bombPlayerSprite = document.createElement('div');
  bombPlayerSprite.className = 'bomb-sprite bomb-sprite--player';
  bombPlayerSprite.innerHTML = getPlayerSpriteSVG();
  bombSpriteLayer.appendChild(bombPlayerSprite);

  bombEnemySprites = Array.from({ length: ENEMY_COUNT }, (_, id) => {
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
      // A defeated enemy leaves the map entirely. `hidden` alone was not enough:
      // .bomb-sprite sets display:flex, which beats the browser's own
      // [hidden]{display:none}, so dead enemies used to freeze in place and stay
      // on screen. game-bomb.css now carries an explicit .bomb-sprite[hidden].
      sp.hidden = true;
    }
  });
  applySpriteEffects();
  updateCamera();
}

/* Pans the camera so the player sits dead centre, stopping at the map edges
   rather than showing blank space beyond them. translate() is a fraction of the
   CAMERA's own size, and the camera is exactly BOMB_COLS x BOMB_ROWS cells, so
   one cell is 1/BOMB_COLS of it — the same unit placeSpriteAt() uses. */
function updateCamera() {
  if (!bombCameraEl || !bombPlayer) return;
  const travelX = 1 - VIEW_COLS / BOMB_COLS;   // how far the camera may pan
  const travelY = 1 - VIEW_ROWS / BOMB_ROWS;
  const wantX = (bombPlayer.c + 0.5 - VIEW_COLS / 2) / BOMB_COLS;
  const wantY = (bombPlayer.r + 0.5 - VIEW_ROWS / 2) / BOMB_ROWS;
  const x = Math.min(Math.max(wantX, 0), travelX);
  const y = Math.min(Math.max(wantY, 0), travelY);
  bombCameraEl.style.transform = `translate(${(-x * 100).toFixed(3)}%, ${(-y * 100).toFixed(3)}%)`;
}

/* Mirrors the live timed effects onto the sprite elements. It reads the same
   timestamps the gameplay checks read, so it can be called from anywhere — a
   render, a tick, an effect expiring — without tracking what changed. */
function applySpriteEffects() {
  if (!bombPlayerSprite || !bombPlayer) return;
  const now = performance.now();
  const sync = (el, actor) => {
    if (!el) return;
    const stunned = actor.stunUntil > now;
    el.classList.toggle('bomb-sprite--stunned', stunned);
    el.classList.toggle('bomb-sprite--dashing', !stunned && actor.dashUntil > now);
  };
  sync(bombPlayerSprite, bombPlayer);
  bombEnemies.forEach((enemy, i) => sync(bombEnemySprites[i], enemy));
}

function triggerPlayerWalk(dc) {
  if (dc < 0) bombPlayerFacing = 'left';
  else if (dc > 0) bombPlayerFacing = 'right';
  bombPlayerSprite.classList.toggle('bomb-sprite--facing-left', bombPlayerFacing === 'left');
  /* Glide no slower than the moves themselves, or the sprite lags the player.
     The camera gets the same duration under its own name: the two must move in
     lockstep to hold the player still at centre, but --bomb-move-ms has to stay
     off the camera element, or the enemy sprites inside it would inherit the
     player's dash speed and start snapping between cells. */
  const moveMs = `${playerMoveCooldownMs()}ms`;
  bombPlayerSprite.style.setProperty('--bomb-move-ms', moveMs);
  bombCameraEl?.style.setProperty('--bomb-cam-ms', moveMs);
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
  bombCellCache = [];
  /* Every size the CSS needs comes from these four constants, set once on the
     outermost element so the window's aspect-ratio, the camera's size, the grid
     and the sprites all read the same numbers by inheritance. The CSS keeps
     fallbacks so the board still renders if this never runs. */
  bombBoardWrapEl.style.setProperty('--bomb-cols', String(BOMB_COLS));
  bombBoardWrapEl.style.setProperty('--bomb-rows', String(BOMB_ROWS));
  bombBoardWrapEl.style.setProperty('--view-cols', String(VIEW_COLS));
  bombBoardWrapEl.style.setProperty('--view-rows', String(VIEW_ROWS));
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
    bombCellCache.push(new Array(BOMB_COLS).fill(''));
  }
  bombBoardEl.appendChild(fragment);
}

/* 567 cells now, redrawn on every player move and every enemy tick — at dash
   speed that is ~20 passes a second. Two things keep it cheap: bombs and blast
   cells are hashed once per pass instead of scanned per cell, and a cell only
   touches the DOM when its own class or glyph actually changed, which in
   practice is a handful of the 567. */
function renderBombBoard() {
  const blastSet = new Set();
  bombBlastCells.forEach(({ r, c }) => blastSet.add(`${r},${c}`));
  const bombMap = new Map();
  bombActiveBombs.forEach(b => bombMap.set(`${b.r},${b.c}`, b));

  for (let r = 0; r < BOMB_ROWS; r++) {
    for (let c = 0; c < BOMB_COLS; c++) {
      const key = `${r},${c}`;
      let cls   = `bomb-cell bomb-cell--${bombGrid[r][c]}`;
      let glyph = '';

      const puType = bombPowerUps[key];
      if (puType) {
        cls += ' bomb-cell--powerup';
        // A 💫 at 12px reads as just another sparkle, so the cell carries the
        // warning: without it the trap is indistinguishable from a reward
        if (POWERUP_INFO[puType].bad) cls += ' bomb-cell--trap';
        glyph = POWERUP_INFO[puType].glyph;
      }

      const bomb = bombMap.get(key);
      if (bomb) {
        cls  += ' bomb-cell--bomb';
        glyph = bomb.fromEnemy ? ENEMY_BOMB_SVG : PLAYER_BOMB_SVG;
      }

      if (blastSet.has(key)) {
        cls  += ' bomb-cell--blast';
        glyph = '';
      }

      const stamp = `${cls}|${glyph}`;
      if (bombCellCache[r][c] === stamp) continue;
      bombCellCache[r][c] = stamp;
      bombCellEls[r][c].className = cls;
      bombCellEls[r][c].innerHTML = glyph;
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
    /* This readout replaces the old pickup toasts, so it has to carry the timed
       items as well as the permanent ones — it is now the only feedback a
       player gets for stepping on an item. */
    const now = performance.now();
    const parts = [];
    if (bombPlayer.blastRadius > 1) parts.push(`💥×${bombPlayer.blastRadius}`);
    if (bombPlayer.maxBombs > 1)    parts.push(`🧨×${bombPlayer.maxBombs}`);
    if (bombPlayer.speedLevel > 0)  parts.push(`👟×${bombPlayer.speedLevel}`);
    if (bombPlayer.stunUntil > now) parts.push('💫 choáng');
    else if (bombPlayer.dashUntil > now) parts.push(`⚡${Math.ceil((bombPlayer.dashUntil - now) / 1000)}s`);
    bombPowerEl.textContent = parts.length ? parts.join(' ') : '–';
  }
  if (bombMapNameEl) {
    const m = MAP_CONFIGS[currentMapIdx];
    bombMapNameEl.textContent = m.emoji + ' ' + m.name;
  }
}

// ── 8. Player Actions ────────────────────────────────────────────

/* Single source of truth for how fast the player may step — the ⚡ dash
   overrides the 👟 stack for as long as it lasts. Derived rather than stored so
   an expiring dash can never leave a stale cooldown behind. */
function playerMoveCooldownMs() {
  if (bombPlayer.dashUntil > performance.now()) return DASH_COOLDOWN_MS;
  return Math.max(MOVE_COOLDOWN_MS - bombPlayer.speedLevel * SPEED_STEP_MS, MIN_MOVE_COOLDOWN_MS);
}

function moveBombPlayer(dr, dc) {
  if (bombGameState !== 'playing' || bombPlayer.respawning) return;
  const now = performance.now();
  if (bombPlayer.stunUntil > now) return;   // 💫 — choáng: mất điều khiển
  if (now - bombPlayer.lastMoveAt < playerMoveCooldownMs()) return;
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
  if (bombPlayer.stunUntil > performance.now()) return;   // 💫 — choáng
  // Count only the player's own bombs — bombActiveBombs is shared with the
  // enemies, and counting theirs would lock the player out of bombing
  if (bombActiveBombs.filter(b => !b.fromEnemy).length >= bombPlayer.maxBombs) return;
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

function randomPowerUpType() {
  let roll = Math.random() * POWERUP_WEIGHT_TOTAL;
  for (const type of POWERUP_TYPES) {
    roll -= POWERUP_INFO[type].weight;
    if (roll < 0) return type;
  }
  return POWERUP_TYPES[0];   // only reachable through float drift
}

function maybeSpawnPowerUp(r, c) {
  if (Math.random() >= POWERUP_SPAWN_CHANCE) return;
  bombPowerUps[`${r},${c}`] = randomPowerUpType();
}

/* Takes the item off the board and returns its type, or null if there was none.
   The player and the enemies share this half and differ only in what the item
   then does to them. */
function takePowerUpAt(r, c) {
  const key = `${r},${c}`;
  const type = bombPowerUps[key];
  if (!type) return null;
  delete bombPowerUps[key];
  return type;
}

/* Timestamps, not countdowns: expiry is checked at the moment of use, so a
   stalled tick or a backgrounded tab can't leave an effect stuck on. The timer
   exists only to refresh the HUD and sprite when the effect lapses, and a stale
   one is harmless because both re-read the timestamp. */
function startTimedEffect(actor, field, durationMs) {
  actor[field] = performance.now() + durationMs;
  setTimeout(() => {
    if (bombGameState !== 'playing') return;
    updateBombHud();
    applySpriteEffects();
  }, durationMs + 20);
}

/* No toast on pickup (requested 2026-12-12): one popped up for every item, over
   the board, exactly when the player needed to see it. The HUD's "Sức mạnh"
   readout carries all five items instead. */
function collectPowerUpAt(r, c) {
  const type = takePowerUpAt(r, c);
  if (!type) return;
  if      (type === 'radius') bombPlayer.blastRadius = Math.min(bombPlayer.blastRadius + 1, POWERUP_MAX_RADIUS);
  else if (type === 'bombs')  bombPlayer.maxBombs    = Math.min(bombPlayer.maxBombs + 1, POWERUP_MAX_BOMBS);
  else if (type === 'speed')  bombPlayer.speedLevel  = Math.min(bombPlayer.speedLevel + 1, POWERUP_MAX_SPEED_LEVEL);
  else if (type === 'dash')   startTimedEffect(bombPlayer, 'dashUntil', DASH_DURATION_MS);
  else if (type === 'stun')   startTimedEffect(bombPlayer, 'stunUntil', STUN_DURATION_MS);
  updateBombHud();
}

/* Same five items, enemy caps. Without this the player ends a long match fully
   stacked against radius-1 enemies, which is the other half of "the enemies
   aren't smart" — they were ignoring free upgrades they walked right over. */
function collectPowerUpForEnemy(enemy, r, c) {
  const type = takePowerUpAt(r, c);
  if (!type) return;
  if      (type === 'radius') enemy.blastRadius = Math.min(enemy.blastRadius + 1, ENEMY_MAX_BLAST_RADIUS);
  else if (type === 'bombs')  enemy.maxBombs    = Math.min(enemy.maxBombs + 1, ENEMY_MAX_BOMBS);
  else if (type === 'speed')  enemy.speedLevel  = Math.min(enemy.speedLevel + 1, POWERUP_MAX_SPEED_LEVEL);
  else if (type === 'dash')   startTimedEffect(enemy, 'dashUntil', DASH_DURATION_MS);
  else if (type === 'stun')   startTimedEffect(enemy, 'stunUntil', STUN_DURATION_MS);
}

function damageBombPlayer() {
  bombPlayer.lives--;
  bombPlayer.visible = false;
  bombPlayer.respawning = true;
  if (bombPlayer.lives <= 0) { endBombGame('lost'); return; }
  setTimeout(() => {
    if (bombGameState !== 'playing') return;
    bombPlayer.r = BOMB_SPAWN_POINTS[0].r;
    bombPlayer.c = BOMB_SPAWN_POINTS[0].c;
    bombPlayer.visible = true;
    bombPlayer.respawning = false;
    // Dying on a 💫 shouldn't respawn you still choáng, nor eat the rest of a ⚡
    bombPlayer.stunUntil = 0;
    bombPlayer.dashUntil = 0;
    updateBombHud();
    renderBombBoard();
  }, RESPAWN_DELAY_MS);
}

function killBombEnemy(enemy) {
  enemy.alive = false;
  if (bombEnemies.every(e => !e.alive)) endBombGame('won');
}

// ── 9. Enemy AI — danger map ────────────────────────────────────
// Cells are keyed "r,c" in a Set so lookups stay O(1) inside the BFS below.

/* Mirrors explodeBomb()'s tile walk so the AI's idea of a blast matches the
   real one exactly: stop at a wall, include (then stop at) a soft block.
   Soft blocks listed in `doomed` are walked straight through — see below. */
function addBombTilesTo(set, br, bc, radius, doomed) {
  set.add(`${br},${bc}`);
  BOMB_DIRECTIONS.forEach(({ dr, dc }) => {
    for (let step = 1; step <= radius; step++) {
      const nr = br + dr * step, nc = bc + dc * step;
      if (nr < 0 || nr >= BOMB_ROWS || nc < 0 || nc >= BOMB_COLS) break;
      if (bombGrid[nr][nc] === 'wall') break;
      const key = `${nr},${nc}`;
      set.add(key);
      if (bombGrid[nr][nc] === 'soft' && !(doomed && doomed.has(key))) break;
    }
  });
}

/* Soft blocks a live bomb is already going to clear. A blast stops at a soft
   block, so a cell tucked behind one looks perfectly safe — right up until
   another bomb removes the block and the blast comes straight through. Marking
   only the doomed blocks as see-through keeps "hide behind a block" working
   while closing the case that was killing enemies with no warning at all
   (measured: 5 of 13 enemy deaths before this check existed). */
function doomedSoftBlocks(exceptBomb) {
  const doomed = new Set();
  bombActiveBombs.forEach(b => {
    /* A bomb's OWN blast still stops at the block it clears — only another
       bomb's doing so opens the way through. Counting the bomb itself would
       flag the cells behind the block as dangerous from that same bomb. */
    if (b === exceptBomb) return;
    BOMB_DIRECTIONS.forEach(({ dr, dc }) => {
      for (let step = 1; step <= b.radius; step++) {
        const nr = b.r + dr * step, nc = b.c + dc * step;
        if (nr < 0 || nr >= BOMB_ROWS || nc < 0 || nc >= BOMB_COLS) break;
        if (bombGrid[nr][nc] === 'wall') break;
        if (bombGrid[nr][nc] === 'soft') { doomed.add(`${nr},${nc}`); break; }
      }
    });
  });
  return doomed;
}

function computeDangerSet() {
  const set = new Set();
  bombBlastCells.forEach(({ r, c }) => set.add(`${r},${c}`));
  bombActiveBombs.forEach(b => addBombTilesTo(set, b.r, b.c, b.radius, doomedSoftBlocks(b)));
  return set;
}

// ── 9a. Enemy AI — pathfinding ──────────────────────────────────

/* Breadth-first search from (sr,sc) over walkable cells, returning only the
   FIRST step of the shortest path to a cell satisfying isGoal — or null if
   unreachable. Cells in blockedSet can be entered as a goal but never passed
   through, which is what keeps an enemy from strolling into a live blast.
   Cells in avoidSet count as walls — neither goal nor waypoint. */
function bfsFirstStep(sr, sc, isGoal, blockedSet, avoidSet) {
  const startKey = `${sr},${sc}`;
  const prev = new Map();
  const seen = new Set([startKey]);
  const queue = [{ r: sr, c: sc }];
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const { dr, dc } of BOMB_DIRECTIONS) {
      const nr = cur.r + dr, nc = cur.c + dc;
      const key = `${nr},${nc}`;
      if (seen.has(key) || !isBombWalkable(nr, nc)) continue;
      // avoidSet behaves like a wall: not a goal, and not walked through
      if (avoidSet && avoidSet.has(key)) continue;
      seen.add(key);
      prev.set(key, `${cur.r},${cur.c}`);
      if (isGoal(nr, nc, key)) {
        let step = key;
        while (prev.get(step) !== startKey) step = prev.get(step);
        const [r, c] = step.split(',').map(Number);
        return { r, c };
      }
      if (blockedSet && blockedSet.has(key)) continue;
      queue.push({ r: nr, c: nc });
    }
  }
  return null;
}

/* Could the enemy still walk clear of its own blast before the fuse runs out?
   Without this check an enemy happily blows itself up. A radius-N blast takes
   N+1 steps to leave, so the depth has to track the enemy's own (pickup-grown)
   radius — a fixed 2 was only ever right while every enemy bomb was radius 1.
   ENEMY_MAX_BLAST_RADIUS keeps the needed depth inside the 4-tick fuse. */
function enemyHasEscapeRoute(enemy, danger, traps) {
  const hypothetical = new Set(danger);
  addBombTilesTo(hypothetical, enemy.r, enemy.c, enemy.blastRadius);
  const seen = new Set([`${enemy.r},${enemy.c}`]);
  let frontier = [{ r: enemy.r, c: enemy.c }];
  for (let depth = 1; depth <= enemy.blastRadius + 1; depth++) {
    const next = [];
    for (const cur of frontier) {
      for (const { dr, dc } of BOMB_DIRECTIONS) {
        const nr = cur.r + dr, nc = cur.c + dc;
        const key = `${nr},${nc}`;
        if (seen.has(key) || !isBombWalkable(nr, nc)) continue;
        /* A 💫 on the way out is not an escape: STUN_DURATION_MS is the whole
           fuse, so the enemy would still be standing there when it goes off. */
        if (traps && traps.has(key)) continue;
        seen.add(key);
        if (!hypothetical.has(key)) return true;
        next.push({ r: nr, c: nc });
      }
    }
    frontier = next;
  }
  return false;
}

// ── 9b. Enemy AI — targeting ────────────────────────────────────

function enemyHasLineOnPlayer(enemy) {
  if (!bombPlayer.visible) return false;
  const dr = bombPlayer.r - enemy.r, dc = bombPlayer.c - enemy.c;
  if (dr !== 0 && dc !== 0) return false;              // not aligned
  const dist = Math.abs(dr) + Math.abs(dc);
  if (dist === 0 || dist > ENEMY_SIGHT_RANGE) return false;
  const stepR = Math.sign(dr), stepC = Math.sign(dc);
  for (let k = 1; k < dist; k++) {
    if (bombGrid[enemy.r + stepR * k][enemy.c + stepC * k] !== 'floor') return false;
  }
  return true;
}

function enemyNextToSoftBlock(enemy) {
  return BOMB_DIRECTIONS.some(({ dr, dc }) => {
    const nr = enemy.r + dr, nc = enemy.c + dc;
    return bombGrid[nr]?.[nc] === 'soft';
  });
}

function cellHasOtherEnemy(enemy, r, c) {
  return bombEnemies.some(e => e !== enemy && e.alive && e.r === r && e.c === c);
}

function enemyOwnBombCount(enemy) {
  return bombActiveBombs.filter(b => b.fromEnemy && b.ownerId === enemy.id).length;
}

function isGoodPowerUpAt(key) {
  const type = bombPowerUps[key];
  return Boolean(type) && !POWERUP_INFO[type].bad;
}

/* Every cell holding a 💫 trap. Enemies treat these as walls while hunting,
   item-grabbing or wandering — "biết ăn các items" has to include knowing which
   one not to eat — but NOT while fleeing a blast, where a stun beats dying. */
function trapTileSet() {
  const set = new Set();
  Object.keys(bombPowerUps).forEach(key => {
    if (POWERUP_INFO[bombPowerUps[key]].bad) set.add(key);
  });
  return set;
}

/* First step toward the nearest good item in range. Runs only when the enemy
   has nothing better to do, so grabbing items never costs it a kill. */
function enemyItemStep(enemy, danger, avoid) {
  if (Object.keys(bombPowerUps).length === 0) return null;
  return bfsFirstStep(
    enemy.r, enemy.c,
    (r, c, key) => isGoodPowerUpAt(key) && !danger.has(key) &&
                   Math.abs(enemy.r - r) + Math.abs(enemy.c - c) <= ENEMY_ITEM_RANGE,
    danger, avoid
  );
}

/* allowDanger is only true when the enemy is ALREADY standing in a blast zone.
   Standing on a safe tile with nothing but blast zones around it, the right
   move is to hold still and wait the fuse out — walking into a blast to keep
   moving is exactly the behaviour that made the old AI look brainless. */
function randomEnemyStep(enemy, danger, allowDanger, avoid) {
  const walkable = BOMB_DIRECTIONS
    .map(({ dr, dc }) => ({ r: enemy.r + dr, c: enemy.c + dc }))
    .filter(({ r, c }) => isBombWalkable(r, c) && !cellHasOtherEnemy(enemy, r, c) &&
                          !(avoid && avoid.has(`${r},${c}`)));
  const safe = walkable.filter(({ r, c }) => !danger.has(`${r},${c}`));
  const pool = safe.length > 0 ? safe : (allowDanger ? walkable : []);
  if (pool.length === 0) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

// ── 9c. Enemy AI — tick ─────────────────────────────────────────

function placeEnemyBomb(enemy, sprite) {
  const bomb = {
    r: enemy.r, c: enemy.c, radius: enemy.blastRadius,
    fromEnemy: true, ownerId: enemy.id,
  };
  bombActiveBombs.push(bomb);
  if (sprite) triggerPlaceBomb(sprite);
  setTimeout(() => explodeBomb(bomb), BOMB_FUSE_MS);
  /* A 🧨 pickup shortens the wait as well as raising the cap: with a flat
     4-tick cooldown against a 4-tick fuse an enemy could never get a second
     bomb out, so the item would have done nothing for it at all. */
  enemy.bombCooldown = Math.max(ENEMY_BOMB_COOLDOWN - (enemy.maxBombs - 1), 1);
}

/* Bomb the player on sight, or dig through a soft block. Never while already
   standing in a blast, and never without an escape route. Returns true if a
   bomb went down, so the caller knows to refresh the danger map. */
function enemyAttackPhase(enemy, sprite, danger, traps) {
  if (danger.has(`${enemy.r},${enemy.c}`)) return false;
  if (enemy.bombCooldown > 0) return false;
  if (enemyOwnBombCount(enemy) >= enemy.maxBombs) return false;
  if (bombActiveBombs.some(b => b.r === enemy.r && b.c === enemy.c)) return false;

  const playerDist = bombPlayer.visible
    ? Math.abs(bombPlayer.r - enemy.r) + Math.abs(bombPlayer.c - enemy.c)
    : Infinity;
  // Only take the shot its own blast can actually reach — a bomb thrown one
  // tile short just burns the cooldown and forces a pointless retreat
  const aimed = playerDist <= enemy.blastRadius && enemyHasLineOnPlayer(enemy);
  const wantsBomb = aimed
    ? Math.random() < ENEMY_BOMB_CHANCE_AIMED
    : enemyNextToSoftBlock(enemy) && Math.random() < ENEMY_BOMB_CHANCE_DIG;
  if (!wantsBomb || !enemyHasEscapeRoute(enemy, danger, traps)) return false;
  placeEnemyBomb(enemy, sprite);
  return true;
}

/* One step of movement: flee a blast, else hold a cornered player, else hunt,
   else detour for an item, else wander. Returns true if the enemy moved.
   Split out of the tick so a ⚡/👟 enemy can run it more than once per tick. */
function enemyMoveOnce(enemy, sprite, danger, traps) {
  const playerKey = bombPlayer.visible ? `${bombPlayer.r},${bombPlayer.c}` : null;
  const inDangerNow = danger.has(`${enemy.r},${enemy.c}`);
  const playerDist = bombPlayer.visible
    ? Math.abs(bombPlayer.r - enemy.r) + Math.abs(bombPlayer.c - enemy.c)
    : Infinity;

  /* The player's tile is a wall as far as enemy pathing is concerned — not a
     destination AND not a waypoint. Without the waypoint half, a fleeing enemy
     routes straight through the player and ends its turn standing on top of
     them, since nothing in this game collides on contact. */
  const fleeAvoid = playerKey ? new Set([playerKey]) : null;
  // Everywhere else the 💫 traps are off limits too
  const avoid = new Set(traps);
  if (playerKey) avoid.add(playerKey);

  let step = null;
  if (inDangerNow) {
    /* Fleeing may have to cross danger, so nothing is blocked here — and it
       deliberately ignores enemy overlap, since survival beats tidiness.
       Two passes: a clean route first, a route over a 💫 only if there is no
       clean one. Being stunned inside the fuse window is a death sentence, so
       a one-pass flee that treated traps as free tiles cost real lives. */
    const isSafe = (r, c, key) => !danger.has(key);
    step = bfsFirstStep(enemy.r, enemy.c, isSafe, null, avoid)
        || bfsFirstStep(enemy.r, enemy.c, isSafe, null, fleeAvoid)
        || randomEnemyStep(enemy, danger, true, avoid)
        || randomEnemyStep(enemy, danger, true, fleeAvoid);
  } else if (playerDist === 1) {
    // Already cornered them: stand your ground so the bomb lands, instead of
    // wandering off the kill. (playerDist is Infinity while respawning.)
    return false;
  } else {
    if (playerDist <= ENEMY_CHASE_RANGE && Math.random() < ENEMY_CHASE_CHANCE) {
      /* Hunt to a tile NEXT TO the player, never onto them: nothing in this
         game damages on contact, so stepping onto the player would only stack
         the two sprites on one cell. Cornering and bombing is the real kill. */
      step = bfsFirstStep(
        enemy.r, enemy.c,
        (r, c, key) => Math.abs(bombPlayer.r - r) + Math.abs(bombPlayer.c - c) === 1 &&
                       !danger.has(key),
        danger, avoid
      );
    }
    if (!step) step = enemyItemStep(enemy, danger, avoid);
    if (step && cellHasOtherEnemy(enemy, step.r, step.c)) step = null;
    if (!step) step = randomEnemyStep(enemy, danger, false, avoid);
    /* Last resort, traps allowed: a 💫 never despawns on its own, so one
       dropped in a corridor would wall an enemy in for the rest of the match.
       Taking the stun and moving on beats standing still forever. */
    if (!step) step = randomEnemyStep(enemy, danger, false, fleeAvoid);
  }
  if (!step) return false;

  const dc = step.c - enemy.c;
  enemy.r = step.r;
  enemy.c = step.c;
  collectPowerUpForEnemy(enemy, step.r, step.c);
  if (dc !== 0 && sprite) sprite.classList.toggle('bomb-sprite--facing-left', dc < 0);
  if (sprite) triggerEnemyWalk(sprite);
  return true;
}

function bombEnemyTick() {
  if (bombGameState !== 'playing') return;
  const now = performance.now();
  let danger = computeDangerSet();
  const traps = trapTileSet();

  bombEnemies.forEach((enemy, i) => {
    if (!enemy.alive) return;
    if (enemy.stunUntil > now) return;   // 💫 — loses the whole turn
    const sprite = bombEnemySprites[i];
    if (enemy.bombCooldown > 0) enemy.bombCooldown--;

    if (enemyAttackPhase(enemy, sprite, danger, traps)) {
      danger = computeDangerSet();       // its own bomb now threatens it
    }

    /* Move budget: one step a tick, plus a fraction per 👟 and a whole extra
       step while ⚡ is up. The fraction carries over between ticks, so 👟×1
       means "an extra step every fourth tick" rather than nothing at all. */
    enemy.stepCarry += 1 + enemy.speedLevel * ENEMY_SPEED_STEP +
                       (enemy.dashUntil > now ? 1 : 0);
    const steps = Math.floor(enemy.stepCarry);
    enemy.stepCarry -= steps;

    if (steps > 0) enemyMoveOnce(enemy, sprite, danger, traps);
    /* Extra steps are spread across the tick instead of run back to back: two
       synchronous moves would read as a teleport, because the sprite's CSS
       glide only ever sees the final position. */
    const generation = bombGeneration;
    for (let extra = 1; extra < steps; extra++) {
      setTimeout(() => {
        if (bombGameState !== 'playing' || !enemy.alive) return;
        if (generation !== bombGeneration) return;   // board was reset meanwhile
        if (enemy.stunUntil > performance.now()) return;
        enemyMoveOnce(enemy, sprite, computeDangerSet(), trapTileSet());
        renderBombBoard();
      }, Math.round(extra * ENEMY_TICK_MS / steps));
    }
  });

  renderBombBoard();
  // Keeps the ⚡ countdown in the HUD moving without a second timer
  if (bombPlayer.dashUntil > now || bombPlayer.stunUntil > now) updateBombHud();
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
  bombGeneration++;
  currentMapIdx = (currentMapIdx + 1) % MAP_CONFIGS.length;
  const mapConfig = MAP_CONFIGS[currentMapIdx];

  if (bombBoardEl) bombBoardEl.className = `bomb-board bomb-board--map-${currentMapIdx}`;

  bombGrid = buildBombGrid(mapConfig);
  bombPlayer = {
    r: BOMB_SPAWN_POINTS[0].r, c: BOMB_SPAWN_POINTS[0].c,
    lives: 3, visible: true, respawning: false, lastMoveAt: 0,
    blastRadius: 1, maxBombs: 1, speedLevel: 0,
    dashUntil: 0, stunUntil: 0,
  };
  bombEnemies = BOMB_SPAWN_POINTS.slice(1, ENEMY_COUNT + 1).map((pos, i) => ({
    id: i, r: pos.r, c: pos.c, alive: true, bombCooldown: i * 2, // stagger start
    // Enemies start as weak as the player and grow by picking items up
    blastRadius: 1, maxBombs: 1, speedLevel: 0, stepCarry: 0,
    dashUntil: 0, stunUntil: 0,
  }));
  bombActiveBombs = [];
  bombBlastCells  = [];
  bombPowerUps    = {};
  bombGameState   = 'playing';
  bombPlayerFacing = 'right';

  // Reset sprite states
  const SPRITE_STATE_CLASSES = ['bomb-sprite--walking', 'bomb-sprite--facing-left',
                                'bomb-sprite--placing', 'bomb-sprite--dashing',
                                'bomb-sprite--stunned'];
  bombPlayerSprite?.classList.remove(...SPRITE_STATE_CLASSES);
  bombPlayerSprite?.style.removeProperty('--bomb-move-ms');
  bombCameraEl?.style.removeProperty('--bomb-cam-ms');
  bombEnemySprites.forEach(sp => sp?.classList.remove(...SPRITE_STATE_CLASSES));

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
    const start = () => { moveBombPlayer(dr, dc); holdId = setInterval(() => moveBombPlayer(dr, dc), DPAD_REPEAT_MS); };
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
  bombCameraEl       = document.querySelector('.bomb-camera');
  bombLivesEl        = document.getElementById('bomb-lives');
  bombEnemiesEl      = document.getElementById('bomb-enemies');
  bombPowerEl        = document.getElementById('bomb-power');
  bombMapNameEl      = document.getElementById('bomb-map-name');
  bombOverlayEl      = document.getElementById('bomb-overlay');
  bombOverlayIconEl  = document.getElementById('bomb-overlay-icon');
  bombOverlayTitleEl = document.getElementById('bomb-overlay-title');
  bombOverlayTextEl  = document.getElementById('bomb-overlay-text');

  if (!bombBoardEl || !bombBoardWrapEl || !bombCameraEl) {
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
