// The dark, and the light that holds it back.
//
// Every 0.3 seconds this module floods a light field out from every lumen crystal (a six-way
// breadth-first walk, one level per step), then walks the island to age the darkness: blocks with
// light are alive and reset their timer, blocks without it fade and finally crumble away. Crystals
// the island grew burn down over minutes; crystals the player plants never do. That is the whole
// pressure of LUMENFALL: the island only stays if somebody keeps feeding it light.

import {
  AIR, LUMEN, MAX_LIGHT, LIGHT_ALIVE, DARK_GRACE_LIT, DARK_GRACE_DARK,
} from './blocks.js';
import { WORLD_X, WORLD_Y, WORLD_Z } from './world.js';

const SX = WORLD_X;
const SY = WORLD_Y;
const SZ = WORLD_Z;
const PLANE = SX * SZ;
const VOLUME = PLANE * SY;
/** How often the light field and the crumble timers are refreshed, in seconds. */
const TICK = 0.35;
/** A natural crystal loses one light level this often. */
const BURN_DOWN_EVERY = 30;
/** The core must lose this share of its blocks before anyone can call it taken. */
const CORE_LOST_TO_LOSE = 0.75;
/** The player must be this far from spawn for the core to be lost unseen. */
const FAR_ENOUGH = 18;

export function createLumen(world) {
  const natural = new Set(world.naturalLumen);
  const buckets = [];
  for (let level = 0; level <= MAX_LIGHT; level += 1) buckets.push([]);
  const crumbleList = [];
  const stats = {
    score: 0,
    living: 0,
    lumen: 0,
    planted: 0,
    lightAtPlayer: 0,
    coreRatio: 1,
    naturalPower: MAX_LIGHT,
  };
  let timer = TICK;
  let version = 0;

  function naturalPower() {
    return Math.max(0, MAX_LIGHT - Math.floor(world.age / BURN_DOWN_EVERY));
  }

  function relax(index, level) {
    if (level <= 0) return;
    if (level > world.light[index]) {
      world.light[index] = level;
      buckets[level].push(index);
    }
  }

  /**
   * Recompute the light field, age every dark block by `elapsed` seconds, crumble the ones whose
   * grace ran out, refresh the score, and ask the renderer to redraw the light.
   */
  function recompute(elapsed, playerPos) {
    const { light, data, litEver, darkTimer, crumbleT } = world;
    const power = naturalPower();

    light.fill(0);
    world.lumenCells.length = 0;
    for (const index of natural) {
      if (data[index] !== LUMEN) natural.delete(index);
    }

    // Sources: a player's lumen always burns at full strength, a grown one dims with the island.
    for (let index = 0; index < VOLUME; index += 1) {
      if (data[index] !== LUMEN) continue;
      world.lumenCells.push(index);
      const level = natural.has(index) ? power : MAX_LIGHT;
      if (level > light[index]) {
        light[index] = level;
        buckets[level].push(index);
      }
    }

    // Six-way flood. Air carries light one level per step; solid rock drinks twice as much, so a
    // crystal lights its cave and the few blocks of wall around it, never the whole island.
    for (let level = MAX_LIGHT; level > 0; level -= 1) {
      const bucket = buckets[level];
      for (let b = 0; b < bucket.length; b += 1) {
        const index = bucket[b];
        if (light[index] !== level) continue;
        const x = index % SX;
        const z = Math.floor(index / SX) % SZ;
        const y = Math.floor(index / PLANE);
        if (x > 0) relax(index - 1, level - (data[index - 1] === AIR ? 1 : 2));
        if (x < SX - 1) relax(index + 1, level - (data[index + 1] === AIR ? 1 : 2));
        if (z > 0) relax(index - SX, level - (data[index - SX] === AIR ? 1 : 2));
        if (z < SZ - 1) relax(index + SX, level - (data[index + SX] === AIR ? 1 : 2));
        if (y > 0) relax(index - PLANE, level - (data[index - PLANE] === AIR ? 1 : 2));
        if (y < SY - 1) relax(index + PLANE, level - (data[index + PLANE] === AIR ? 1 : 2));
      }
      bucket.length = 0;
    }

    // Age the darkness, count the living and collect everything that has finished fading.
    crumbleList.length = 0;
    let living = 0;
    let lumenCount = 0;
    for (let index = 0; index < VOLUME; index += 1) {
      const id = data[index];
      if (id === AIR) continue;
      if (data[index] === LUMEN) lumenCount += 1;
      const level = light[index];
      if (level >= LIGHT_ALIVE) {
        living += 1;
        litEver[index] = 1;
        darkTimer[index] = 0;
        crumbleT[index] = 0;
        continue;
      }
      // Never-lit rock gets a long, staggered grace: the island erodes in a slow ragged line
      // instead of vanishing all at once. Rock that has lost its light goes quickly.
      const grace = litEver[index]
        ? DARK_GRACE_LIT
        : DARK_GRACE_DARK + ((index * 2654435761) % 45);
      const age = darkTimer[index] + elapsed;
      darkTimer[index] = age;
      if (age >= grace) {
        crumbleList.push(index);
      } else {
        crumbleT[index] = Math.min(255, Math.floor((age / grace) * 255));
      }
    }

    for (const index of crumbleList) {
      const id = data[index];
      if (id === AIR) continue;
      // A lumen's own cell is always lit: only a burnt-out natural crystal may crumble.
      if (id === LUMEN && !(natural.has(index) && power <= 0)) continue;
      const x = index % SX;
      const z = Math.floor(index / SX) % SZ;
      const y = Math.floor(index / PLANE);
      natural.delete(index);
      world.setBlock(x, y, z, AIR);
      crumbleT[index] = 0;
      darkTimer[index] = 0;
      lumenCount -= 1;
    }

    // The light that actually reaches the player, for the HUD radius meter.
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
    stats.lumen = lumenCount;
    stats.planted = Math.max(0, lumenCount - natural.size);
    stats.score = living + lumenCount;
    stats.lightAtPlayer = playerLight;
    stats.naturalPower = power;
    stats.coreRatio = world.coreTotal > 0 ? world.core.size / world.coreTotal : 1;
    version += 1;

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
