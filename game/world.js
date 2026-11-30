// The island of LUMENFALL.
// LUMENFALL: seeded world generation, chunked renderer, light+decay, glow sprites
//
// One seeded world: a ragged floating rock, worm-carved caves hiding lumen veins, phosphor trees
// burning on the surface, and a flattened shrine where the player wakes. Generation is pure data
// and finishes before the first frame, so the same ?seed=N always produces the same island.
//
// This module also owns the chunked renderer. Every block is an instance; its colour comes from
// the light field, and its size and crack overlay come from its decay timer. The renderer knows
// nothing about the player, the HUD or the score — it is the stage, not the play.

import {
  AIR, MOSS, LOAM, STONE, DEEPSTONE, LUMEN, BARK, BLOCKS, MAX_LIGHT, LIGHT_ALIVE, isSolid,
  makeBlockTexture,
} from './blocks.js';

const THREE = window.THREE;

export const WORLD_X = 64;
export const WORLD_Y = 56;
export const WORLD_Z = 64;
export const CHUNK = 16;
export const CHUNKS_X = WORLD_X / CHUNK;
export const CHUNKS_Z = WORLD_Z / CHUNK;

const SX = WORLD_X;
const SY = WORLD_Y;
const SZ = WORLD_Z;
const PLANE = SX * SZ;
const VOLUME = PLANE * SY;
const TAU = Math.PI * 2;

/** Flat index of a cell. Every array in the game uses this order. */
export function blockIndex(x, y, z) {
  return (y * SZ + z) * SX + x;
}

// --------------------------------------------------------------- random / noise

function mulberry32(seed) {
  let a = seed | 0;
  return function random() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(x, z, seed) {
  let h = Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(seed, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function hash3(x, y, z) {
  let h = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

function smoothstep(edge0, edge1, value) {
  const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function valueNoise(x, z, seed) {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi, seed);
  const b = hash2(xi + 1, zi, seed);
  const c = hash2(xi, zi + 1, seed);
  const d = hash2(xi + 1, zi + 1, seed);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

function fbm(x, z, seed) {
  return valueNoise(x * 0.055, z * 0.055, seed) * 0.58
    + valueNoise(x * 0.115, z * 0.115, seed + 7) * 0.28
    + valueNoise(x * 0.24, z * 0.24, seed + 19) * 0.14;
}

// ------------------------------------------------------------------- textures

function makeGlowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
  gradient.addColorStop(0, 'rgba(232, 255, 249, 1)');
  gradient.addColorStop(0.16, 'rgba(150, 255, 233, 0.9)');
  gradient.addColorStop(0.42, 'rgba(70, 230, 199, 0.28)');
  gradient.addColorStop(0.72, 'rgba(30, 150, 130, 0.06)');
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 96, 96);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

function makeCrackTexture() {
  // A 16x16 pixel-art fracture so the mining overlay reads like the blocks it covers.
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d');
  const rng = mulberry32(0xc0ffee);
  ctx.clearRect(0, 0, 16, 16);

  for (let branch = 0; branch < 5; branch += 1) {
    let x = 8;
    let y = 8;
    let angle = rng() * TAU;
    const steps = 3 + Math.floor(rng() * 3);
    for (let step = 0; step < steps; step += 1) {
      angle += (rng() - 0.5) * 1.7;
      const nx = clamp(Math.round(x + Math.cos(angle) * (1 + rng() * 2)), 1, 14);
      const ny = clamp(Math.round(y + Math.sin(angle) * (1 + rng() * 2)), 1, 14);
      // A red-hot fracture: a block outside the light must read as doomed even in the dark.
      ctx.fillStyle = 'rgba(64, 3, 8, 0.95)';
      ctx.fillRect(nx, ny, 2, 2);
      ctx.fillStyle = 'rgba(255, 58, 58, 0.98)';
      ctx.fillRect(nx, ny, 1, 1);
      ctx.fillStyle = 'rgba(255, 176, 150, 0.85)';
      ctx.fillRect(nx, ny - 1, 1, 1);
      x = nx;
      y = ny;
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/**
 * One crystal shard: a six-sided bipyramid. Lumen never renders as a cube — it is a clutch of
 * these spikes growing out of the rock, so even a single block reads as a mineral formation.
 */
function makeCrystalGeometry() {
  const sides = 6;
  const ring = [];
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * TAU;
    ring.push([Math.cos(a) * 0.3, 0, Math.sin(a) * 0.3]);
  }
  const apex = [0, 0.78, 0];
  const base = [0, -0.52, 0];
  const positions = [];
  const push = (p) => positions.push(p[0], p[1], p[2]);
  for (let i = 0; i < sides; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % sides];
    push(apex); push(a); push(b);
    push(base); push(b); push(a);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  // InstancedMesh colours only multiply when the geometry carries a colour attribute.
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(positions.length).fill(1), 3));
  geometry.computeVertexNormals();
  return geometry;
}

function makeSolidMaterial(glow, map) {
  // This Three build only applies InstancedMesh colours when vertexColors is on, so the shared box
  // geometry below carries a white vertex-colour attribute for the instance colour to multiply.
  if (glow) {
    // Lumen crystals do not depend on the light field; they are the light field.
    return new THREE.MeshBasicMaterial({
      color: 0xffffff, map, vertexColors: true, fog: true,
    });
  }
  return new THREE.MeshLambertMaterial({
    color: 0xffffff, map, vertexColors: true, fog: true,
  });
}

/**
 * Build one island. Returns live arrays plus the helpers that mine, place, trace and redraw it.
 */
export function createWorld(seed) {
  const data = new Uint8Array(VOLUME);
  const light = new Uint8Array(VOLUME);
  const litEver = new Uint8Array(VOLUME);
  const darkTimer = new Float32Array(VOLUME);
  const crumbleT = new Uint8Array(VOLUME);
  const heights = new Int16Array(PLANE);

  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  const white = new Float32Array(boxGeometry.attributes.position.count * 3).fill(1);
  boxGeometry.setAttribute('color', new THREE.BufferAttribute(white, 3));
  const crystalGeometry = makeCrystalGeometry();
  // How many shards make up one lumen formation.
  const SHARDS = 3;
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  // Doomed blocks glow a hard, obvious red: the build rule has to read from across the island.
  const decayColor = new THREE.Color(0xe02436);

  // Six material slots per block, one per BoxGeometry face, each with its own pixel-art map.
  const materials = new Map();
  for (const block of BLOCKS) {
    if (block.id === AIR || block.glow) continue;
    const faces = [];
    for (let face = 0; face < 6; face += 1) {
      faces.push(makeSolidMaterial(false, makeBlockTexture(block.id, face)));
    }
    materials.set(block.id, faces);
  }
  // Lumen is unlit geometry: no texture, just the instance colour at full strength.
  const crystalMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff, vertexColors: true, fog: true,
  });

  const glowTexture = makeGlowTexture();
  const glowBaseMaterial = new THREE.SpriteMaterial({
    map: glowTexture,
    color: 0x2fe6c4,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: true,
  });

  const crackTexture = makeCrackTexture();
  const crackMaterial = new THREE.MeshBasicMaterial({
    map: crackTexture,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    fog: true,
  });

  const world = {
    seed,
    sizeX: SX,
    sizeY: SY,
    sizeZ: SZ,
    data,
    light,
    litEver,
    darkTimer,
    crumbleT,
    heights,
    age: 0,
    group: new THREE.Group(),
    glowGroup: new THREE.Group(),
    chunks: [],
    lumenCells: [],
    naturalLumen: [],
    core: new Set(),
    coreTotal: 0,
    totalBlocks: 0,
    built: false,
    mining: { index: -1, progress: 0 },
    spawn: { x: SX / 2 + 4.4, y: 30, z: SZ / 2 + 4.4, yaw: Math.PI / 4, pitch: -0.16 },
    // Chain-light twist: tracks which blocks are in a lumen light chain
    lightChains: new Map(), // index -> chainId mapping
    chainLightRadius: 1, // how many blocks a lumen chain extends
    edgeLoss: 0, // percentage of island edge lost to darkness
    onLightChanged: null,
    onCrack: null,
    onCrumble: null,
    onGrow: null,
    // Map block index -> floating text sprite for P1 light/tint/remove
    blockToFloatingText: new Map(),
  };

  world.group.add(world.glowGroup);
  // Island fog-glow group: a soft additive halo around the island perimeter so it separates from the void.
  const islandGlowGroup = new THREE.Group();
  islandGlowGroup.renderOrder = 2;
  world.group.add(islandGlowGroup);

  const islandGlowSprites = [];

  const inBounds = (x, y, z) => x >= 0 && x < SX && y >= 0 && y < SY && z >= 0 && z < SZ;

  world.get = function get(x, y, z) {
    if (x < 0 || x >= SX || y < 0 || y >= SY || z < 0 || z >= SZ) return AIR;
    return data[(y * SZ + z) * SX + x];
  };

  world.isSolid = function isSolidAt(x, y, z) {
    return isSolid(world.get(x, y, z));
  };

  world.lightAt = function lightAt(x, y, z) {
    if (x < 0 || x >= SX || y < 0 || y >= SY || z < 0 || z >= SZ) return 0;
    return light[(y * SZ + z) * SX + x];
  };

  world.surfaceAt = function surfaceAt(x, z) {
    if (x < 0 || x >= SX || z < 0 || z >= SZ) return -1;
    for (let y = SY - 1; y >= 0; y -= 1) {
      if (isSolid(data[(y * SZ + z) * SX + x])) return y;
    }
    return -1;
  };

  world.isCore = function isCore(x, y, z) {
    return world.core.has((y * SZ + z) * SX + x);
  };

  // ------------------------------------------------------------- chunk dirtiness

  function markChunk(cx, cz) {
    const chunk = world.chunks[cz * CHUNKS_X + cx];
    if (chunk) chunk.dirty = true;
  }

  /** Queue the chunk of a cell, plus a neighbour when the cell sits on a chunk seam. */
  function touch(x, z) {
    const cx = Math.floor(x / CHUNK);
    const cz = Math.floor(z / CHUNK);
    markChunk(cx, cz);
    if (x % CHUNK === 0 && cx > 0) markChunk(cx - 1, cz);
    if (x % CHUNK === CHUNK - 1 && cx < CHUNKS_X - 1) markChunk(cx + 1, cz);
    if (z % CHUNK === 0 && cz > 0) markChunk(cx, cz - 1);
    if (z % CHUNK === CHUNK - 1 && cz < CHUNKS_Z - 1) markChunk(cx, cz + 1);
  }

  function markIndex(index) {
    const x = index % SX;
    const z = Math.floor(index / SX) % SZ;
    touch(x, z);
  }

  /** Change one cell. Returns false when the cell already held that block. */
  world.setBlock = function setBlock(x, y, z, id) {
    if (!inBounds(x, y, z)) return false;
    const index = (y * SZ + z) * SX + x;
    if (data[index] === id) return false;
    data[index] = id;
    litEver[index] = 0;
    darkTimer[index] = 0;
    crumbleT[index] = 0;
    if (world.core.has(index)) world.core.delete(index);
    if (world.mining.index === index) {
      world.mining.index = -1;
      world.mining.progress = 0;
    }
    touch(x, z);
    return true;
  };

  /** Draw mining cracks on one cell without changing the block data. */
  world.setMining = function setMining(x, y, z, progress) {
    let index = -1;
    if (inBounds(x, y, z)) index = (y * SZ + z) * SX + x;
    const value = clamp(progress || 0, 0, 1);
    if (index === world.mining.index && Math.abs(value - world.mining.progress) < 0.025) return;
    const previous = world.mining.index;
    world.mining.index = index;
    world.mining.progress = value;
    if (previous >= 0) markIndex(previous);
    if (index >= 0) markIndex(index);
  };

  world.clearMining = function clearMining() {
    const previous = world.mining.index;
    world.mining.index = -1;
    world.mining.progress = 0;
    if (previous >= 0) markIndex(previous);
  };

  // ------------------------------------------------------------------ generation

  function carveSphere(cx, cy, cz, radius) {
    const r = Math.ceil(radius);
    for (let dy = -r; dy <= r; dy += 1) {
      for (let dz = -r; dz <= r; dz += 1) {
        for (let dx = -r; dx <= r; dx += 1) {
          if (dx * dx + dy * dy * 1.35 + dz * dz > radius * radius) continue;
          const x = Math.round(cx + dx);
          const y = Math.round(cy + dy);
          const z = Math.round(cz + dz);
          if (!inBounds(x, y, z) || y < 2 || y > SY - 3) continue;
          data[(y * SZ + z) * SX + x] = AIR;
        }
      }
    }
  }

  function hasAirNeighbour(x, y, z) {
    return world.get(x + 1, y, z) === AIR || world.get(x - 1, y, z) === AIR
      || world.get(x, y + 1, z) === AIR || world.get(x, y - 1, z) === AIR
      || world.get(x, y, z + 1) === AIR || world.get(x, y, z - 1) === AIR;
  }

  function generate() {
    const rand = mulberry32(seed);
    data.fill(AIR);
    heights.fill(-1);

    // A floating island: high and broad at the centre, thinning to a ragged rim.
    for (let z = 0; z < SZ; z += 1) {
      for (let x = 0; x < SX; x += 1) {
        const nx = ((x + 0.5) / SX) * 2 - 1;
        const nz = ((z + 0.5) / SZ) * 2 - 1;
        const radius = Math.hypot(nx, nz);
        const warp = (fbm(x * 0.065 + 13.1, z * 0.065 - 7.7, seed + 5) - 0.5) * 0.34;
        const inside = 1 - smoothstep(0.58 + warp, 0.98 + warp, radius);
        if (inside <= 0.02) continue;

        const broad = fbm(x * 0.035, z * 0.035, seed + 11);
        const fine = fbm(x * 0.11, z * 0.11, seed + 23);
        const h = Math.round(12 + inside * 15 + (broad - 0.5) * 13 * inside + (fine - 0.5) * 4 * inside);
        heights[z * SX + x] = h;
        const depth = 4 + Math.floor(rand() * 9) + Math.round(inside * 5);
        const bottom = Math.max(1, h - depth);

        for (let y = bottom; y <= h; y += 1) {
          let id = STONE;
          if (y === h) id = MOSS;
          else if (y > h - 3) id = LOAM;
          else if (y < 10) id = DEEPSTONE;
          data[(y * SZ + z) * SX + x] = id;
        }
      }
    }

    // Caves: wandering worms with occasional chambers. These hide the lumen veins.
    const cavePaths = [];
    for (let cave = 0; cave < 5; cave += 1) {
      let x = 10 + Math.floor(rand() * 44);
      let z = 10 + Math.floor(rand() * 44);
      let y = 6 + Math.floor(rand() * 9);
      let angle = rand() * TAU;
      const path = [];
      const steps = 46 + Math.floor(rand() * 28);
      for (let step = 0; step < steps; step += 1) {
        angle += (rand() - 0.5) * 0.9;
        const drift = 0.6 + rand() * 0.9;
        x = clamp(x + Math.cos(angle) * drift, 3, SX - 4);
        z = clamp(z + Math.sin(angle) * drift, 3, SZ - 4);
        y = clamp(y + (rand() - 0.5) * 1.1, 5, 19);
        const chamber = step % 16 === 0;
        carveSphere(x, y, z, (chamber ? 2.7 : 1.25) + rand() * 0.8);
        path.push({ x: Math.round(x), y: Math.round(y), z: Math.round(z) });
      }
      cavePaths.push(path);
    }

    // A flat shrine for the spawn, whatever the caves did underneath it.
    const centreX = SX >> 1;
    const centreZ = SZ >> 1;
    const ground = world.surfaceAt(centreX, centreZ);
    const shelfY = Math.max(12, ground);
    for (let dz = -6; dz <= 6; dz += 1) {
      for (let dx = -6; dx <= 6; dx += 1) {
        if (dx * dx + dz * dz > 33) continue;
        const x = centreX + dx;
        const z = centreZ + dz;
        if (!inBounds(x, shelfY, z)) continue;
        for (let y = shelfY + 1; y < Math.min(SY, shelfY + 8); y += 1) {
          data[(y * SZ + z) * SX + x] = AIR;
        }
        for (let y = Math.max(0, shelfY - 3); y <= shelfY; y += 1) {
          const index = (y * SZ + z) * SX + x;
          if (y === shelfY) data[index] = MOSS;
          else if (data[index] === AIR) data[index] = y === shelfY - 1 ? LOAM : STONE;
        }
      }
    }

    // The shrine beacon: a bright spine and four lanterns around it.
    const beacon = [
      [0, 1, 0], [0, 2, 0], [2, 1, 0], [-2, 1, 0], [0, 1, 2], [0, 1, -2],
    ];
    for (const [dx, dy, dz] of beacon) {
      const x = centreX + dx;
      const y = shelfY + dy;
      const z = centreZ + dz;
      if (!inBounds(x, y, z)) continue;
      data[(y * SZ + z) * SX + x] = LUMEN;
    }

    // Phosphor trees: dark trunks holding up a crown of living light. They are the surface's
    // natural light, and they will dim like everything the island grew.
    function plantTree(x, z) {
      const top = world.surfaceAt(x, z);
      if (top < 10 || top > SY - 14) return false;
      if (world.get(x, top, z) !== MOSS) return false;

      for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const neighbour = world.surfaceAt(x + ox, z + oz);
        if (neighbour < 0 || Math.abs(neighbour - top) > 2) return false;
      }

      const trunk = 3 + Math.floor(rand() * 3);
      for (let y = 1; y <= trunk; y += 1) {
        if (world.get(x, top + y, z) !== AIR) return false;
      }

      for (let y = 1; y <= trunk; y += 1) {
        data[((top + y) * SZ + z) * SX + x] = BARK;
      }

      const crownY = top + trunk;
      const crown = 1.8 + rand() * 0.7;
      for (let dy = -1; dy <= 2; dy += 1) {
        for (let oz = -2; oz <= 2; oz += 1) {
          for (let ox = -2; ox <= 2; ox += 1) {
            if (rand() < 0.3) continue;
            const lift = dy - 0.35;
            if (ox * ox + lift * lift * 1.45 + oz * oz > crown * crown) continue;
            const lx = x + ox;
            const ly = crownY + dy;
            const lz = z + oz;
            if (!inBounds(lx, ly, lz)) continue;
            const index = (ly * SZ + lz) * SX + lx;
            if (data[index] !== AIR) continue;
            data[index] = LUMEN;
          }
        }
      }
      return true;
    }

    let trees = 0;
    for (let attempt = 0; attempt < 400 && trees < 8; attempt += 1) {
      const x = 6 + Math.floor(rand() * (SX - 12));
      const z = 6 + Math.floor(rand() * (SZ - 12));
      const dx = x - centreX;
      const dz = z - centreZ;
      if (dx * dx + dz * dz < 13 * 13) continue;
      if (plantTree(x, z)) trees += 1;
    }

    // Elders at fixed bearings so every island has a few trees facing the shrine.
    for (const [x, z] of [[centreX - 11, centreZ - 8], [centreX + 11, centreZ - 9], [centreX - 10, centreZ + 11]]) {
      if (plantTree(x, z)) trees += 1;
    }

    // Lumen veins in the cave walls and floors: clusters of crystals exposed to cave air.
    for (const path of cavePaths) {
      let placed = 0;
      for (let attempt = 0; attempt < 420 && placed < 7; attempt += 1) {
        const point = path[Math.floor(rand() * path.length)];
        const x = point.x + Math.round((rand() - 0.5) * 7);
        const y = point.y + Math.round((rand() - 0.5) * 5);
        const z = point.z + Math.round((rand() - 0.5) * 7);
        if (!inBounds(x, y, z) || y < 3) continue;
        const index = (y * SZ + z) * SX + x;
        if (data[index] === AIR || data[index] === LUMEN || data[index] === BARK) continue;
        if (!hasAirNeighbour(x, y, z)) continue;
        data[index] = LUMEN;
        placed += 1;

        // Let a vein grow a little, but only into stone that touches cave air.
        for (let n = 0; n < 2; n += 1) {
          const ox = x + Math.round((rand() - 0.5) * 3);
          const oy = y + Math.round((rand() - 0.5) * 2);
          const oz = z + Math.round((rand() - 0.5) * 3);
          if (!inBounds(ox, oy, oz)) continue;
          const neighbourIndex = (oy * SZ + oz) * SX + ox;
          const id = data[neighbourIndex];
          if (id === AIR || id === LUMEN || id === BARK || id === MOSS) continue;
          if (!hasAirNeighbour(ox, oy, oz)) continue;
          data[neighbourIndex] = LUMEN;
        }
      }
    }

    // A few surface shards mark the way outward from the shrine.
    for (let shard = 0; shard < 8; shard += 1) {
      const x = 6 + Math.floor(rand() * (SX - 12));
      const z = 6 + Math.floor(rand() * (SZ - 12));
      const top = world.surfaceAt(x, z);
      if (top < 10 || top > SY - 3) continue;
      if (world.get(x, top + 1, z) !== AIR) continue;
      data[((top + 1) * SZ + z) * SX + x] = LUMEN;
    }

    // Remember the crystals the island grew. They burn down with age; planted ones never do.
    world.naturalLumen.length = 0;
    let solids = 0;
    for (let index = 0; index < VOLUME; index += 1) {
      if (data[index] === LUMEN) world.naturalLumen.push(index);
      if (data[index] !== AIR) solids += 1;
    }
    world.totalBlocks = solids;

    // Generate 3 small islands around the main island (P4)
    const islandPositions = [
      { angle: 0.52, distance: 12, terrain: 'trees' },     // Southeast
      { angle: 2.62, distance: 12, terrain: 'sand' },     // Southwest
      { angle: 4.71, distance: 12, terrain: 'rock' },     // Northwest
    ];
    world.islands = [];
    for (const iso of islandPositions) {
      const ix = Math.round(centreX + Math.cos(iso.angle) * iso.distance);
      const iz = Math.round(centreZ + Math.sin(iso.angle) * iso.distance);
      const island = generateSmallIsland(ix, iz, iso.terrain);
      world.islands.push(island);
    }

    // The spawn core: the shelf, the beacon, and everything holding them up.
    world.core.clear();
    for (let dz = -7; dz <= 7; dz += 1) {
      for (let dx = -7; dx <= 7; dx += 1) {
        if (dx * dx + dz * dz > 49) continue;
        for (let dy = -3; dy <= 2; dy += 1) {
          const x = centreX + dx;
          const y = shelfY + dy;
          const z = centreZ + dz;
          if (!inBounds(x, y, z)) continue;
          const index = (y * SZ + z) * SX + x;
          if (isSolid(data[index])) world.core.add(index);
        }
      }
    }
    world.coreTotal = world.core.size;

    world.spawn = {
      x: centreX + 4.4,
      y: shelfY + 1.02,
      z: centreZ + 4.4,
      yaw: Math.PI / 4,
      pitch: -0.16,
    };
  }

  // --------------------------------------------------------------------- chunks

  function generateSmallIsland(x, z, terrainType) {
    // Small island generation based on terrain type
    const islandRadius = 5;
    const islandHeight = 8;
    const ground = world.surfaceAt(x, z);
    if (ground < 1) {
      // Fall back to generating at a safe location
      const cx = WORLD_X / 2 + 20 * Math.cos(Math.random() * TAU);
      const cz = WORLD_Z / 2 + 20 * Math.sin(Math.random() * TAU);
      return generateSmallIsland(cx, cz, terrainType);
    }

    const startY = Math.max(1, ground - 2);

    if (terrainType === 'trees') {
      // Tree island: mossy ground with birch-like trees
      for (let z = -islandRadius; z <= islandRadius; z += 1) {
        for (let x = -islandRadius; x <= islandRadius; x += 1) {
          const dx = x * x + z * z;
          if (dx > islandRadius * islandRadius) continue;
          const y = startY + Math.round(Math.sqrt(islandRadius * islandRadius - dx) * (0.5 + Math.random() * 0.5));
          if (!inBounds(x, y, z)) continue;
          const index = (y * SZ + z) * SX + x;
          if (y > startY + 2) {
            // Tree trunk: bark
            if (world.get(x, y - 1, z) === AIR && world.get(x, y - 2, z) === AIR) {
              data[index] = BARK;
            }
          } else {
            // Ground: moss or loam
            data[index] = y === startY ? MOSS : LOAM;
          }
          // Scatter some luminous shards
          if (Math.random() < 0.3 && y > startY + 1) {
            data[index] = LUMEN;
          }
        }
      }
      // Add a central tree
      const tx = Math.round(Math.random() * (islandRadius - 2)) + 1;
      const tz = Math.round(Math.random() * (islandRadius - 2)) + 1;
      for (let dy = 1; dy <= 4; dy += 1) {
        const ty = startY + dy;
        if (!inBounds(tx, ty, tz)) continue;
        const idx = (ty * SZ + tz) * SX + tx;
        if (world.get(tx, ty - 1, tz) === AIR) {
          data[idx] = BARK;
        }
      }
      // Crown of luminous shards
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dz = -2; dz <= 2; dz += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            const cx = tx + dx;
            const cz = tz + dz;
            const cy = startY + 4 + dy;
            if (!inBounds(cx, cy, cz)) continue;
            const idx = (cy * SZ + cz) * SX + cx;
            if (world.get(cx, cy - 1, cz) === AIR && Math.random() < 0.6) {
              data[idx] = LUMEN;
            }
          }
        }
      }
    } else if (terrainType === 'sand') {
      // Sandy beach island: sand with occasional shells and luminous driftwood
      for (let z = -islandRadius; z <= islandRadius; z += 1) {
        for (let x = -islandRadius; x <= islandRadius; x += 1) {
          const dx = x * x + z * z;
          if (dx > islandRadius * islandRadius) continue;
          const y = startY + Math.round(Math.sqrt(islandRadius * islandRadius - dx) * (0.7 + Math.random() * 0.3));
          if (!inBounds(x, y, z)) continue;
          const index = (y * SZ + z) * SX + x;
          // Sand
          data[index] = LOAM;
          // Occasional shell
          if (Math.random() < 0.2) {
            data[index] = STONE;
          }
          // Driftwood (bark) and luminous shards
          if (Math.random() < 0.4 && y > startY + 1) {
            data[index] = BARK;
            if (Math.random() < 0.3) data[index] = LUMEN;
          }
        }
      }
      // Add a central luminous feature
      const sx = Math.round(Math.random() * (islandRadius - 2)) + 1;
      const sz = Math.round(Math.random() * (islandRadius - 2)) + 1;
      for (let dy = 0; dy <= 3; dy += 1) {
        const ty = startY + dy;
        if (!inBounds(sx, ty, sz)) continue;
        const idx = (ty * SZ + sz) * SX + sx;
        if (Math.random() < 0.7) data[idx] = LUMEN;
      }
    } else if (terrainType === 'rock') {
      // Rocky cliff island: deepstone with exposed crystal veins
      for (let z = -islandRadius; z <= islandRadius; z += 1) {
        for (let x = -islandRadius; x <= islandRadius; x += 1) {
          const dx = x * x + z * z;
          if (dx > islandRadius * islandRadius) continue;
          const y = startY + Math.round(Math.sqrt(islandRadius * islandRadius - dx) * (0.8 + Math.random() * 0.2));
          if (!inBounds(x, y, z)) continue;
          const index = (y * SZ + z) * SX + x;
          // Deepstone base
          if (y < startY + 3) {
            data[index] = DEEPSTONE;
          } else {
            // Crystalline rock with luminous veins
            if (Math.random() < 0.5) {
              data[index] = STONE;
              if (Math.random() < 0.4) data[index] = LUMEN;
            }
          }
        }
      }
      // Add a central crystal spire
      const cx = Math.round(Math.random() * (islandRadius - 2)) + 1;
      const cz = Math.round(Math.random() * (islandRadius - 2)) + 1;
      for (let dy = 0; dy <= 6; dy += 1) {
        const ty = startY + dy;
        if (!inBounds(cx, ty, cz)) continue;
        const idx = (ty * SZ + cz) * SX + cx;
        if (dy >= 4 || Math.random() < 0.6) {
          data[idx] = LUMEN;
        }
      }
    }

    // Mark island as lit ever for combo tracking
    for (let z = -islandRadius; z <= islandRadius; z += 1) {
      for (let x = -islandRadius; x <= islandRadius; x += 1) {
        const dx = x * x + z * z;
        if (dx > islandRadius * islandRadius) continue;
        const y = startY + 1;
        if (!inBounds(x, y, z)) continue;
        const index = (y * SZ + z) * SX + x;
        if (data[index] === LUMEN) world.litEver[index] = 1;
      }
    }

    return { x, z, terrain: terrainType, ground, litEverGenerated: true };
  }

  function makeChunk(cx, cz) {
    const chunk = {
      cx,
      cz,
      group: new THREE.Group(),
      meshes: new Map(),
      crackMesh: null,
      dirty: true,
    };
    world.group.add(chunk.group);
    return chunk;
  }

  function ensureMesh(chunk, type, needed) {
    let mesh = chunk.meshes.get(type);
    if (mesh && needed <= mesh.instanceMatrix.count) return mesh;
    if (mesh) {
      chunk.group.remove(mesh);
      mesh.dispose();
    }
    const capacity = Math.max(needed, 20);
    const glow = BLOCKS[type].glow;
    mesh = new THREE.InstancedMesh(
      glow ? crystalGeometry : boxGeometry,
      glow ? crystalMaterial : materials.get(type),
      capacity,
    );
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Allocate the colour buffer now so it never has to grow mid-render.
    mesh.setColorAt(0, tmpColor.setRGB(1, 1, 1));
    if (mesh.instanceColor) mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    chunk.group.add(mesh);
    chunk.meshes.set(type, mesh);
    return mesh;
  }

  function ensureCrackMesh(chunk, needed) {
    let mesh = chunk.crackMesh;
    if (mesh && needed <= mesh.instanceMatrix.count) return mesh;
    if (mesh) {
      chunk.group.remove(mesh);
      mesh.dispose();
    }
    const capacity = Math.max(needed, 16);
    mesh = new THREE.InstancedMesh(boxGeometry, crackMaterial, capacity);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    chunk.group.add(mesh);
    chunk.crackMesh = mesh;
    return mesh;
  }

  function exposed(x, y, z) {
    if (y + 1 >= SY) return true;
    return world.get(x + 1, y, z) === AIR || world.get(x - 1, y, z) === AIR
      || world.get(x, y + 1, z) === AIR || world.get(x, y - 1, z) === AIR
      || world.get(x, y, z + 1) === AIR || world.get(x, y, z - 1) === AIR;
  }

  function decayStage(index, id) {
    // Crystals never decay on their own, but they do crack while the pickaxe is in them.
    if (BLOCKS[id].glow) {
      return world.mining.index === index ? Math.min(1, world.mining.progress * 0.85) : 0;
    }
    let stage = crumbleT[index] / 255;
    if (world.mining.index === index) stage = Math.max(stage, world.mining.progress * 0.85);
    return Math.min(1, stage);
  }

  const visibleScratch = new Uint32Array(CHUNK * CHUNK * SY);

  function rebuildChunk(chunk) {
    const x0 = chunk.cx * CHUNK;
    const z0 = chunk.cz * CHUNK;
    const counts = new Uint32Array(BLOCKS.length);
    let visible = 0;
    let crackCount = 0;

    // First walk: find every block with at least one face in the air.
    for (let z = z0; z < z0 + CHUNK; z += 1) {
      for (let x = x0; x < x0 + CHUNK; x += 1) {
        for (let y = 0; y < SY; y += 1) {
          const index = (y * SZ + z) * SX + x;
          const id = data[index];
          if (id === AIR || !exposed(x, y, z)) continue;
          visibleScratch[visible] = index;
          visible += 1;
          counts[id] += BLOCKS[id].glow ? SHARDS : 1;
          if (decayStage(index, id) > 0.04) crackCount += 1;
        }
      }
    }

    for (let id = 1; id < BLOCKS.length; id += 1) {
      let mesh = chunk.meshes.get(id);
      if (counts[id] > 0) mesh = ensureMesh(chunk, id, counts[id]);
      if (mesh) mesh.count = 0;
    }

    let crackMesh = chunk.crackMesh;
    if (crackCount > 0) crackMesh = ensureCrackMesh(chunk, crackCount);
    if (crackMesh) crackMesh.count = 0;

    const cursor = new Uint32Array(BLOCKS.length);
    let crackSlot = 0;

    for (let v = 0; v < visible; v += 1) {
      const index = visibleScratch[v];
      const id = data[index];
      const mesh = chunk.meshes.get(id);
      if (!mesh) continue;
      const slot = cursor[id];
      if (slot >= mesh.instanceMatrix.count) continue;
      cursor[id] = slot + 1;

      const x = index % SX;
      const z = Math.floor(index / SX) % SZ;
      const y = Math.floor(index / (SX * SZ));
      const block = BLOCKS[id];
      const stage = decayStage(index, id);

      if (block.glow) {
        // A formation, not a block: a tall centre spike and two smaller shards shouldering it,
        // one of them bent out sideways like a root. They poke above the rock they grow from.
        const power = Math.min(MAX_LIGHT, light[index]) / MAX_LIGHT;
        tmpColor.setHex(block.color).multiplyScalar(0.34 + power * 0.42);
        for (let shard = 0; shard < SHARDS; shard += 1) {
          const slot = cursor[id];
          if (slot >= mesh.instanceMatrix.count) break;
          cursor[id] = slot + 1;
          const h1 = hash3(x * 3 + shard * 7, y + shard, z * 5 + 11);
          const h2 = hash3(x + shard * 13, y * 2 + 5, z + shard * 3);
          if (shard === 0) {
            dummy.position.set(x + 0.5, y + 0.52, z + 0.5);
            dummy.rotation.set((h1 - 0.5) * 0.16, h1 * TAU, (h2 - 0.5) * 0.16);
            dummy.scale.set(0.46 + h2 * 0.08, 0.58 + h1 * 0.16, 0.46 + h2 * 0.08);
          } else if (shard === 1) {
            dummy.position.set(x + 0.32 + h1 * 0.18, y + 0.48, z + 0.36 + h2 * 0.18);
            dummy.rotation.set(0.28 + h1 * 0.3, h2 * TAU, 0.24 + h2 * 0.3);
            dummy.scale.set(0.3 + h2 * 0.08, 0.38 + h1 * 0.14, 0.3 + h2 * 0.08);
          } else {
            // The root tendril, grown sideways out of the host rock.
            dummy.position.set(x + 0.74, y + 0.2 + h1 * 0.16, z + 0.24 + h2 * 0.28);
            dummy.rotation.set(0.9 + h1 * 0.4, h2 * TAU, 1.05 + h2 * 0.3);
            dummy.scale.set(0.22, 0.32 + h1 * 0.12, 0.22);
          }
          dummy.updateMatrix();
          mesh.setMatrixAt(slot, dummy.matrix);
          mesh.setColorAt(slot, tmpColor);
        }
        continue;
      }

      // Decay is quantised into visible steps: the block shrinks, sinks and tilts a little.
      const step = Math.floor(stage * 8) / 8;
      const shrink = 1 - step * 0.3;
      const sink = step * 0.4;
      const jitter = step > 0 ? (hash3(x, y, z) - 0.5) * 0.12 * step : 0;

      dummy.position.set(x + 0.5 + jitter, y + 0.5 - sink, z + 0.5 - jitter * 0.6);
      dummy.rotation.set(jitter * 0.5, jitter * 1.2, 0);
      dummy.scale.set(shrink, shrink, shrink);
      dummy.updateMatrix();
      mesh.setMatrixAt(slot, dummy.matrix);

      const level = Math.min(MAX_LIGHT, light[index]);
      const doomed = level < LIGHT_ALIVE;
      const lit = level >= LIGHT_ALIVE;
      // Teal tint for lit blocks: the build rule — only what your light touches survives.
      // Rim light: brighten edges facing outward so block silhouettes read clearly.
      // Compute a rim factor based on how many faces are exposed to air (edge blocks get more rim).
      const exposedFaces = (world.get(x + 1, y, z) === AIR ? 1 : 0)
        + (world.get(x - 1, y, z) === AIR ? 1 : 0)
        + (world.get(x, y + 1, z) === AIR ? 1 : 0)
        + (world.get(x, y - 1, z) === AIR ? 1 : 0)
        + (world.get(x, y, z + 1) === AIR ? 1 : 0)
        + (world.get(x, y, z - 1) === AIR ? 1 : 0);
      const rim = 1 - Math.pow((exposedFaces - 1) / 5, 2);
      const rimFactor = Math.max(0, Math.min(1, rim));
      // Boost rim so edges pop even more strongly against the dark.
      const rimFactorStrong = Math.max(0, Math.min(1, rim * 1.5));
      const variation = 0.88 + hash3(x, y, z) * 0.2;
      let shade = 1.0;
      if (lit) {
        // Lit blocks get a clear teal tint
        shade = 0.12 + 0.88 * Math.pow(level / MAX_LIGHT, 0.72);
        tmpColor.setHex(0x30a0a0).multiplyScalar(shade);
      } else {
        // Doomed block: red tint with countdown
        shade = Math.max(0.12 + 0.88 * Math.pow(level / MAX_LIGHT, 0.72), 0.6);
        tmpColor.setHex(block.color).multiplyScalar(shade);
        tmpColor.lerp(new THREE.Color(0xe02436), 0.6 + step * 0.3);
      }
      if (step > 0) {
        if (!lit && doomed) {
          // Outside every light circle a block goes red before it falls
          tmpColor.lerp(new THREE.Color(0xe02436), step * 0.3);
        }
        tmpColor.multiplyScalar(1 - step * 0.16);
      }
      mesh.setColorAt(slot, tmpColor);

      // --- Floating text management starts here ---
      // Remove any existing floating text for this block if the state changed
      if (world.blockToFloatingText && world.blockToFloatingText.has(index)) {
        const oldSprite = world.blockToFloatingText.get(index);
        oldSprite.userData.removed = true;
        world.blockToFloatingText.delete(index);
      }
      // Create the appropriate floating text for the current light state
      if (lit) {
        createFloatingText(index, 'LIT', 0x30a0a0, Infinity);
        world.blockToFloatingText.set(index, floatingTexts[floatingTexts.length - 1]);
      } else if (doomed) {
        // P5: show countdown number (3,2,1) above doomed blocks
        // Use timer 3,2,1 as the displayed message, keep 'DOOMED3s' for removal logic
        const countdownMsg = Math.max(1, Math.ceil(sprite.userData.timer)); // will be 3,2,1 or 0
        createFloatingText(index, countdownMsg === 0 ? 'DOOMED3s' : String(countdownMsg), 0xffffff, sprite.userData.timer);
        world.blockToFloatingText.set(index, floatingTexts[floatingTexts.length - 1]);
      }
      // --- Floating text management ends here ---

      if (stage > 0.04 && crackMesh && crackSlot < crackMesh.instanceMatrix.count) {
        dummy.position.set(x + 0.5, y + 0.5 - sink, z + 0.5);
        dummy.rotation.set(0, 0, 0);
        const crackScale = shrink * 1.012;
        dummy.scale.set(crackScale, crackScale, crackScale);
        dummy.updateMatrix();
        crackMesh.setMatrixAt(crackSlot, dummy.matrix);
        crackSlot += 1;
      }
    }

    for (let id = 1; id < BLOCKS.length; id += 1) {
      const mesh = chunk.meshes.get(id);
      if (!mesh) continue;
      mesh.count = cursor[id];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    if (crackMesh) {
      crackMesh.count = crackSlot;
      crackMesh.instanceMatrix.needsUpdate = true;
    }
    chunk.dirty = false;
  }

  world.rebuildChunkAt = function rebuildChunkAt(x, z) {
    const cx = Math.floor(x / CHUNK);
    const cz = Math.floor(z / CHUNK);
    const chunk = world.chunks[cz * CHUNKS_X + cx];
    if (chunk) rebuildChunk(chunk);
  };

  world.rebuildAll = function rebuildAll() {
    for (const chunk of world.chunks) rebuildChunk(chunk);
    syncGlows();
    if (typeof world.onMeshesReady === 'function') world.onMeshesReady();
  };

  /**
   * Redraw what a light update touched. The first call builds the whole island; afterwards only
   * the listed chunks and any edited chunks are rebuilt.
   */
  world.applyLighting = function applyLighting(chunkIndices) {
    if (!world.built) {
      world.built = true;
      for (const chunk of world.chunks) rebuildChunk(chunk);
    } else {
      if (chunkIndices) {
        for (const index of chunkIndices) {
          const chunk = world.chunks[index];
          if (chunk) rebuildChunk(chunk);
        }
      }
      for (const chunk of world.chunks) {
        if (chunk.dirty) rebuildChunk(chunk);
      }
    }
    computeLightChains();
    syncGlows();
    buildIslandGlow();
    renderLightRadiusGlow();
    if (typeof world.onMeshesReady === 'function') world.onMeshesReady();
  };

  /**
   * Compute which lumen blocks form light chains and update edge loss.
   * A chain is formed when lumen blocks are adjacent (6-connected).
   * The chain extends the light radius and protects blocks from decay.
   */
  function computeLightChains() {
    // Reset chain tracking
    world.lightChains.clear();
    let totalChainBlocks = 0;
    let protectedBlocks = 0;

    // Find all lumen cells and build chains using flood fill
    const visited = new Set();
    let chainId = 0;

    for (let i = 0; i < world.lumenCells.length; i += 1) {
      const index = world.lumenCells[i];
      if (visited.has(index)) continue;

      // Start a new chain
      chainId += 1;
      const chainBlocks = [];
      const queue = [index];
      visited.add(index);

      while (queue.length > 0) {
        const current = queue.shift();
        world.lightChains.set(current, chainId);
        chainBlocks.push(current);
        totalChainBlocks += 1;

        // Check 6 neighbors for adjacent lumen
        const x = current % SX;
        const z = Math.floor(current / SX) % SZ;
        const y = Math.floor(current / (SX * SZ));

        const neighbors = [
          { x: x + 1, y, z, index: (y * SZ + z) * SX + (x + 1) },
          { x: x - 1, y, z, index: (y * SZ + z) * SX + (x - 1) },
          { x, y: y + 1, z, index: ((y + 1) * SZ + z) * SX + x },
          { x, y: y - 1, z, index: ((y - 1) * SZ + z) * SX + x },
          { x, y, z: z + 1, index: (y * SZ + (z + 1)) * SX + x },
          { x, y, z: z - 1, index: (y * SZ + (z - 1)) * SX + x },
        ];

        for (const neighbor of neighbors) {
          const nIndex = neighbor.index;
          if (nIndex >= 0 && nIndex < VOLUME && world.data[nIndex] === LUMEN && !visited.has(nIndex)) {
            visited.add(nIndex);
            queue.push(nIndex);
          }
        }
      }

      // Count protected blocks within this chain's radius
      for (const blockIdx of chainBlocks) {
        const bx = blockIdx % SX;
        const bz = Math.floor(blockIdx / SX) % SZ;
        const by = Math.floor(blockIdx / (SX * SZ));

        // Check all blocks within chainLightRadius of any chain block
        for (let dx = -world.chainLightRadius; dx <= world.chainLightRadius; dx += 1) {
          for (let dy = -world.chainLightRadius; dy <= world.chainLightRadius; dy += 1) {
            for (let dz = -world.chainLightRadius; dz <= world.chainLightRadius; dz += 1) {
              const nx = bx + dx;
              const ny = by + dy;
              const nz = bz + dz;
              if (nx >= 0 && nx < SX && ny >= 0 && ny < SY && nz >= 0 && nz < SZ) {
                const nIndex = (ny * SZ + nz) * SX + nx;
                if (world.data[nIndex] !== AIR && world.light[nIndex] < LIGHT_ALIVE) {
                  protectedBlocks += 1;
                }
              }
            }
          }
        }
      }
    }

    // Update edge loss based on unprotected edge blocks
    updateEdgeLoss(protectedBlocks, totalChainBlocks);

    // Store chain info for HUD
    world.chainTotalBlocks = totalChainBlocks;
    world.chainProtectedBlocks = protectedBlocks;
  }

  /**
   * Update the edge loss percentage based on protected vs total edge blocks.
   */
  function updateEdgeLoss(protectedBlocks, totalChainBlocks) {
    // Count total blocks at the island edges (first/last row/column in each layer)
    let totalEdgeBlocks = 0;
    let unsafeEdgeBlocks = 0;

    for (let y = 0; y < SY; y += 1) {
      for (let z = 0; z < SZ; z += 1) {
        for (let x = 0; x < SX; x += 1) {
          const index = (y * SZ + z) * SX + x;
          if (world.data[index] === AIR) continue;

          // Check if this is an edge block (exposed to air on any side)
          const isExposed = world.get(x + 1, y, z) === AIR
            || world.get(x - 1, y, z) === AIR
            || world.get(x, y + 1, z) === AIR
            || world.get(x, y - 1, z) === AIR
            || world.get(x, y, z + 1) === AIR
            || world.get(x, y, z - 1) === AIR;

          if (!isExposed) continue;
          totalEdgeBlocks += 1;

          // Check if it's protected by a light chain
          const chainId = world.lightChains.get(index);
          if (chainId && world.chainProtectedBlocks > 0) {
            unsafeEdgeBlocks += 0; // protected
          } else {
            unsafeEdgeBlocks += 1;
          }
        }
      }
    }

    // Edge loss percentage: how much of the island edge is vulnerable
    if (totalEdgeBlocks > 0) {
      world.edgeLoss = Math.round((unsafeEdgeBlocks / totalEdgeBlocks) * 100);
    } else {
      world.edgeLoss = 0;
    }
  }

  // Soft additive halos over the crystals, so light has a visible source in the dark.
  const glowSprites = [];

  // Floating text above blocks: LIT for lit, DOOMED3s for doomed that auto-removes
  const floatingTexts = [];
  const textGroup = new THREE.Group();
  textGroup.renderOrder = 5;
  world.group.add(textGroup);

  function createFloatingText(index, message, color, timer) {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.fillRect(0, 0, 96, 32);
    ctx.fillStyle = '#' + color.toString(16).padStart(6, '0');
    ctx.font = 'bold 16px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(message, 48, 16);
    const texture = new THREE.CanvasTexture(canvas);
    texture.needsUpdate = true;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    sprite.userData = { index, timer, message, removed: false };
    textGroup.add(sprite);
    floatingTexts.push(sprite);
    return sprite;
  }

  function updateFloatingTexts(dt) {
    for (let i = floatingTexts.length - 1; i >= 0; i -= 1) {
      const sprite = floatingTexts[i];
      if (sprite.userData.removed) {
        textGroup.remove(sprite);
        floatingTexts.splice(i, 1);
        continue;
      }

      // For DOOMED3s and countdown texts, decrement timer and remove block when done
      const isDoomedOrCountdown = sprite.userData.message === 'DOOMED3s'
        || (sprite.userData.message !== 'LIT' && !isNaN(Number(sprite.userData.message)));
      if (isDoomedOrCountdown) {
        sprite.userData.timer -= dt;
        if (sprite.userData.timer <= 0) {
          // Get block position and set to AIR
          const index = sprite.userData.index;
          const x = index % SX;
          const z = Math.floor(index / SX) % SZ;
          const y = Math.floor(index / (SX * SZ));
          world.setBlock(x, y, z, AIR);
          // Play particle burst for fall animation
          particles.burst(x + 0.5, y + 0.5, z + 0.5, 0xe02436, 12, 1.5);
          // Mark sprite as removed
          sprite.userData.removed = true;
          continue;
        }
        // Update the displayed countdown number
        if (Number.isInteger(Number(sprite.userData.message))) {
          sprite.userData.message = Math.max(1, Math.ceil(sprite.userData.timer));
        }
      }

      // Update position to be above the block
      const index = sprite.userData.index;
      const x = index % SX + 0.5;
      const z = Math.floor(index / SX) % SZ + 0.5;
      const y = Math.floor(index / (SX * SZ)) + 1.8;
      sprite.position.set(x, y, z);
    }
  }

  function syncGlows() {
    const cells = world.lumenCells;
    for (let i = 0; i < cells.length; i += 1) {
      const index = cells[i];
      let sprite = glowSprites[i];
      if (!sprite) {
        sprite = new THREE.Sprite(glowBaseMaterial.clone());
        sprite.renderOrder = 3;
        world.glowGroup.add(sprite);
        glowSprites[i] = sprite;
      }
      const x = index % SX;
      const z = Math.floor(index / SX) % SZ;
      const y = Math.floor(index / (SX * SZ));
      const power = light[index];
      sprite.position.set(x + 0.5, y + 0.5, z + 0.5);
      const size = 0.5 + (power / MAX_LIGHT) * 0.85;
      sprite.scale.set(size, size, 1);
      sprite.material.opacity = 0.04 + (power / MAX_LIGHT) * 0.13;
      sprite.visible = power > 0;
    }
    for (let i = cells.length; i < glowSprites.length; i += 1) glowSprites[i].visible = false;

    // Add/update island fog-glow sprites around the island perimeter.
    buildIslandGlow();
  }

  function buildIslandGlow() {
    // Remove old sprites beyond current cell count.
    for (let i = world.lumenCells.length; i < islandGlowSprites.length; i += 1) {
      const sprite = islandGlowSprites[i];
      if (sprite) {
        islandGlowGroup.remove(sprite);
        sprite.material.dispose();
      }
    }
    islandGlowSprites.length = world.lumenCells.length;

    // Place sprites around the island perimeter (outer rim of the world).
    const islandRadius = Math.min(SX, SZ) / 2 | 0;
    const islandCenterX = SX / 2;
    const islandCenterZ = SZ / 2;
    const glowCount = Math.max(16, islandRadius * 2);
    const angleStep = (TAU / glowCount) | 0;

    for (let i = 0; i < glowCount; i += 1) {
      const angle = (i * angleStep) | 0;
      const radius = islandRadius * 0.85;
      const x = islandCenterX + Math.cos(angle) * radius;
      const z = islandCenterZ + Math.sin(angle) * radius;
      // Only place if within bounds and at the island edge.
      if (x >= 0 && x < SX && z >= 0 && z < SZ) {
        const index = (islandCenterZ * SZ + z) * SX + x;
        if (world.data[index] === AIR && world.light[index] < 2) {
          let sprite = islandGlowSprites[i];
          if (!sprite) {
            sprite = new THREE.Sprite(glowBaseMaterial.clone());
            sprite.renderOrder = 2;
            islandGlowGroup.add(sprite);
          }
          islandGlowSprites[i] = sprite;
          const power = world.light[index] || 0;
          sprite.position.set(x + 0.5, 1, z + 0.5);
          const size = 1.2 + (power / MAX_LIGHT) * 0.6;
          sprite.scale.set(size, size, 1);
          sprite.material.opacity = 0.02 + (power / MAX_LIGHT) * 0.06;
          sprite.visible = power < MAX_LIGHT; // Only show in dim areas
        }
      }
    }
    // Ensure remaining sprites are hidden.
    for (let i = glowCount; i < islandGlowSprites.length; i += 1) {
      if (islandGlowSprites[i]) {
        islandGlowSprites[i].visible = false;
      }
    }
  }

  // Light circles: every lumen throws a flat, crisp ring of glow onto the ground around it, so
  // the build rule reads as a shape — "only what your light touches survives." Bridges built
  // outside a ring are visibly outside it.
  const lightCircleGeometry = new THREE.PlaneGeometry(1, 1);
  const lightCircleTexture = makeLightCircleTexture();
  const lightCircleMaterial = new THREE.MeshBasicMaterial({
    map: lightCircleTexture,
    transparent: true,
    opacity: 0.8,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: true,
  });
  const lightCircleGroup = new THREE.Group();
  world.group.add(lightCircleGroup);
  const lightCircles = [];
  /** How far planted light reaches across the ground, in blocks. */
  const LIGHT_CIRCLE_RADIUS = 4.2;

  function renderLightRadiusGlow() {
    const cells = world.lumenCells;
    for (let i = 0; i < cells.length; i += 1) {
      const index = cells[i];
      let circle = lightCircles[i];
      if (!circle) {
        circle = new THREE.Mesh(lightCircleGeometry, lightCircleMaterial);
        circle.rotation.x = -Math.PI / 2;
        circle.renderOrder = 1;
        lightCircleGroup.add(circle);
        lightCircles[i] = circle;
      }
      const x = index % SX;
      const z = Math.floor(index / SX) % SZ;
      const y = Math.floor(index / (SX * SZ));
      // Drop the ring onto the ground the crystal stands on, not on top of the crystal: a lantern
      // on a post must paint its circle on the deck, so skip isolated support blocks (posts and
      // plinths have open sides) and land on the first block that is part of the ground mass.
      let groundY = 0;
      for (let sy = Math.min(SY - 1, y - 1); sy >= 0; sy -= 1) {
        if (!isSolid(world.get(x, sy, z))) continue;
        let support = 0;
        if (isSolid(world.get(x + 1, sy, z))) support += 1;
        if (isSolid(world.get(x - 1, sy, z))) support += 1;
        if (isSolid(world.get(x, sy, z + 1))) support += 1;
        if (isSolid(world.get(x, sy, z - 1))) support += 1;
        if (support >= 2) {
          groundY = sy + 1;
          break;
        }
      }
      const power = Math.min(MAX_LIGHT, light[index]) / MAX_LIGHT;
      const size = LIGHT_CIRCLE_RADIUS * 2 * (0.78 + power * 0.22);
      circle.position.set(x + 0.5, groundY + 0.045, z + 0.5);
      circle.scale.set(size, size, 1);
      circle.visible = light[index] > 0;
    }
    for (let i = cells.length; i < lightCircles.length; i += 1) {
      lightCircles[i].visible = false;
    }
  }

  function makeLightCircleTexture() {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const c = size / 2;
    const gradient = ctx.createRadialGradient(c, c, 0, c, c, c);
    gradient.addColorStop(0, 'rgba(126, 255, 232, 0.20)');
    gradient.addColorStop(0.45, 'rgba(96, 245, 218, 0.10)');
    gradient.addColorStop(0.80, 'rgba(130, 255, 232, 0.16)');
    gradient.addColorStop(0.93, 'rgba(185, 255, 242, 0.34)');
    gradient.addColorStop(1, 'rgba(120, 255, 228, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(c, c, c - 2, 0, TAU);
    ctx.fill();
    const texture = new THREE.CanvasTexture(canvas);
    texture.needsUpdate = true;
    return texture;
  }

  for (let cz = 0; cz < CHUNKS_Z; cz += 1) {
    for (let cx = 0; cx < CHUNKS_X; cx += 1) {
      world.chunks.push(makeChunk(cx, cz));
    }
  }

  // ------------------------------------------------------------------- raycast

  /**
   * Amanatides–Woo voxel traversal. Returns the first solid block along the ray, the face it was
   * entered through, and the block id — everything mining and placing need.
   */
  world.raycast = function raycast(origin, direction, maxDistance) {
    let x = Math.floor(origin.x);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z);
    const dx = direction.x;
    const dy = direction.y;
    const dz = direction.z;
    const stepX = dx >= 0 ? 1 : -1;
    const stepY = dy >= 0 ? 1 : -1;
    const stepZ = dz >= 0 ? 1 : -1;
    const tDeltaX = dx === 0 ? Infinity : Math.abs(1 / dx);
    const tDeltaY = dy === 0 ? Infinity : Math.abs(1 / dy);
    const tDeltaZ = dz === 0 ? Infinity : Math.abs(1 / dz);
    let tMaxX = dx === 0 ? Infinity : (stepX > 0 ? x + 1 - origin.x : origin.x - x) * tDeltaX;
    let tMaxY = dy === 0 ? Infinity : (stepY > 0 ? y + 1 - origin.y : origin.y - y) * tDeltaY;
    let tMaxZ = dz === 0 ? Infinity : (stepZ > 0 ? z + 1 - origin.z : origin.z - z) * tDeltaZ;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let travelled = 0;

    while (travelled <= maxDistance) {
      const id = world.get(x, y, z);
      if (isSolid(id)) return { x, y, z, nx, ny, nz, id };
      if (tMaxX < tMaxY && tMaxX < tMaxZ) {
        travelled = tMaxX;
        x += stepX;
        tMaxX += tDeltaX;
        nx = -stepX;
        ny = 0;
        nz = 0;
      } else if (tMaxY < tMaxZ) {
        travelled = tMaxY;
        y += stepY;
        tMaxY += tDeltaY;
        nx = 0;
        ny = -stepY;
        nz = 0;
      } else {
        travelled = tMaxZ;
        z += stepZ;
        tMaxZ += tDeltaZ;
        nx = 0;
        ny = 0;
        nz = -stepZ;
      }
    }
    return null;
  };

  // ----------------------------------------------------------------- frame tick

  /** Rebuild a small budget of dirty chunks per frame so edits never stall the frame. */
  world.update = function update(dt, budget) {
    let rebuilt = 0;
    for (const chunk of world.chunks) {
      if (!chunk.dirty) continue;
      rebuildChunk(chunk);
      rebuilt += 1;
      if (rebuilt >= (budget || 2)) break;
    }
  };

  world.dispose = function dispose() {
    for (const chunk of world.chunks) {
      for (const mesh of chunk.meshes.values()) {
        chunk.group.remove(mesh);
        mesh.dispose();
      }
      if (chunk.crackMesh) {
        chunk.group.remove(chunk.crackMesh);
        chunk.crackMesh.dispose();
      }
    }
    for (const child of Array.from(world.group.children)) world.group.remove(child);
    // Face textures are cached per block id and reused by the next island, so only the
    // materials are disposed here.
    for (const faces of materials.values()) {
      for (const material of faces) material.dispose();
    }
    crystalMaterial.dispose();
    crystalGeometry.dispose();
    for (const sprite of glowSprites) sprite.material.dispose();
    lightCircleGeometry.dispose();
    lightCircleTexture.dispose();
    lightCircleMaterial.dispose();
    boxGeometry.dispose();
    glowTexture.dispose();
    glowBaseMaterial.dispose();
    crackTexture.dispose();
    crackMaterial.dispose();
  };

  generate();
  return world;
}
