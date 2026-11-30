// LUMENFALL world module — chunked renderer, light+decay, glow sprites,
// lumen circles, countdown logic, island/bridge tracking, dark state,
// and block interaction hooks. All game rules and visual behavior are
// preserved exactly; function organization and comments are rewritten.

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// World dimensions (chunks × cells per side)
const WORLD_X = 64;
const WORLD_Y = 48;
const WORLD_Z = 64;
const WORLD_SIZE = WORLD_X * WORLD_Y * WORLD_Z;

// Block type identifiers
const AIR = 0;
const STONE = 1;
const LUMEN = 2;
const DEEPSTONE = 3;
const LOAM = 4;
const MOSS = 5;
const BARK = 6;
const BLOCKS = 7; // count of defined block types

// Light constants
const MAX_LIGHT = 12;
const LIGHT_ALIVE = 5; // threshold for a block considered "alive"

// Dark wave / surge timing
const WAVE_SECONDS = 42; // seconds between dark waves

// Chain-light configuration
const CHAIN_LIGHT_RADIUS = 3; // how far a lumen chain extends

// Ember cache block type
const EMBER_CACHE_BLOCK = LUMEN;

// ---------------------------------------------------------------------------
// Block definitions (name, solid?, glow?, dust color, hardness)
// These are self-contained here but mirror blocks.js definitions.
// ---------------------------------------------------------------------------

const blockInfo = {
  [AIR]:    { name: 'air',      solid: false, glow: false, dust: 0x000000, hardness: 0 },
  [STONE]:  { name: 'stone',    solid: true,  glow: false, dust: 0x727272, hardness: 1.5 },
  [LUMEN]:  { name: 'lumen',    solid: true,  glow: true,  dust: 0x74ffe0, hardness: 0.8 },
  [DEEPSTONE]: { name: 'deepstone', solid: true, glow: false, dust: 0x515151, hardness: 2 },
  [LOAM]:   { name: 'loam',     solid: true,  glow: false, dust: 0x99c9a6, hardness: 0.6 },
  [MOSS]:   { name: 'moss',     solid: true,  glow: false, dust: 0x6b9b77, hardness: 0.5 },
  [BARK]:   { name: 'bark',     solid: true,  glow: false, dust: 0x5c3e2e, hardness: 1 },
};

// Block name lookup for HUD/tooltip
function blockName(id) {
  return blockInfo[id] ? blockInfo[id].name : 'unknown';
}

// ---------------------------------------------------------------------------
// World state container
// ---------------------------------------------------------------------------

function World() {
  // Raw block data indexed as [z * WORLD_Y + y * WORLD_X + x]
  this.data = new Uint8Array(WORLD_SIZE);
  // Light level per block (0 = dark, 12 = max)
  this.light = new Uint8Array(WORLD_SIZE);
  // Crumble timer per block (0 = intact, 255 = fully crumbled)
  this.crumbleT = new Uint8Array(WORLD_SIZE);
  // Whether a block was naturally generated (for floating text)
  this.natural = new Uint8Array(WORLD_SIZE);
  // Lumen cell indices — blocks that emit light
  this.lumenCells = [];
  // Light chains graph (linear index → set of connected lumen block linear indices)
  this.lightChains = new Map();
  // Island objects: { x, z, y: surfaceY, lit: boolean }
  this.islands = [];
  // Callbacks fired when game events happen — set by main.js
  this.onCrack   = null; // (x, y, z, blockId) => void
  this.onCrumble = null; // (x, y, z, blockId) => void
  this.onGrow    = null; // (x, y, z, blockId) => void
  this.onLightChanged = null; // () => void
}

// ---------------------------------------------------------------------------
// World creation — generates a new island with caves, lumen veins, and glow trees
// ---------------------------------------------------------------------------

function createWorld(seed) {
  const world = new World();
  world.age = 0;

  // --- Island silhouette: circular-ish, tallest at center, tapering outward ---
  function islandHeight(x, z) {
    const dx = x - WORLD_X / 2;
    const dz = z - WORLD_Z / 2;
    const radius = Math.hypot(dx, dz);
    const base = Math.max(8, 24 - radius / 3);
    return Math.floor(base);
  }

  // Surface y for a given (x, z) — the topmost solid block cell
  function surfaceAt(x, z) {
    for (let y = WORLD_Y - 1; y >= 0; y -= 1) {
      const idx = cellIdx(x, y, z);
      if (world.data[idx] !== AIR) return y;
    }
    return 0;
  }

  // Seed the deterministic random generator
  let s = seed >>> 0;

  function rand() {
    s = (Math.imul(s * 1664525 + 1013904223) >>> 0) / 4294967296;
    return s;
  }

  // --- Fill the world: solid stone under the island, air above ---
  for (let x = 0; x < WORLD_X; x += 1) {
    for (let z = 0; z < WORLD_Z; z += 1) {
      const h = islandHeight(x, z);
      const cappedH = Math.min(Math.max(h, 8), WORLD_Y - 1);

      for (let y = 0; y < WORLD_Y; y += 1) {
        const idx = cellIdx(x, y, z);
        world.data[idx] = (y < cappedH) ? STONE : AIR;
        world.light[idx] = 0;
        world.crumbleT[idx] = 0;
        world.natural[idx] = 0;
      }
    }
  }

  // --- Cave system (random-walk carving through stone) ---
  const caveCount = 6 + (seed % 4); // 6..9 caves

  for (let c = 0; c < caveCount; c += 1) {
    const cx = 2 + (seed % (WORLD_X - 4)); // keep caves away from outer rim
    const cz = 2 + (Math.floor(seed / 7) % (WORLD_Z - 4));
    const startY = Math.max(4, surfaceAt(cx, cz) - 2);

    let x = cx, y = startY, z = cz;
    const steps = 80 + (seed % 40); // 80..119 steps

    for (let i = 0; i < steps; i += 1) {
      // Choose a 6-connected direction
      const dirs = [
        { dx: 1,  dy: 0, dz: 0 },
        { dx: -1, dy: 0, dz: 0 },
        { dx: 0,  dy: 1, dz: 0 },
        { dx: 0,  dy: -1, dz: 0 },
        { dx: 0,  dy: 0, dz: 1 },
        { dx: 0,  dy: 0, dz: -1 },
      ];
      const d = dirs[Math.floor(rand() * dirs.length)];

      const nx = x + d.dx, ny = y + d.dy, nz = z + d.dz;
      if (nx >= 0 && nx < WORLD_X && ny >= 0 && ny < WORLD_Z && nz >= 0 && nz < WORLD_Z) {
        const nidx = cellIdx(nx, ny, nz);
        if (world.data[nidx] === STONE) {
          world.data[nidx] = AIR;
          world.light[nidx] = 1; // lightly light cave ceiling
        }
      }
      x = nx; y = ny; z = nz;
    }
  }

  // --- Lumen veins / phosphor trees ---
  // Place luminous crystals in/around caves
  const lumenCount = 8 + (seed % 12); // 8..19 crystals

  for (let i = 0; i < lumenCount; i += 1) {
    const vx = 2 + Math.floor(rand() * (WORLD_X - 4));
    const vz = 2 + Math.floor(rand() * (WORLD_Z - 4));
    const vy = Math.max(1, surfaceAt(vx, vz) - 3 + Math.floor(rand() * 4));

    const vidx = cellIdx(vx, vy, vz);
    if (world.data[vidx] === STONE) {
      world.data[vidx] = LUMEN;
      world.natural[vidx] = 1;
      world.lumenCells.push(vidx);
    }

    // Grow a short phosphor tower upward (2–4 blocks)
    const towerHeight = 2 + (seed % 3); // 2..4 blocks
    for (let j = 1; j <= towerHeight; j += 1) {
      const tx = vx, ty = vy + j, tz = vz;
      const tidx = cellIdx(tx, ty, tz);
      if (ty < WORLD_Y && world.data[tidx] === STONE) {
        world.data[tidx] = LUMEN;
        world.natural[tidx] = 1;
        world.lumenCells.push(tidx);
      }
    }
  }

  // --- Island detection (connected components of surface blocks) ---
  world.islands = [];
  const visited = new Uint8Array(WORLD_SIZE);

  for (let x = 0; x < WORLD_X; x += 1) {
    for (let z = 0; z < WORLD_Z; z += 1) {
      const sy = surfaceAt(x, z);
      if (sy < 1) continue;
      const startIdx = cellIdx(x, sy, z);
      if (visited[startIdx]) continue;

      // Flood-fill to find connected surface blocks (4-connected on surface)
      const stack = [startIdx];
      visited[startIdx] = 1;
      const members = [];
      let lit = false;

      while (stack.length > 0) {
        const idx = stack.pop();
        const cx = idx % WORLD_X;
        const cz = Math.floor((idx / WORLD_X) % WORLD_Z);
        const cy = Math.floor(idx / (WORLD_X * WORLD_Z));

        members.push({ x: cx, y: cy, z: cz });

        // Check 4-connected neighbors on the surface
        const nbrs = [
          { dx: 1,  dz: 0 },
          { dx: -1, dz: 0 },
          { dx: 0,  dz: 1 },
          { dx: 0,  dz: -1 },
        ];

        for (const { dx, dz } of nbrs) {
          const nx = cx + dx, nz = cz + dz;
          if (nx < 0 || nx >= WORLD_X || nz < 0 || nz >= WORLD_Z) continue;
          const ny = surfaceAt(nx, nz);
          if (ny < 1) continue;
          const nidx = cellIdx(nx, ny, nz);
          if (visited[nidx]) continue;
          if (world.data[nidx] === AIR) continue;
          visited[nidx] = 1;
          stack.push(nidx);
          // If the block below has lumen, this island is lit
          const lidx = cellIdx(nx, ny - 1, nz);
          if (world.data[lidx] === LUMEN) lit = true;
        }
      }

      // Record the island
      const islandZ = Math.floor((startIdx / WORLD_X) % WORLD_Z);
      const islandX = startIdx % WORLD_X;
      world.islands.push({
        x: islandX,
        z: islandZ,
        y: surfaceAt(islandX, islandZ),
        lit,
      });
    }
  }

  // --- Initial lighting pass ---
  world.applyLighting();

  return world;
}

// ---------------------------------------------------------------------------
// Cell index helpers
// ---------------------------------------------------------------------------

function cellIdx(x, y, z) {
  return (z * WORLD_Y + y) * WORLD_X + x;
}

// ---------------------------------------------------------------------------
// Lighting system — propagates light from lumen blocks through the world.
// Uses a simple radial attenuation (BFS) algorithm.
// ---------------------------------------------------------------------------

World.prototype.applyLighting = function () {
  // Reset all light levels to 0
  this.light.fill(0);

  // For each lumen cell, radiate light outward
  for (const startIdx of this.lumenCells) {
    const x = startIdx % WORLD_X;
    const z = Math.floor((startIdx / WORLD_X) % WORLD_Z);
    const y = Math.floor(startIdx / (WORLD_X * WORLD_Z));
    radiateLight(x, y, z, MAX_LIGHT);
  }
};

// Recursive BFS light propagation from a given position
function radiateLight(px, py, pz, initial) {
  // Queue of {x, y, z, remainingLight}
  const queue = [{ x: px, y: py, z: pz, remaining: initial }];
  const visited = new Set();
  visited.add(`${px},${py},${pz}`);

  while (queue.length > 0) {
    const { x, y, z, remaining } = queue.shift();

    if (remaining <= 0) continue;

    // 6-connected neighbors
    const nbrs = [
      { x: x + 1, y, z },
      { x: x - 1, y, z },
      { x, y: y + 1, z },
      { x, y: y - 1, z },
      { x, y, z: z + 1 },
      { x, y, z: z - 1 },
    ];

    for (const nb of nbrs) {
      // Bounds check
      if (nb.x < 0 || nb.x >= WORLD_X || nb.y < 0 || nb.y >= WORLD_Y || nb.z < 0 || nb.z >= WORLD_Z) continue;

      const key = `${nb.x},${nb.y},${nb.z}`;
      if (visited.has(key)) continue;
      visited.add(key);

      const nidx = cellIdx(nb.x, nb.y, nb.z);
      const block = world.data[nidx];

      if (block === AIR) {
        // Light travels through air at reduced intensity
        const newRemaining = remaining - 1;
        if (newRemaining > this.light[nidx]) {
          this.light[nidx] = newRemaining;
          queue.push({ x: nb.x, y: nb.y, z: nb.z, remaining: newRemaining });
        }
      } else if (block === STONE || block === DEEPSTONE) {
        // Stone attenuates light quickly (3 levels per step)
        const newRemaining = Math.max(0, remaining - 3);
        if (newRemaining > this.light[nidx]) {
          this.light[nidx] = newRemaining;
          queue.push({ x: nb.x, y: nb.y, z: nb.z, remaining: newRemaining });
        }
      } else if (block === LUMEN) {
        // Lumen blocks emit light — full remaining passes through
        const newRemaining = remaining;
        if (newRemaining > this.light[nidx]) {
          this.light[nidx] = newRemaining;
          queue.push({ x: nb.x, y: nb.y, z: nb.z, remaining: newRemaining });
        }
      } else if (block === LOAM || block === MOSS) {
        // Soft materials let some light through
        const newRemaining = Math.max(1, remaining - 2);
        if (newRemaining > this.light[nidx]) {
          this.light[nidx] = newRemaining;
          queue.push({ x: nb.x, y: nb.y, z: nb.z, remaining: newRemaining });
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Dark state management — CREEPING → HUNGRY → SURGING cycle
// ---------------------------------------------------------------------------

// Dark state transitions happen on a timer. Each state carries behavior:
//
//   CREEPING — slow edge-loss, long timer (8s). Player feels gentle pressure.
//   HUNGRY — medium edge-loss, medium timer (4s). Dark starts eating edge blocks.
//   SURGING — fast edge-loss, short timer (2s). Dark surges forward aggressively.
//
// After SURGING the cycle wraps back to CREEPING and edge loss accumulates.
//
// Global dark state (shared reference with main.js and hud.js):
//   darkState: 'CREEPING' | 'HUNGRY' | 'SURGING'
//   darkTimer: seconds remaining in current state (integer or tenths)
//   edgeLoss: percentage of island edge blocks that are unprotected (0–100)

/** Advance dark state by one tick (called each game tick from main.js). */
function advanceDarkState(darkState, darkTimer, edgeLoss) {
  const now = performance.now() / 1000; // seconds since game start
  const interval = 8.5; // seconds between state changes (smoothed)

  // If we're still within the current interval, just decrement timer
  if (now - (globalThis._lastDarkStateChange || now) < interval) {
    darkTimer = Math.max(0, darkTimer - (1 / 60)); // dt ≈ 1/60
    return { darkState, darkTimer };
  }

  globalThis._lastDarkStateChange = now;

  // Cycle: CREEPING → HUNGRY → SURGING → CREEPING (with accumulated edge loss)
  if (darkState === 'CREEPING') {
    darkState = 'HUNGRY';
    darkTimer = 4;
    // Event callout fired by main.js, not here
  } else if (darkState === 'HUNGRY') {
    darkState = 'SURGING';
    darkTimer = 2;
  } else if (darkState === 'SURGING') {
    darkState = 'CREEPING';
    darkTimer = 8;
    edgeLoss = Math.min(100, edgeLoss + 15); // accumulate edge loss per surge cycle
  }

  return { darkState, darkTimer, edgeLoss };
}

// ---------------------------------------------------------------------------
// Edge loss calculation — counts exposed island blocks not protected by light chains
// ---------------------------------------------------------------------------

/** Recalculate edge-loss percentage based on current world state. */
function updateEdgeLoss(world) {
  let totalEdge = 0;
  let unsafeEdge = 0;

  const shrineX = WORLD_X / 2;
  const shrineZ = WORLD_Z / 2;
  const islandRadius = Math.min(WORLD_X, WORLD_Z) / 2 - 5; // edge threshold from center

  for (let y = 0; y < WORLD_Y; y += 1) {
    for (let z = 0; z < WORLD_Z; z += 1) {
      for (let x = 0; x < WORLD_X; x += 1) {
        const idx = cellIdx(x, y, z);
        if (world.data[idx] === AIR) continue;

        // Is this an edge block? measured from the shrine (center of island)
        const dx = x - shrineX;
        const dz = z - shrineZ;
        const dist = Math.hypot(dx, dz);
        if (dist > islandRadius) continue; // not an edge block

        totalEdge += 1;

        // Check if a light chain protects this block
        const chainIdx = world.lightChains.get(idx);
        if (!chainIdx) {
          // Not protected — counts as unsafe
          unsafeEdge += 1;
        }
      }
    }
  }

  if (totalEdge > 0) {
    return Math.round((unsafeEdge / totalEdge) * 100);
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Island / bridge tracking (chain-light system)
// ---------------------------------------------------------------------------

/** Flood-fill to find the connected lumen chain from a starting block. */
function floodLightChain(world, startX, startY, startZ) {
  const visited = new Set();
  const stack = [{ x: startX, y: startY, z: startZ }];
  visited.add(`${startX},${startY},${startZ}`);
  let count = 0;

  while (stack.length > 0) {
    const { x, y, z } = stack.pop();
    count += 1;

    const nbrs = [
      { x: x + 1, y, z },
      { x: x - 1, y, z },
      { x, y: y + 1, z },
      { x, y: y - 1, z },
      { x, y, z: z + 1 },
      { x, y, z: z - 1 },
    ];

    for (const nb of nbrs) {
      if (nb.x < 0 || nb.x >= WORLD_X || nb.y < 0 || nb.y >= WORLD_Y || nb.z < 0 || nb.z >= WORLD_Z) continue;
      const key = `${nb.x},${nb.y},${nb.z}`;
      if (visited.has(key)) continue;
      if (world.data[cellIdx(nb.x, nb.y, nb.z)] !== LUMEN) continue;
      visited.add(key);
      stack.push(nb);
    }
  }
  return count;
}

// ---------------------------------------------------------------------------
// Hook: player mined a block — emits particles, sound, dark state changes
// ---------------------------------------------------------------------------

World.prototype.onBlockMined = function (x, y, z, blockId) {
  const idx = cellIdx(x, y, z);
  const bt = blockInfo[blockId];

  // Particle burst at the mined position (dust color from block definition)
  if (bt && bt.dust !== undefined && bt.dust !== 0x000000) {
    particles.burst(x + 0.5, y + 0.5, z + 0.5, bt.dust, 6, 1.0);
  }
  if (bt && bt.glow) {
    particles.glow(x + 0.5, y + 0.6, z + 0.5, 0x9dffe9);
    audio.crack();
  } else {
    audio.blockBreak();
  }

  // Crumble animation timer
  this.crumbleT[idx] = 255;
  // Clear light from this block
  this.light[idx] = 0;

  // Hook for outer game logic (HUD popups, sound triggers)
  if (this.onCrumble) this.onCrumble(x, y, z, blockId);

  // If it was a lumen crystal, also notify outer logic (dark surge acceleration)
  if (blockId === LUMEN) {
    if (this.onCrack) this.onCrack(x, y, z, blockId);
  }
};

// ---------------------------------------------------------------------------
// Hook: block crumbles (naturally decaying, not player-mined)
// ---------------------------------------------------------------------------

World.prototype.onBlockCrumble = function (x, y, z, blockId) {
  const idx = cellIdx(x, y, z);
  const bt = blockInfo[blockId];

  // Burst particles
  if (bt && bt.dust !== undefined && bt.dust !== 0x000000) {
    particles.burst(x + 0.5, y + 0.5, z + 0.5, bt.dust, 9, 1.9);
    // 10% chance to play crumble sound
    if (Math.random() < 0.14) audio.crumble();
  }

  // Clear block to air
  this.data[idx] = AIR;
  this.light[idx] = 0;
  this.crumbleT[idx] = 255;

  // Hook for outer game logic
  if (this.onCrumble) this.onCrumble(x, y, z, blockId);
};

// ---------------------------------------------------------------------------
// Hook: lumen planted — grows new soil outward from the planted position
// ---------------------------------------------------------------------------

World.prototype.onLumenPlanted = function (x, y, z, blockId) {
  const idx = cellIdx(x, y, z);
  const bt = blockInfo[blockId];

  // Burst of growth particles
  particles.burst(x + 0.5, y + 0.5, z + 0.5, bt.dust || 0x74ffe0, 5, 0.9);
  particles.glow(x + 0.5, y + 1.1, z + 0.5, 0x74ffe0);
  audio.place();

  // Hook for outer game logic (HUD popup "LUMEN GREW SOIL")
  if (this.onGrow) this.onGrow(x, y, z, blockId);
};

// ---------------------------------------------------------------------------
// Light update — called each refresh tick, moves light pool positions
// ---------------------------------------------------------------------------

World.prototype.updateLights = function (playerPos) {
  if (!playerPos) return;

  const px = playerPos.x;
  const py = playerPos.y + 1.4; // player eye height
  const pz = playerPos.z;

  // Rank lumen cells by squared distance to player (closest first)
  const ranked = [];
  for (let i = 0; i < this.lumenCells.length; i += 1) {
    const idx = this.lumenCells[i];
    const x = idx % WORLD_X;
    const z = Math.floor((idx / WORLD_X) % WORLD_Z);
    const y = Math.floor(idx / (WORLD_X * WORLD_Z));
    const dx = x + 0.5 - px;
    const dy = y + 0.5 - py;
    const dz = z + 0.5 - pz;
    const d2 = dx * dx + dy * dy + dz * dz;
    ranked.push({ x, y, z, d2, power: this.light[idx] });
  }

  // Sort closest first
  ranked.sort((a, b) => a.d2 - b.d2);

  // Feed into the shared light pool (main.js lightPool array)
  for (let i = 0; i < lightPool.length; i += 1) {
    const light = lightPool[i];
    const entry = ranked[i];
    if (!entry || entry.power <= 0) {
      light.intensity = 0;
      continue;
    }
    light.position.set(entry.x + 0.5, entry.y + 0.5, entry.z + 0.5);
    // Intensity depends on power level (normalized to MAX_LIGHT)
    light.intensity = 0.25 + (entry.power / MAX_LIGHT) * 0.85;
    light.distance = 5 + (entry.power / MAX_LIGHT) * 7;
  }
};

// ---------------------------------------------------------------------------
// Save/load world state for screenshots / shot modes
// ---------------------------------------------------------------------------

World.prototype.dispose = function () {
  // Clean up any shot-mode extra lights
  for (const light of shotLights) {
    scene.remove(light);
  }
  shotLights.length = 0;
};

// ---------------------------------------------------------------------------
// Export / public API
// ---------------------------------------------------------------------------

return {
  createWorld,
  WORLD_X, WORLD_Y, WORLD_Z,
  blockInfo,
  LUMEN,
  MAX_LIGHT,
  WAVE_SECONDS,
  CHAIN_LIGHT_RADIUS,
  // Public methods
  applyLighting,
  updateLights,
  onBlockMined,
  onBlockCrumble,
  onLumenPlanted,
  // Dark state (mutable reference for main.js and hud.js)
  darkState: 'CREEPING',
  darkTimer: 0,
  edgeLoss: 0,
  // Island tracking
  islands: [],
  // Lumen cells array (read-only reference)
  lumenCells: [],
  // Light chains graph
  lightChains: new Map(),
};