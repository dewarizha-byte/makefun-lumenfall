// The dark, and the light that holds it back.
//
// Every 0.35 seconds this module floods a light field out from every lumen crystal (a six-way
// breadth-first walk, one level per step), then walks the island to age the darkness: blocks with
// light are alive and reset their timer, blocks without it fade and finally crumble away. Crystals
// the island grew burn down over minutes; crystals the player plants never do. That is the whole
// pressure of LUMENFALL: the island only stays if somebody keeps feeding it light.
//
// The renderer is told only about chunks whose light or crack stage actually changed, so a quiet
// tick costs a light pass and nothing else.

import {
  AIR, LUMEN, MAX_LIGHT, LIGHT_ALIVE, DARK_GRACE_LIT, DARK_GRACE_DARK,
} from './blocks.js';
import { WORLD_X, WORLD_Y, WORLD_Z, CHUNK, CHUNKS_X } from './world.js';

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
/** Crack dust fires when a block crosses these shares of its crumble timer. */
const CRACK_STAGES = [0.28, 0.57, 0.86];
/** A collapse is spread over several ticks instead of freezing one frame. */
const MAX_CRUMBLES_PER_TICK = 140;
/** Cap the crack dust events so a mass collapse does not turn into a particle fountain. */
const MAX_CRACKS_PER_TICK = 12;

export function createLumen(world) {
  const natural = new Set(world.naturalLumen);
  const buckets = [];
  for (let level = 0; level <= MAX_LIGHT; level += 1) buckets.push([]);
  const crumbleList = [];
  const prevLight = new Uint8Array(VOLUME);
  const changedChunks = new Set();
  const stats = {
    score: 0,
    living: 0,
    alive: 0,
    vitality: 1,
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

  function chunkOf(index) {
    const x = index % SX;
    const z = Math.floor(index / SX) % SZ;
    return Math.floor(z / CHUNK) * CHUNKS_X + Math.floor(x / CHUNK);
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
   * grace ran out, refresh the score, and redraw the chunks that changed.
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
    let alive = 0;
    let lumenCount = 0;
    let crackEvents = 0;
    for (let index = 0; index < VOLUME; index += 1) {
      const id = data[index];
      if (id === AIR) continue;
      alive += 1;
      if (id === LUMEN) lumenCount += 1;
      if (light[index] !== prevLight[index]) changedChunks.add(chunkOf(index));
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
        if (crumbleT[index] !== 255) {
          crumbleT[index] = 255;
          changedChunks.add(chunkOf(index));
        }
        crumbleList.push(index);
        continue;
      }

      const before = crumbleT[index];
      const next = Math.min(255, Math.floor((age / grace) * 255));
      if (next !== before) {
        crumbleT[index] = next;
        // The renderer only needs to hear about visible stage edges, not every timer step.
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
        if (crackEvents < MAX_CRACKS_PER_TICK && typeof world.onCrack === 'function') {
          crackEvents += 1;
          world.onCrack(x, y, z, id);
        }
      }
    }

    // Crumble only a slice at a time. The rest keep their full timer and are picked up next tick,
    // so a cave-in spreads through the island instead of dropping 200 blocks in one frame.
    let crumbled = 0;
    for (let c = 0; c < crumbleList.length && crumbled < MAX_CRUMBLES_PER_TICK; c += 1) {
      const index = crumbleList[c];
      const id = data[index];
      if (id === AIR) continue;
      // A lumen's own cell is always lit: only a burnt-out natural crystal may crumble.
      if (id === LUMEN && !(natural.has(index) && power <= 0)) continue;
      const x = index % SX;
      const z = Math.floor(index / SX) % SZ;
      const y = Math.floor(index / PLANE);
      natural.delete(index);
      changedChunks.add(chunkOf(index));
      world.setBlock(x, y, z, AIR);
      crumbleT[index] = 0;
      darkTimer[index] = 0;
      if (id === LUMEN) lumenCount -= 1;
      crumbled += 1;
      if (typeof world.onCrumble === 'function') world.onCrumble(x, y, z, id);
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
    stats.alive = alive;
    stats.vitality = world.totalBlocks > 0 ? Math.min(1, alive / world.totalBlocks) : 1;
    stats.lumen = lumenCount;
    stats.planted = Math.max(0, lumenCount - natural.size);
    stats.score = living + lumenCount;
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
