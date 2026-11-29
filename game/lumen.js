// The dark, and the light that holds it back.
// LUMENFALL: light field flood, block aging, crumble, growth, player-facing light meter
//
// Every third of a second this module floods a light field out from every lumen crystal — a
// six-way breadth-first walk where air costs one level per step and solid rock costs three. Then
// it walks the island to age the darkness: lit blocks are alive and reset their timer, unlit blocks
// crack in visible stages and finally crumble into the void.
//
// Crystals the island grew burn down as the island ages. Crystals the player plants burn at full
// strength forever. That is the whole pressure of LUMENFALL: the island only stays if somebody
// keeps feeding it light.

import {
  AIR, MOSS, LOAM, LUMEN, MAX_LIGHT, LIGHT_ALIVE, DARK_GRACE_LIT, DARK_GRACE_DARK,
  isSolid,
} from './blocks.js';
import { WORLD_X, WORLD_Y, WORLD_Z, CHUNK, CHUNKS_X } from './world.js';

const SX = WORLD_X;
const SY = WORLD_Y;
const SZ = WORLD_Z;
const PLANE = SX * SZ;
const VOLUME = PLANE * SY;

/** How often the light field and decay timers refresh, in seconds. */
const TICK = 0.32;
/** A natural crystal loses one light level this often. */
const BURN_DOWN_EVERY = 30;
/** The spawn core may lose this share of its blocks before the run is lost. */
const CORE_LOST_TO_LOSE = 0.72;
/** The player must be this far from the shrine for the core's collapse to go unseen. */
const FAR_ENOUGH = 16;
/** Decay shares at which a block throws crack dust. */
const CRACK_STAGES = [0.24, 0.5, 0.76];
/** A cave-in is spread across ticks instead of dropping the island in one frame. */
const MAX_CRUMBLES_PER_TICK = 110;
/** Cap crack particles during a mass collapse. */
const MAX_CRACKS_PER_TICK = 14;
/** Extra, hashed seconds on an unlit block's first grace. */
const GRACE_STAGGER = 46;
/** A planted lumen (or a soil block it grew) pushes out one new block this often. */
const GROWTH_EVERY = 11;
/** How far a planted crystal's soil can spread in total, so growth stays a slow argument. */
const MAX_GROWN = 120;
/** At most this many growths are committed per light tick. */
const MAX_GROWTH_PER_TICK = 2;

export function createLumen(world) {
  const natural = new Set(world.naturalLumen);
  const buckets = [];
  for (let level = 0; level <= MAX_LIGHT; level += 1) buckets.push([]);
  const crumbleList = [];
  // Soil grown from planted lumen. Each grown block is a new growth source, so the lit edge of
  // the island slowly walks outward — the only thing in the game that adds ground.
  const grownCells = new Set();
  const growthTimers = new Map();
  let growthSequence = 0;
  const prevLight = new Uint8Array(VOLUME);
  const changedChunks = new Set();

  const stats = {
    score: 0,
    living: 0,
    alive: 0,
    vitality: 0,
    lumen: 0,
    planted: 0,
    grown: 0,
    lightAtPlayer: 0,
    coreRatio: 1,
    naturalPower: MAX_LIGHT,
  };

  let timer = TICK;
  let version = 0;

  function naturalPower() {
    return Math.max(0, MAX_LIGHT - Math.floor(world.age / BURN_DOWN_EVERY));
  }

  function chunkOf(index) {
    const x = index % SX;
    const z = Math.floor(index / SX) % SZ;
    return Math.floor(z / CHUNK) * CHUNKS_X + Math.floor(x / CHUNK);
  }

  /** Find one air cell beside a growth source and turn it into new soil. */
  function growFrom(index, playerPos) {
    const x = index % SX;
    const z = Math.floor(index / SX) % SZ;
    const y = Math.floor(index / PLANE);
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const offset = growthSequence % 4;
    growthSequence += 1;

    for (let d = 0; d < 4; d += 1) {
      const [dx, dz] = dirs[(d + offset) % 4];
      for (let dy = 0; dy >= -1; dy -= 1) {
        const nx = x + dx;
        const ny = y + dy;
        const nz = z + dz;
        if (nx < 0 || nx >= SX || nz < 0 || nz >= SZ || ny < 1 || ny >= SY - 1) continue;
        const target = (ny * SZ + nz) * SX + nx;
        if (world.data[target] !== AIR) continue;
        if (world.core.has(target)) continue;
        if (playerPos) {
          const px = playerPos.x - (nx + 0.5);
          const pz = playerPos.z - (nz + 0.5);
          const py = playerPos.y + 0.9 - (ny + 0.5);
          if (px * px + pz * pz < 1.4 && Math.abs(py) < 1.7) continue;
        }
        // New soil must touch something solid, so growth creeps along the island rather than
        // appearing in mid-air.
        let supported = false;
        if (nx > 0 && isSolid(world.get(nx - 1, ny, nz))) supported = true;
        if (!supported && nx < SX - 1 && isSolid(world.get(nx + 1, ny, nz))) supported = true;
        if (!supported && nz > 0 && isSolid(world.get(nx, ny, nz - 1))) supported = true;
        if (!supported && nz < SZ - 1 && isSolid(world.get(nx, ny, nz + 1))) supported = true;
        if (!supported && isSolid(world.get(nx, ny - 1, nz))) supported = true;
        if (!supported) continue;

        // A grown block with open sky above becomes mossy; buried growth stays loam.
        const id = world.get(nx, ny + 1, nz) === AIR ? MOSS : LOAM;
        if (!world.setBlock(nx, ny, nz, id)) continue;
        grownCells.add(target);
        growthTimers.set(target, 0);
        if (typeof world.onGrow === 'function') world.onGrow(nx, ny, nz, id);
        return true;
      }
    }
    return false;
  }

  function relax(index, level) {
    if (level <= 0) return;
    if (level > world.light[index]) {
      world.light[index] = level;
      buckets[level].push(index);
    }
  }

  function neighbourDrain(index, offset) {
    return world.data[index + offset] === AIR ? 1 : 3;
  }

  /**
   * Recompute the light field, age every dark block by `elapsed` seconds, crumble the ones whose
   * grace ran out, refresh the score, and ask the renderer for the chunks that changed.
   */
  function recompute(elapsed, playerPos) {
    const { light, data, litEver, darkTimer, crumbleT } = world;
    const power = naturalPower();

    prevLight.set(light);
    light.fill(0);
    changedChunks.clear();
    world.lumenCells.length = 0;

    for (const index of natural) {
      if (data[index] !== LUMEN) natural.delete(index);
    }

    // Sources: planted lumen always burn at full strength; grown ones dim with the island.
    let lumenCount = 0;
    let plantedCount = 0;
    for (let index = 0; index < VOLUME; index += 1) {
      if (data[index] !== LUMEN) continue;
      lumenCount += 1;
      const grown = natural.has(index);
      if (!grown) plantedCount += 1;
      world.lumenCells.push(index);
      const level = grown ? power : MAX_LIGHT;
      if (level > light[index]) {
        light[index] = level;
        buckets[level].push(index);
      }
    }

    // Six-way flood, from brightest to darkest.
    for (let level = MAX_LIGHT; level > 0; level -= 1) {
      const bucket = buckets[level];
      for (let b = 0; b < bucket.length; b += 1) {
        const index = bucket[b];
        if (light[index] !== level) continue;
        const x = index % SX;
        const z = Math.floor(index / SX) % SZ;
        const y = Math.floor(index / PLANE);
        if (x > 0) relax(index - 1, level - neighbourDrain(index, -1));
        if (x < SX - 1) relax(index + 1, level - neighbourDrain(index, 1));
        if (z > 0) relax(index - SX, level - neighbourDrain(index, -SX));
        if (z < SZ - 1) relax(index + SX, level - neighbourDrain(index, SX));
        if (y > 0) relax(index - PLANE, level - neighbourDrain(index, -PLANE));
        if (y < SY - 1) relax(index + PLANE, level - neighbourDrain(index, PLANE));
      }
      bucket.length = 0;
    }

    // Age the darkness, count the living, and collect everything that has finished fading.
    crumbleList.length = 0;
    let living = 0;
    let alive = 0;
    let cracks = 0;
    for (let index = 0; index < VOLUME; index += 1) {
      const id = data[index];
      if (id === AIR) continue;
      alive += 1;

      const level = light[index];
      if (level !== prevLight[index]) changedChunks.add(chunkOf(index));

      if (level >= LIGHT_ALIVE) {
        living += 1;
        litEver[index] = 1;
        darkTimer[index] = 0;
        if (crumbleT[index] !== 0) {
          crumbleT[index] = 0;
          changedChunks.add(chunkOf(index));
        }
        continue;
      }

      // Never-lit rock gets a long, hashed grace so the island erodes raggedly. Rock that has
      // lost its light goes quickly — that is the cost of letting a crystal die.
      const grace = litEver[index]
        ? DARK_GRACE_LIT
        : DARK_GRACE_DARK + ((index * 2654435761) % GRACE_STAGGER);
      const age = darkTimer[index] + elapsed;
      darkTimer[index] = age;

      if (age >= grace) {
        if (crumbleT[index] !== 255) {
          crumbleT[index] = 255;
          changedChunks.add(chunkOf(index));
        }
        crumbleList.push(index);
        continue;
      }

      const before = crumbleT[index];
      const next = Math.min(254, Math.floor((age / grace) * 255));
      if (next !== before) {
        crumbleT[index] = next;
        // The renderer only hears about visible stage edges, not every timer step.
        if ((next >> 5) !== (before >> 5)) changedChunks.add(chunkOf(index));
      }
      const beforeShare = before / 255;
      const nextShare = next / 255;
      let cracked = false;
      for (let c = 0; c < CRACK_STAGES.length; c += 1) {
        if (beforeShare < CRACK_STAGES[c] && nextShare >= CRACK_STAGES[c]) cracked = true;
      }
      if (cracked) {
        const x = index % SX;
        const z = Math.floor(index / SX) % SZ;
        const y = Math.floor(index / PLANE);
        if (cracks < MAX_CRACKS_PER_TICK && typeof world.onCrack === 'function') {
          cracks += 1;
          world.onCrack(x, y, z, id);
        }
      }
    }

    // Crumble only a slice at a time; the rest keep their timer for the next tick.
    let crumbled = 0;
    for (let c = 0; c < crumbleList.length && crumbled < MAX_CRUMBLES_PER_TICK; c += 1) {
      const index = crumbleList[c];
      const id = data[index];
      if (id === AIR) continue;
      // A crystal's own cell is always lit, so only a burnt-out grown crystal can fall.
      if (id === LUMEN && natural.has(index) && power > 0) continue;
      const x = index % SX;
      const z = Math.floor(index / SX) % SZ;
      const y = Math.floor(index / PLANE);
      natural.delete(index);
      world.setBlock(x, y, z, AIR);
      if (id === LUMEN) lumenCount -= 1;
      crumbled += 1;
      if (typeof world.onCrumble === 'function') world.onCrumble(x, y, z, id);
    }

    // Growth: planted lumen roots outward into the void, and every new soil block can root again.
    // Nothing else in LUMENFALL adds ground, so this is the only way the island grows.
    for (const index of grownCells) {
      const grownId = data[index];
      if (grownId !== MOSS && grownId !== LOAM) {
        grownCells.delete(index);
        growthTimers.delete(index);
      }
    }
    const sources = [];
    for (let i = 0; i < world.lumenCells.length; i += 1) {
      const index = world.lumenCells[i];
      if (!natural.has(index)) sources.push(index);
    }
    for (const index of grownCells) sources.push(index);
    let growths = 0;
    for (let s = 0; s < sources.length && growths < MAX_GROWTH_PER_TICK; s += 1) {
      const index = sources[s];
      if (light[index] < LIGHT_ALIVE) continue;
      const waited = (growthTimers.get(index) || 0) + elapsed;
      if (waited < GROWTH_EVERY) {
        growthTimers.set(index, waited);
        continue;
      }
      growthTimers.set(index, 0);
      if (grownCells.size >= MAX_GROWN) continue;
      if (growFrom(index, playerPos)) growths += 1;
    }

    // Light actually reaching the player's head, for the HUD meter.
    let playerLight = 0;
    if (playerPos) {
      const px = Math.floor(playerPos.x);
      const pz = Math.floor(playerPos.z);
      const py = Math.floor(playerPos.y + 1.4);
      for (let dy = -1; dy <= 2; dy += 1) {
        for (let dz = -2; dz <= 2; dz += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            const sample = world.lightAt(px + dx, py + dy, pz + dz);
            if (sample > playerLight) playerLight = sample;
          }
        }
      }
    }

    stats.living = living;
    stats.alive = alive;
    stats.vitality = world.totalBlocks > 0 ? Math.min(1, living / world.totalBlocks) : 0;
    stats.lumen = lumenCount;
    stats.planted = plantedCount;
    stats.grown = grownCells.size;
    stats.score = living + plantedCount * 40 + grownCells.size * 15;
    stats.lightAtPlayer = playerLight;
    stats.naturalPower = power;
    stats.coreRatio = world.coreTotal > 0 ? world.core.size / world.coreTotal : 1;
    version += 1;

    world.applyLighting(changedChunks);
    if (typeof world.onLightChanged === 'function') world.onLightChanged();
  }

  /** Age the island. Called every frame while playing; recomputes on its own clock. */
  function update(dt, playerPos) {
    timer += dt;
    if (timer < TICK) return;
    const elapsed = timer;
    timer = 0;
    recompute(elapsed, playerPos);
  }

  /** True when the spawn core is gone and the player is too far away to have seen it happen. */
  function isDarkVictory(pos) {
    if (!pos || world.coreTotal === 0) return false;
    if (world.core.size / world.coreTotal > 1 - CORE_LOST_TO_LOSE) return false;
    const dx = pos.x - world.spawn.x;
    const dz = pos.z - world.spawn.z;
    return dx * dx + dz * dz > FAR_ENOUGH * FAR_ENOUGH;
  }

  return {
    natural,
    stats,
    update,
    recompute,
    isDarkVictory,
    naturalPower,
    get version() {
      return version;
    },
  };
}
