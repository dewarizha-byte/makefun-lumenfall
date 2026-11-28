// The wanderer: a box body that walks, jumps and falls through the voxel grid, stops against every
// solid block axis by axis, keeps the pouch of blocks, and carries the camera.
//
// Physics is stepped at a fixed small size so a fast fall cannot tunnel through the island; the
// player is drawn nowhere — the camera is the body's eye.

import {
  HOTBAR, LOAM, STONE, MOSS, DEEPSTONE, LUMEN, blockOf,
} from './blocks.js';

const THREE = window.THREE;

export const PLAYER = {
  radius: 0.31,
  height: 1.78,
  eye: 1.62,
  speed: 5.2,
  sprint: 7.5,
  jump: 8.9,
  gravity: 30,
  reach: 6.2,
};

const START_INVENTORY = {
  [LOAM]: 32, [STONE]: 24, [MOSS]: 12, [DEEPSTONE]: 8, [LUMEN]: 2,
};

export function createPlayer(world, spawn) {
  const pos = new THREE.Vector3(spawn.x, spawn.y, spawn.z);
  const vel = new THREE.Vector3();
  const state = {
    yaw: spawn.yaw || 0,
    pitch: spawn.pitch || 0,
    onGround: false,
    selected: 0,
    inventory: { ...START_INVENTORY },
    walking: false,
  };

  function eyePosition(target) {
    return target.set(pos.x, pos.y + PLAYER.eye, pos.z);
  }

  function collides(x, y, z) {
    const r = PLAYER.radius;
    const minX = Math.floor(x - r + 1e-5);
    const maxX = Math.floor(x + r - 1e-5);
    const minY = Math.floor(y + 1e-5);
    const maxY = Math.floor(y + PLAYER.height - 1e-5);
    const minZ = Math.floor(z - r + 1e-5);
    const maxZ = Math.floor(z + r - 1e-5);
    for (let by = minY; by <= maxY; by += 1) {
      for (let bz = minZ; bz <= maxZ; bz += 1) {
        for (let bx = minX; bx <= maxX; bx += 1) {
          if (world.isSolid(bx, by, bz)) return true;
        }
      }
    }
    return false;
  }

  function look(dx, dy, sensitivity) {
    state.yaw -= dx * sensitivity;
    state.pitch -= dy * sensitivity;
    const limit = Math.PI / 2 - 0.02;
    state.pitch = Math.max(-limit, Math.min(limit, state.pitch));
    // keep yaw bounded so it never drifts into precision trouble over a long session
    if (state.yaw > Math.PI) state.yaw -= Math.PI * 2;
    if (state.yaw < -Math.PI) state.yaw += Math.PI * 2;
  }

  /** Does a would-be placed block overlap the body? Then it may not be placed. */
  function intersectsCell(x, y, z) {
    const r = PLAYER.radius;
    return x + 1 > pos.x - r && x < pos.x + r
      && y + 1 > pos.y && y < pos.y + PLAYER.height
      && z + 1 > pos.z - r && z < pos.z + r;
  }

  function select(index) {
    if (index < 0 || index >= HOTBAR.length) return;
    state.selected = index;
  }

  function cycle(delta) {
    const next = (state.selected + delta) % HOTBAR.length;
    state.selected = next < 0 ? next + HOTBAR.length : next;
  }

  function selectedBlock() {
    return HOTBAR[state.selected];
  }

  function countOf(id) {
    return state.inventory[id] || 0;
  }

  function add(id, amount) {
    state.inventory[id] = (state.inventory[id] || 0) + amount;
  }

  function take(id) {
    if (countOf(id) <= 0) return false;
    state.inventory[id] -= 1;
    return true;
  }

  function update(dt, move) {
    const forward = (move.forward ? 1 : 0) - (move.back ? 1 : 0);
    const strafe = (move.right ? 1 : 0) - (move.left ? 1 : 0);
    const speed = move.sprint ? PLAYER.sprint : PLAYER.speed;

    let wishX = 0;
    let wishZ = 0;
    if (forward !== 0 || strafe !== 0) {
      const sin = Math.sin(state.yaw);
      const cos = Math.cos(state.yaw);
      wishX = -sin * forward + cos * strafe;
      wishZ = -cos * forward - sin * strafe;
      const length = Math.hypot(wishX, wishZ) || 1;
      wishX = (wishX / length) * speed;
      wishZ = (wishZ / length) * speed;
    }
    // Snappy on the ground, floaty in the air, like any good block sandbox.
    vel.x = wishX;
    vel.z = wishZ;
    state.walking = (forward !== 0 || strafe !== 0) && state.onGround;

    if (move.jump && state.onGround) {
      vel.y = PLAYER.jump;
      state.onGround = false;
    }

    const steps = Math.max(1, Math.ceil(dt * 120));
    const h = dt / steps;
    for (let step = 0; step < steps; step += 1) {
      const nx = pos.x + vel.x * h;
      pos.x = nx;
      if (collides(pos.x, pos.y, pos.z)) {
        pos.x = nx - vel.x * h;
        vel.x = 0;
      }

      const nz = pos.z + vel.z * h;
      pos.z = nz;
      if (collides(pos.x, pos.y, pos.z)) {
        pos.z = nz - vel.z * h;
        vel.z = 0;
      }

      vel.y = Math.max(-42, vel.y - PLAYER.gravity * h);
      const ny = pos.y + vel.y * h;
      state.onGround = false;
      pos.y = ny;
      if (collides(pos.x, pos.y, pos.z)) {
        pos.y = ny - vel.y * h;
        if (vel.y < 0) state.onGround = true;
        vel.y = 0;
      }
    }

    // A block placed or crumbled around the body: nudge free rather than stay embedded.
    if (collides(pos.x, pos.y, pos.z)) pos.y += 1;
  }

  /** Put the body back on top of whatever is left at spawn. False if there is nothing left. */
  function respawn() {
    const x = world.spawn.x;
    const z = world.spawn.z;
    const surface = world.surfaceAt(Math.floor(x), Math.floor(z));
    if (surface < 0) return false;
    pos.set(x, surface + 1.02, z);
    vel.set(0, 0, 0);
    state.onGround = false;
    return true;
  }

  function applyCamera(camera) {
    camera.position.set(pos.x, pos.y + PLAYER.eye, pos.z);
    camera.rotation.set(state.pitch, state.yaw, 0, 'YXZ');
  }

  return {
    pos,
    vel,
    state,
    eyePosition,
    look,
    intersectsCell,
    select,
    cycle,
    selectedBlock,
    countOf,
    add,
    take,
    update,
    respawn,
    applyCamera,
    blockName(id) {
      return blockOf(id).name;
    },
  };
}
