// The wanderer.
// LUMENFALL: player body, walk/sprint/jump physics, inventory, camera
//
// A box body that walks, sprints and jumps through the voxel grid, refuses to pass through solid
// blocks axis by axis, and carries the pouch and the camera. Physics runs in small fixed steps so a
// fast fall can never tunnel through the island. The body is never drawn: the eye is the camera.

import {
  HOTBAR, LOAM, STONE, BARK, MOSS, LUMEN, blockOf,
} from './blocks.js';

const THREE = window.THREE;

export const PLAYER = {
  radius: 0.3,
  height: 1.78,
  eye: 1.6,
  speed: 5.3,
  sprint: 7.9,
  jump: 8.7,
  gravity: 28,
  reach: 6,
  step: 1 / 120,
};

const START_INVENTORY = {
  [LOAM]: 20,
  [STONE]: 24,
  [BARK]: 10,
  [MOSS]: 10,
  [LUMEN]: 3,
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
    walkTime: 0,
    coyote: 0,
    jumpHeld: false,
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
    const limit = Math.PI / 2 - 0.015;
    state.pitch = Math.max(-limit, Math.min(limit, state.pitch));
    if (state.yaw > Math.PI) state.yaw -= Math.PI * 2;
    if (state.yaw < -Math.PI) state.yaw += Math.PI * 2;
  }

  /** Would a block at this cell overlap the body? Used to refuse impossible placements. */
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

    // Ground movement is snappy; air control is deliberately weak.
    const control = state.onGround ? 12 : 3.52;
    const blend = Math.min(1, control * dt);
    vel.x += (wishX - vel.x) * blend;
    vel.z += (wishZ - vel.z) * blend;

    const wantsJump = !!move.jump;
    if (wantsJump && !state.jumpHeld && (state.onGround || state.coyote > 0)) {
      vel.y = PLAYER.jump;
      state.onGround = false;
      state.coyote = 0;
    }
    state.jumpHeld = wantsJump;

    const steps = Math.max(1, Math.min(10, Math.ceil(dt / PLAYER.step)));
    const h = dt / steps;

    for (let step = 0; step < steps; step += 1) {
      const nx = pos.x + vel.x * h;
      if (!collides(nx, pos.y, pos.z)) {
        pos.x = nx;
      } else {
        vel.x = 0;
      }

      const nz = pos.z + vel.z * h;
      if (!collides(pos.x, pos.y, nz)) {
        pos.z = nz;
      } else {
        vel.z = 0;
      }

      vel.y = Math.max(-44, vel.y - PLAYER.gravity * h);
      const ny = pos.y + vel.y * h;
      if (!collides(pos.x, ny, pos.z)) {
        pos.y = ny;
        state.onGround = false;
      } else {
        if (vel.y < 0) state.onGround = true;
        vel.y = 0;
      }

      state.coyote = state.onGround ? 0.11 : Math.max(0, state.coyote - h);
    }

    const moving = (forward !== 0 || strafe !== 0) && state.onGround;
    state.walking = moving;
    if (moving) state.walkTime += dt * (move.sprint ? 11 : 8.5);
    else state.walkTime += dt * 2;

    // A block placed or crumbled around the body: nudge free instead of staying embedded.
    if (collides(pos.x, pos.y, pos.z)) pos.y += 1;
  }

  /** Put the body back on top of whatever is left at the shrine. False if nothing is left. */
  function respawn() {
    const x = world.spawn.x;
    const z = world.spawn.z;
    const surface = world.surfaceAt(Math.floor(x), Math.floor(z));
    if (surface < 0) return false;
    pos.set(x, surface + 1.02, z);
    vel.set(0, 0, 0);
    state.onGround = false;
    state.coyote = 0;
    return true;
  }

  function applyCamera(camera) {
    const bob = state.walking
      ? Math.sin(state.walkTime) * 0.028
      : 0;
    camera.position.set(pos.x, pos.y + PLAYER.eye + bob, pos.z);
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
