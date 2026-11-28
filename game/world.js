// The island of LUMENFALL: seeded terrain generation, the floating rock, deep cave pockets with
// lumen veins, and the chunked renderer (one InstancedMesh per block kind per 16x16 chunk).
//
// The world also owns the light field and the darkness timers that the lumen module fills in, so a
// block's colour and its slow crumble can be drawn without asking any other module. Nothing here
// knows about the player, the HUD or time-of-day: it is the stage, not the play.

import {
  AIR, MOSS, LOAM, STONE, DEEPSTONE, LUMEN, BLOCKS, MAX_LIGHT, isSolid,
} from './blocks.js';

const THREE = window.THREE;

export const WORLD_X = 64;
export const WORLD_Y = 48;
export const WORLD_Z = 64;
export const CHUNK = 16;
export const CHUNKS_X = WORLD_X / CHUNK;
export const CHUNKS_Z = WORLD_Z / CHUNK;

const SX = WORLD_X;
const SY = WORLD_Y;
const SZ = WORLD_Z;
const VOLUME = SX * SY * SZ;

/** Flat index of a cell, the one order every array here uses. */
export function blockIndex(x, y, z) {
  return (y * SZ + z) * SX + x;
}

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

function smoothstep(edge0, edge1, x) {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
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
  return valueNoise(x * 0.055, z * 0.055, seed) * 0.6
    + valueNoise(x * 0.115, z * 0.115, seed + 7) * 0.27
    + valueNoise(x * 0.24, z * 0.24, seed + 19) * 0.13;
}

function makeGlowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(214, 255, 244, 1)');
  gradient.addColorStop(0.22, 'rgba(99, 255, 214, 0.72)');
  gradient.addColorStop(0.58, 'rgba(38, 190, 158, 0.16)');
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

function makeBlockMaterial(block) {
  if (block.glow) {
    return new THREE.MeshLambertMaterial({
      color: 0x0d2b26,
      emissive: block.color,
      emissiveIntensity: 0.95,
      fog: true,
    });
  }
  return new THREE.MeshLambertMaterial({ color: 0xffffff, fog: true });
}

/**
 * Build one island. Generation is complete before the first frame: data, natural lumen positions,
 * the spawn point and the core's block set all exist when this returns.
 */
export function createWorld(seed) {
  const data = new Uint8Array(VOLUME);
  const light = new Uint8Array(VOLUME);
  const litEver = new Uint8Array(VOLUME);
  const darkTimer = new Float32Array(VOLUME);
  const crumbleT = new Uint8Array(VOLUME);
  const heights = new Int16Array(SX * SZ);

  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  const dummy = new THREE.Object3D();
  const tint = new THREE.Color(0x3a1020);
  const tmpColor = new THREE.Color();

  const materials = new Map();
  for (const block of BLOCKS) {
    if (block.id !== AIR) materials.set(block.id, makeBlockMaterial(block));
  }

  const glowTexture = makeGlowTexture();
  const glowBaseMaterial = new THREE.SpriteMaterial({
    map: glowTexture,
    color: 0x9bffe4,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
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
    spawn: { x: 32, y: 24, z: 32, yaw: Math.PI / 2 },
    onLightChanged: null,
    onCrack: null,
    onCrumble: null,
  };

  world.group.add(world.glowGroup);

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
      if (isSolid(world.get(x, y, z))) return y;
    }
    return -1;
  };

  /** Mark a block changed and queue its chunk for a rebuild; core blocks leave the core set. */
  world.setBlock = function setBlock(x, y, z, id) {
    if (!inBounds(x, y, z)) return false;
    const index = (y * SZ + z) * SX + x;
    if (data[index] === id) return false;
    data[index] = id;
    if (id !== AIR) {
      // A freshly placed block starts its life with a clean slate.
      litEver[index] = 0;
      darkTimer[index] = 0;
      crumbleT[index] = 0;
    }
    if (world.core.has(index)) world.core.delete(index);
    const chunk = world.chunks[(Math.floor(z / CHUNK) * CHUNKS_X) + Math.floor(x / CHUNK)];
    if (chunk) chunk.dirty = true;
    return true;
  };

  world.isCore = function isCore(x, y, z) {
    return world.core.has((y * SZ + z) * SX + x);
  };

  // ------------------------------------------------------------- generation

  function carveSphere(cx, cy, cz, radius) {
    const r = Math.ceil(radius);
    for (let dy = -r; dy <= r; dy += 1) {
      for (let dz = -r; dz <= r; dz += 1) {
        for (let dx = -r; dx <= r; dx += 1) {
          if (dx * dx + dy * dy * 1.35 + dz * dz > radius * radius) continue;
          const x = cx + dx;
          const y = cy + dy;
          const z = cz + dz;
          if (!inBounds(x, y, z) || y < 2) continue;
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

    // A ragged floating island: high in the middle, thinning to nothing at the rim.
    for (let z = 0; z < SZ; z += 1) {
      for (let x = 0; x < SX; x += 1) {
        const edge = Math.max(Math.abs(x - SX / 2), Math.abs(z - SZ / 2)) / (SX / 2);
        const inside = 1 - smoothstep(0.62, 0.99, edge);
        if (inside <= 0.015) {
          heights[z * SX + x] = -1;
          continue;
        }
        const n = fbm(x, z, seed);
        const h = Math.max(4, Math.round(8 + inside * 15 + (n - 0.5) * 11 * inside));
        heights[z * SX + x] = h;
        const depth = 5 + Math.floor(rand() * 8);
        const bottom = Math.max(0, h - depth);
        for (let y = bottom; y <= h; y += 1) {
          let id = STONE;
          if (y === h) id = MOSS;
          else if (y > h - 3) id = LOAM;
          else if (y < 11) id = DEEPSTONE;
          data[(y * SZ + z) * SX + x] = id;
        }
      }
    }

    // Cave pockets, each a knot of three carved blobs. They hide the lumen veins.
    const caves = [];
    for (let c = 0; c < 6; c += 1) {
      let cx = 10 + Math.floor(rand() * 44);
      let cz = 10 + Math.floor(rand() * 44);
      const cy = 6 + Math.floor(rand() * 9);
      for (let blob = 0; blob < 3; blob += 1) {
        const bx = cx + Math.round((rand() - 0.5) * 5);
        const by = cy + Math.round((rand() - 0.5) * 3);
        const bz = cz + Math.round((rand() - 0.5) * 5);
        carveSphere(bx, by, bz, 1.9 + rand() * 2.1);
      }
      caves.push({ x: cx, y: cy, z: cz });
    }

    // Embed glowing crystals in cave walls and floors, exposed to the cave air.
    for (const cave of caves) {
      let placed = 0;
      for (let tries = 0; tries < 500 && placed < 7; tries += 1) {
        const x = cave.x + Math.round((rand() - 0.5) * 11);
        const y = cave.y + Math.round((rand() - 0.5) * 7);
        const z = cave.z + Math.round((rand() - 0.5) * 11);
        if (!inBounds(x, y, z) || y < 2) continue;
        const index = (y * SZ + z) * SX + x;
        if (data[index] === AIR || data[index] === LUMEN) continue;
        if (!hasAirNeighbour(x, y, z)) continue;
        data[index] = LUMEN;
        placed += 1;
      }
    }

    // A few shards on the surface, so the first walk has a direction to follow.
    const shardSpots = [
      [14, 15], [48, 18], [21, 47], [44, 45], [17, 30],
    ];
    for (const [x, z] of shardSpots) {
      const top = world.surfaceAt(x, z);
      if (top > 1) {
        const y = top + 1;
        if (world.get(x, y, z) === AIR) data[(y * SZ + z) * SX + x] = LUMEN;
      }
    }

    // Flatten a small shelf for the spawn and raise the core crystal at its middle.
    const centreX = 32;
    const centreZ = 32;
    const ground = world.surfaceAt(centreX, centreZ);
    const shelfY = Math.max(6, ground);
    for (let dz = -5; dz <= 5; dz += 1) {
      for (let dx = -5; dx <= 5; dx += 1) {
        if (dx * dx + dz * dz > 26) continue;
        const x = centreX + dx;
        const z = centreZ + dz;
        if (!inBounds(x, shelfY, z)) continue;
        for (let y = shelfY + 1; y < SY; y += 1) {
          const index = (y * SZ + z) * SX + x;
          if (data[index] !== AIR) data[index] = AIR;
        }
        for (let y = Math.max(0, shelfY - 3); y <= shelfY; y += 1) {
          const index = (y * SZ + z) * SX + x;
          if (y === shelfY) data[index] = MOSS;
          else if (data[index] === AIR) data[index] = y === shelfY - 1 ? LOAM : STONE;
        }
      }
    }

    const beacon = [
      [0, 1, 0], [0, 2, 0], [0, 3, 0],
      [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1],
    ];
    for (const [dx, dy, dz] of beacon) {
      const index = ((shelfY + dy) * SZ + (centreZ + dz)) * SX + (centreX + dx);
      data[index] = LUMEN;
    }

    world.spawn = {
      x: centreX + 4.5,
      y: shelfY + 1,
      z: centreZ + 0.5,
      yaw: Math.PI / 2,
      pitch: -0.12,
    };

    // The spawn core: every solid block on the shelf around the crystal.
    world.core.clear();
    for (let dz = -7; dz <= 7; dz += 1) {
      for (let dx = -7; dx <= 7; dx += 1) {
        if (dx * dx + dz * dz > 49) continue;
        for (let dy = -2; dy <= 1; dy += 1) {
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

    // Remember which crystals the island grew: their light will fade with time, while a crystal
    // the player plants burns at full strength forever.
    world.naturalLumen.length = 0;
    let solidCount = 0;
    for (let index = 0; index < VOLUME; index += 1) {
      if (data[index] === LUMEN) world.naturalLumen.push(index);
      if (data[index] !== AIR) solidCount += 1;
    }
    // The denominator of the HUD's vitality bar: how much island there was before the dark.
    world.totalBlocks = solidCount;
  }

  // ----------------------------------------------------------------- chunks

  function makeChunk(cx, cz) {
    const chunk = {
      cx,
      cz,
      group: new THREE.Group(),
      meshes: new Map(),
      dirty: false,
      seeded: false,
    };
    world.group.add(chunk.group);
    return chunk;
  }

  function ensureMesh(chunk, type, needed) {
    let mesh = chunk.meshes.get(type);
    const capacity = mesh ? mesh.instanceMatrix.count : 0;
    if (mesh && needed <= capacity) return mesh;
    if (mesh) {
      chunk.group.remove(mesh);
      mesh.dispose();
    }
    const cap = Math.max(needed, 24);
    mesh = new THREE.InstancedMesh(boxGeometry, materials.get(type), cap);
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Allocate the colour buffer now so setColorAt never has to grow it mid-frame.
    mesh.setColorAt(0, tmpColor.setRGB(1, 1, 1));
    if (mesh.instanceColor) mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    chunk.group.add(mesh);
    chunk.meshes.set(type, mesh);
    return mesh;
  }

  function exposed(x, y, z) {
    if (y + 1 >= SY) return true;
    return world.get(x + 1, y, z) === AIR || world.get(x - 1, y, z) === AIR
      || world.get(x, y + 1, z) === AIR || world.get(x, y - 1, z) === AIR
      || world.get(x, y, z + 1) === AIR || world.get(x, y, z - 1) === AIR;
  }

  const visibleScratch = new Uint32Array(CHUNK * CHUNK * SY);

  function rebuildChunk(chunk) {
    const x0 = chunk.cx * CHUNK;
    const z0 = chunk.cz * CHUNK;
    const counts = new Uint32Array(BLOCKS.length);
    let visible = 0;
    let z;
    let x;
    let y;

    // One walk finds every block with a face in the air and remembers it for the fill pass.
    for (z = z0; z < z0 + CHUNK; z += 1) {
      for (x = x0; x < x0 + CHUNK; x += 1) {
        for (y = 0; y < SY; y += 1) {
          const index = (y * SZ + z) * SX + x;
          const id = data[index];
          if (id === AIR || !exposed(x, y, z)) continue;
          visibleScratch[visible] = index;
          visible += 1;
          counts[id] += 1;
        }
      }
    }

    for (let id = 1; id < BLOCKS.length; id += 1) {
      let mesh = chunk.meshes.get(id);
      if (counts[id] > 0) mesh = ensureMesh(chunk, id, counts[id]);
      if (mesh) mesh.count = 0;
    }

    const cursor = new Uint32Array(BLOCKS.length);
    for (let v = 0; v < visible; v += 1) {
      const index = visibleScratch[v];
      const id = data[index];
      const mesh = chunk.meshes.get(id);
      if (!mesh) continue;
      const slot = cursor[id];
      if (slot >= mesh.instanceMatrix.count) continue;
      cursor[id] = slot + 1;
      z = Math.floor(index / SX) % SZ;
      y = Math.floor(index / (SX * SZ));
      x = index % SX;

      const block = BLOCKS[id];
      const progress = block.glow ? 0 : crumbleT[index] / 255;
      // Quantised into seven visible stages: the block shrinks and sinks in steps, so decay reads
      // as cracking apart rather than a smooth squash. Crack particles fire at the stage edges.
      const stage = Math.floor(progress * 7) / 7;
      const shrink = 1 - stage * 0.34;
      const sink = block.glow ? 0 : stage * 0.48;
      const jitter = stage > 0 ? (hash3(x, y, z) - 0.5) * 0.1 * stage : 0;

      dummy.position.set(x + 0.5 + jitter, y + 0.5 - sink, z + 0.5 - jitter * 0.7);
      dummy.rotation.set(0, jitter * 0.6, 0);
      dummy.scale.set(shrink, shrink, shrink);
      dummy.updateMatrix();
      mesh.setMatrixAt(slot, dummy.matrix);

      if (block.glow) {
        tmpColor.setRGB(1, 1, 1);
      } else {
        const level = Math.min(MAX_LIGHT, light[index]);
        const lit = 0.17 + 0.83 * Math.pow(level / MAX_LIGHT, 0.72);
        const variation = 0.87 + hash3(x, y, z) * 0.26;
        tmpColor.setHex(block.color).multiplyScalar(lit * variation * (1 - stage * 0.5));
        if (stage > 0) tmpColor.lerp(tint, stage * 0.65);
      }
      mesh.setColorAt(slot, tmpColor);
    }


    for (let id = 1; id < BLOCKS.length; id += 1) {
      const mesh = chunk.meshes.get(id);
      if (!mesh) continue;
      mesh.count = cursor[id];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    chunk.dirty = false;
    chunk.seeded = true;
  }

  world.rebuildChunk = function rebuild(x, z) {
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
   * Redraw only what a light update touched. The first call builds every chunk (nothing is on
   * screen yet); afterwards only the given chunks and any the player edited are rebuilt.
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
    syncGlows();
    if (typeof world.onMeshesReady === 'function') world.onMeshesReady();
  };

  // Soft additive halos over every living crystal, pooled so rebuilds allocate nothing.
  const glowSprites = [];
  function syncGlows() {
    const cells = world.lumenCells;
    for (let i = 0; i < cells.length; i += 1) {
      const index = cells[i];
      let sprite = glowSprites[i];
      if (!sprite) {
        sprite = new THREE.Sprite(glowBaseMaterial.clone());
        sprite.renderOrder = 2;
        world.glowGroup.add(sprite);
        glowSprites[i] = sprite;
      }
      const x = index % SX;
      const z = Math.floor(index / SX) % SZ;
      const y = Math.floor(index / (SX * SZ));
      const power = light[index];
      sprite.position.set(x + 0.5, y + 0.5, z + 0.5);
      const size = 1.9 + (power / MAX_LIGHT) * 2.4;
      sprite.scale.set(size, size, 1);
      sprite.material.opacity = 0.16 + (power / MAX_LIGHT) * 0.44;
      sprite.visible = power > 1;
    }
    for (let i = cells.length; i < glowSprites.length; i += 1) glowSprites[i].visible = false;
  }

  for (let cz = 0; cz < CHUNKS_Z; cz += 1) {
    for (let cx = 0; cx < CHUNKS_X; cx += 1) {
      world.chunks.push(makeChunk(cx, cz));
    }
  }

  // --------------------------------------------------------------- raycast

  /**
   * Amanatides–Woo voxel traversal: which block a ray from `origin` along `direction` hits first,
   * and which face it entered through (the face's normal points back at the shooter).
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

  // ------------------------------------------------------------- frame tick

  world.update = function update(dt, budget) {
    world.age += dt;
    let rebuilt = 0;
    for (const chunk of world.chunks) {
      if (!chunk.dirty) continue;
      rebuildChunk(chunk);
      rebuilt += 1;
      if (rebuilt >= budget) break;
    }
  };

  world.dispose = function dispose() {
    for (const chunk of world.chunks) {
      for (const mesh of chunk.meshes.values()) {
        chunk.group.remove(mesh);
        mesh.dispose();
      }
    }
    for (const mesh of Array.from(world.group.children)) world.group.remove(mesh);
    for (const material of materials.values()) material.dispose();
    for (const sprite of glowSprites) sprite.material.dispose();
    boxGeometry.dispose();
    glowTexture.dispose();
    glowBaseMaterial.dispose();
  };

  generate();
  return world;
}
