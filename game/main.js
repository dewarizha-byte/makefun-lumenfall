// LUMENFALL, phase 1.
//
// One scene, one island, one wanderer. This module wires the pieces together and runs the state
// machine (title -> play -> pause -> over), the pointer lock, the pool of point lights the nearby
// crystals shine through, mining and placing, and the three deterministic screenshot scenes.
//
// Every rule lives in its own module; this is the table they are played on.

import {
  AIR, LUMEN, STONE, LOAM, BARK, MAX_LIGHT, HOTBAR, blockOf,
} from './blocks.js';
import {
  createWorld, WORLD_X, WORLD_Y, WORLD_Z, blockIndex,
} from './world.js';
import { createLumen } from './lumen.js';
import { createPlayer, PLAYER } from './player.js';
import { createInput } from './input.js';
import { createHud } from './hud.js';
import { createParticles } from './particles.js';
import { createAudio } from './audio.js';
import { createFog } from './fog.js';

const THREE = window.THREE;

const DEFAULT_SEED = 7;
const MOUSE_SENSITIVITY = 0.0022;
const LIGHT_POOL_SIZE = 10;
const FALL_LIMIT = -18;
const LIGHT_REFRESH_EVERY = 0.28;

const params = new URLSearchParams(window.location.search);
// Screenshot modes. ?shot=start|play|end stages a deterministic scene and sets
// window.__shotReady once the frame has actually been rendered.
const SHOT_PARAM = params.get('shot');
const SHOT_MODE = SHOT_PARAM === 'start' || SHOT_PARAM === 'play'
  || SHOT_PARAM === 'build' || SHOT_PARAM === 'end'
  ? SHOT_PARAM
  : null;
if (SHOT_MODE) document.body.classList.add('shot-mode');

/** A lit trail for the play screenshot, walking away from the shrine. */
const SHOT_PATH = [
  [33, 23], [30, 20], [26, 18], [21, 18], [17, 21], [14, 25], [12, 30], [12, 35],
];

function readSeed() {
  const value = params.get('seed');
  if (value && /^\d+$/.test(value)) return Number(value) >>> 0;
  return DEFAULT_SEED;
}

function randomSeed() {
  return (Math.random() * 0xffffffff) >>> 0;
}

function fract(value) {
  return value - Math.floor(value);
}

// ------------------------------------------------------------------ renderer

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputEncoding = THREE.sRGBEncoding;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x020507);
scene.fog = new THREE.FogExp2(0x03090b, 0.032);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 170);
camera.rotation.order = 'YXZ';

// The island gets only the faintest cold sky bounce; every real light must be earned.
const sky = new THREE.HemisphereLight(0x3a5560, 0x070a0c, 0.9);
scene.add(sky);

const lightPool = [];
for (let i = 0; i < LIGHT_POOL_SIZE; i += 1) {
  const light = new THREE.PointLight(0x6bffd6, 0, 22, 2);
  light.position.set(0, -100, 0);
  scene.add(light);
  lightPool.push(light);
}

const highlight = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1.006, 1.006, 1.006)),
  new THREE.LineBasicMaterial({ color: 0xa9ffea, transparent: true, opacity: 0.92, fog: true }),
);
highlight.visible = false;
scene.add(highlight);

const particles = createParticles(scene);
const audio = createAudio();
createFog();

// ------------------------------------------------------------------- wiring

const input = createInput(canvas);
const hud = createHud();

const titleScreen = document.getElementById('title-screen');
const pauseScreen = document.getElementById('pause-screen');
const gameOverScreen = document.getElementById('gameover-screen');

let state = 'boot';
let seed = readSeed();
let world = null;
let lumen = null;
let player = null;
let lastFrame = performance.now();
let titleTime = 0;
let lightClock = 0;
let placeClock = 0;
let plantedTotal = 0;
let survived = 0;
let lumenDirty = false;
let shotReady = false;
let shotFrames = 0;

const mining = { key: '', progress: 0 };
const lookDir = new THREE.Vector3();
const ranked = [];
const shotBuildEye = new THREE.Vector3();
const shotBuildFocus = new THREE.Vector3();

window.__shotReady = false;

// ------------------------------------------------------------------- lights

function updateLights() {
  if (!world || !player) return;
  const cells = world.lumenCells;
  const px = player.pos.x;
  const py = player.pos.y + 1.4;
  const pz = player.pos.z;
  ranked.length = 0;
  for (let i = 0; i < cells.length; i += 1) {
    const index = cells[i];
    const x = index % WORLD_X;
    const z = Math.floor(index / WORLD_X) % WORLD_Z;
    const y = Math.floor(index / (WORLD_X * WORLD_Z));
    const dx = x + 0.5 - px;
    const dy = y + 0.5 - py;
    const dz = z + 0.5 - pz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < 38 * 38) ranked.push({ x, y, z, d2, power: world.light[index] });
  }
  ranked.sort((a, b) => a.d2 - b.d2);
  for (let i = 0; i < lightPool.length; i += 1) {
    const light = lightPool[i];
    const entry = ranked[i];
    if (!entry || entry.power <= 0) {
      light.intensity = 0;
      continue;
    }
    light.position.set(entry.x + 0.5, entry.y + 0.5, entry.z + 0.5);
    light.intensity = 0.04 + (entry.power / MAX_LIGHT) * 0.16;
    light.distance = 4 + (entry.power / MAX_LIGHT) * 5;
  }
}

// ------------------------------------------------------------------- island

function disposeWorld() {
  if (!world) return;
  scene.remove(world.group);
  world.dispose();
  world = null;
  lumen = null;
  player = null;
}

function startWorld(nextSeed) {
  disposeWorld();
  seed = nextSeed;
  world = createWorld(seed);
  scene.add(world.group);

  lumen = createLumen(world);

  // A block cracking in the dark throws a little dust; a block that finally fails bursts apart.
  world.onCrack = (x, y, z, id) => {
    if (SHOT_MODE) return;
    particles.crack(x + 0.5, y + 0.5, z + 0.5, blockOf(id).dust);
    if (Math.random() < 0.1) audio.crack();
  };
  world.onCrumble = (x, y, z, id) => {
    if (SHOT_MODE) return;
    particles.burst(x + 0.5, y + 0.5, z + 0.5, blockOf(id).dust, 9, 1.9);
    if (Math.random() < 0.14) audio.crumble();
  };
  world.onLightChanged = () => {
    if (!world) return;
    updateLights();
  };

  player = createPlayer(world, world.spawn);
  world.age = 0;
  lumen.recompute(0, player.pos);
  updateLights();

  hud.setSeed(seed);
  hud.buildHotbar(player.state.inventory, player.state.selected);

  mining.key = '';
  mining.progress = 0;
  placeClock = 0;
  lightClock = 0;
  plantedTotal = 0;
  survived = 0;
  lumenDirty = false;
  highlight.visible = false;
}

// -------------------------------------------------------------- player verbs

function inBounds(x, y, z) {
  return x >= 0 && x < WORLD_X && y >= 0 && y < WORLD_Y && z >= 0 && z < WORLD_Z;
}

function mine(hit) {
  if (!hit) return;
  const block = blockOf(hit.id);
  if (!block.solid) return;
  if (!world.setBlock(hit.x, hit.y, hit.z, AIR)) return;
  player.add(block.drop, 1);
  particles.burst(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5, block.dust, 9, 1.7);
  if (block.glow) audio.harvest();
  else audio.blockBreak();
  world.clearMining();
  mining.key = '';
  mining.progress = 0;
  lumenDirty = true;
}

function place(hit) {
  if (!hit) return;
  const x = hit.x + hit.nx;
  const y = hit.y + hit.ny;
  const z = hit.z + hit.nz;
  if (!inBounds(x, y, z)) return;
  const id = player.selectedBlock();
  const block = blockOf(id);
  if (world.get(x, y, z) !== AIR) return;
  if (player.intersectsCell(x, y, z)) return;
  if (player.countOf(id) <= 0) {
    hud.toast(`NO ${block.name.toUpperCase()} LEFT — MINE SOME`);
    return;
  }
  if (!world.setBlock(x, y, z, id)) return;
  player.take(id);
  audio.place();
  lumenDirty = true;
  if (id === LUMEN) {
    plantedTotal += 1;
    audio.plant();
    hud.toast('LUMEN PLANTED — THE LIGHT HOLDS');
  }
}

// -------------------------------------------------------------------- states

function lockPointer() {
  try {
    const request = canvas.requestPointerLock();
    if (request && typeof request.catch === 'function') request.catch(() => {});
  } catch (error) {
    hud.toast('CLICK THE ISLAND TO CAPTURE THE MOUSE');
  }
}

function beginPlay() {
  if (SHOT_MODE || state !== 'title') return;
  audio.start();
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  gameOverScreen.classList.add('hidden');
  hud.show();
  state = 'playing';
  input.clear();
  lastFrame = performance.now();
  hud.toast('PLANT LUMEN TO HOLD THE DARK');
  lockPointer();
}

function pause() {
  if (state !== 'playing') return;
  state = 'paused';
  input.clear();
  pauseScreen.classList.remove('hidden');
}

function resume() {
  if (state !== 'paused') return;
  pauseScreen.classList.add('hidden');
  state = 'playing';
  lastFrame = performance.now();
  lockPointer();
}

function gameOver() {
  if (state === 'over') return;
  state = 'over';
  input.clear();
  highlight.visible = false;
  if (document.pointerLockElement) document.exitPointerLock();
  hud.setGameOverStats({
    living: lumen ? lumen.stats.living : 0,
    planted: plantedTotal,
    survived,
  });
  audio.lose();
  gameOverScreen.classList.remove('hidden');
  hud.hide();
}

function restart() {
  if (SHOT_MODE) return;
  startWorld(randomSeed());
  gameOverScreen.classList.add('hidden');
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  hud.show();
  state = 'playing';
  input.clear();
  lastFrame = performance.now();
  lockPointer();
}

document.getElementById('play-button').addEventListener('click', beginPlay);
document.getElementById('resume-button').addEventListener('click', resume);
document.getElementById('restart-button').addEventListener('click', restart);

canvas.addEventListener('click', () => {
  if (state === 'playing' && !input.isLocked()) lockPointer();
});

document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) return;
  if (state === 'playing') pause();
});

document.addEventListener('pointerlockerror', () => {
  if (state === 'playing') hud.toast('CLICK THE ISLAND TO CAPTURE THE MOUSE');
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
});

// -------------------------------------------------------------- framing shots

function frameIsland(angle, radius, height) {
  const spawn = world.spawn;
  camera.position.set(
    spawn.x + Math.cos(angle) * radius,
    spawn.y + height,
    spawn.z + Math.sin(angle) * radius,
  );
  camera.lookAt(spawn.x - 1.5, spawn.y + 2.6, spawn.z);
}

/** Plant one crystal on the first free cell above the ground at x,z. */
function plantLumenOnSurface(x, z) {
  const top = world.surfaceAt(x, z);
  if (top < 1) return false;
  for (let y = top + 1; y >= Math.max(1, top - 2); y -= 1) {
    if (world.get(x, y, z) === AIR && world.isSolid(x, y - 1, z)) {
      return world.setBlock(x, y, z, LUMEN);
    }
  }
  return false;
}

/** Plant crystals along the play shot's trail. */
function paintShotLumen() {
  for (const [x, z] of SHOT_PATH) plantLumenOnSurface(x, z);
}

/** Pre-crack a deterministic scattering of unlit surface blocks for the play screenshot. */
function seedShotCracks() {
  let placed = 0;
  for (let z = 3; z < WORLD_Z - 3 && placed < 70; z += 2) {
    for (let x = 3; x < WORLD_X - 3 && placed < 70; x += 3) {
      if (fract(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) > 0.45) continue;
      const y = world.surfaceAt(x, z);
      if (y < 1 || world.lightAt(x, y, z) > 0) continue;
      const index = blockIndex(x, y, z);
      world.crumbleT[index] = 80 + Math.floor(fract(Math.sin(x * 3.7 + z * 9.1) * 9142.3) * 90);
      placed += 1;
    }
  }
  for (const chunk of world.chunks) chunk.dirty = true;
  world.applyLighting(null);
}

function beginShotPlay() {
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  gameOverScreen.classList.add('hidden');
  hud.show();
  state = 'playing';

  world.age = 36;
  paintShotLumen();
  player.state.inventory[LUMEN] = 4;
  player.state.selected = HOTBAR.indexOf(LUMEN);
  player.state.yaw = 0.9;
  player.state.pitch = -0.06;
  lumen.recompute(0, player.pos);
  seedShotCracks();
  updateLights();
  hud.buildHotbar(player.state.inventory, player.state.selected);

  const stats = lumen.stats;
  hud.update({
    score: stats.score,
    lumen: player.state.inventory[LUMEN] || 0,
    planted: stats.planted,
    vitality: stats.vitality,
    light: stats.lightAtPlayer,
    core: stats.coreRatio,
    far: false,
    inventory: player.state.inventory,
    selected: player.state.selected,
  });
}

/** Carve the rim away and darken the crystals so the ending has an island to mourn. */
function erodeIsland() {
  for (let z = 0; z < WORLD_Z; z += 1) {
    for (let x = 0; x < WORLD_X; x += 1) {
      const edge = Math.min(x, z, WORLD_X - 1 - x, WORLD_Z - 1 - z);
      const cut = fract(Math.sin(x * 127.1 + z * 311.7) * 43758.5453);
      const threshold = edge < 5 ? 0.78 : edge < 9 ? 0.42 : 0.05;
      if (cut >= threshold) continue;
      const dx = x - (WORLD_X >> 1);
      const dz = z - (WORLD_Z >> 1);
      if (dx * dx + dz * dz < 8 * 8) continue;
      for (let y = WORLD_Y - 1; y >= 3; y -= 1) {
        const index = blockIndex(x, y, z);
        if (world.data[index] !== AIR) world.data[index] = AIR;
      }
    }
  }
  for (const chunk of world.chunks) chunk.dirty = true;
}

function beginShotEnd() {
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  hud.hide();
  state = 'over';

  world.age = 210;
  erodeIsland();
  lumen.recompute(0, player.pos);
  frameIsland(2.42, 21, 9.5);

  const stats = lumen.stats;
  hud.setGameOverStats({
    living: stats.living,
    planted: 7,
    survived: 252,
  });
  gameOverScreen.classList.remove('hidden');
}

/** Raise a small lit outpost on the dark side of the shrine for the build screenshot. */
function buildShotOutpost() {
  const ox = 45;
  const oz = 39;
  const half = 3;
  let ground = 0;
  for (let dz = -half; dz <= half; dz += 1) {
    for (let dx = -half; dx <= half; dx += 1) {
      ground = Math.max(ground, world.surfaceAt(ox + dx, oz + dz));
    }
  }
  if (ground < 6) ground = Math.max(12, Math.floor(player.pos.y - 1.02));
  const y0 = ground + 1;

  const set = (x, y, z, id) => {
    if (inBounds(x, y, z)) world.setBlock(x, y, z, id);
  };

  // A broad platform for the outpost.
  for (let dz = -half; dz <= half; dz += 1) {
    for (let dx = -half; dx <= half; dx += 1) {
      set(ox + dx, y0 - 1, oz + dz, STONE);
      set(ox + dx, y0, oz + dz, LOAM);
    }
  }

  // Back wall two high with a window, side walls two high, a low front with a doorway.
  for (let dx = -half; dx <= half; dx += 1) {
    set(ox + dx, y0 + 1, oz - half, LOAM);
    if (dx !== 0) set(ox + dx, y0 + 2, oz - half, LOAM);
  }
  for (let dz = -2; dz <= 2; dz += 1) {
    set(ox - half, y0 + 1, oz + dz, LOAM);
    set(ox + half, y0 + 1, oz + dz, LOAM);
    set(ox - half, y0 + 2, oz + dz, LOAM);
    set(ox + half, y0 + 2, oz + dz, LOAM);
  }
  for (let dx = -half; dx <= half; dx += 1) {
    if (Math.abs(dx) <= 1) continue;
    set(ox + dx, y0 + 1, oz + half, LOAM);
  }

  // Lamps on the four wall tops, two against the back wall, one in the middle.
  for (const [dx, dz] of [[-half, -half], [half, -half], [-half, half], [half, half]]) {
    set(ox + dx, y0 + 3, oz + dz, LUMEN);
  }
  set(ox - 2, y0 + 1, oz - 2, LUMEN);
  set(ox + 2, y0 + 1, oz - 2, LUMEN);
  set(ox, y0 + 1, oz, LUMEN);

  // A lit approach leading out from the shrine.
  for (const [x, z] of [[36, 34], [38, 35], [40, 36], [42, 37]]) plantLumenOnSurface(x, z);

  shotBuildEye.set(ox + 7, y0 + 5.5, oz + 7.5);
  shotBuildFocus.set(ox - 0.5, y0 + 1.2, oz);
}

function beginShotBuild() {
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  gameOverScreen.classList.add('hidden');
  hud.show();
  state = 'playing';

  world.age = 25;
  buildShotOutpost();
  player.state.inventory[LUMEN] = 6;
  player.state.selected = HOTBAR.indexOf(LUMEN);
  lumen.recompute(0, player.pos);
  seedShotCracks();
  updateLights();
  hud.buildHotbar(player.state.inventory, player.state.selected);
  camera.position.copy(shotBuildEye);
  camera.lookAt(shotBuildFocus);

  const stats = lumen.stats;
  hud.update({
    score: stats.score,
    lumen: player.state.inventory[LUMEN] || 0,
    planted: stats.planted,
    vitality: stats.vitality,
    light: stats.lightAtPlayer,
    core: stats.coreRatio,
    far: false,
    inventory: player.state.inventory,
    selected: player.state.selected,
  });
}

function tickShotBuild() {
  camera.position.copy(shotBuildEye);
  camera.lookAt(shotBuildFocus);
  const stats = lumen.stats;
  hud.update({
    score: stats.score,
    lumen: player.state.inventory[LUMEN] || 0,
    planted: stats.planted,
    vitality: stats.vitality,
    light: stats.lightAtPlayer,
    core: stats.coreRatio,
    far: false,
    inventory: player.state.inventory,
    selected: player.state.selected,
  });
}

function tickShotPlay() {
  // A low three-quarter view lets the trail, the shrine and the phosphor trees read together
  // while keeping the island's edge against the void.
  camera.position.set(41, 37, 16);
  camera.lookAt(30, 27, 31);
  const stats = lumen.stats;
  hud.update({
    score: stats.score,
    lumen: player.state.inventory[LUMEN] || 0,
    planted: stats.planted,
    vitality: stats.vitality,
    light: stats.lightAtPlayer,
    core: stats.coreRatio,
    far: false,
    inventory: player.state.inventory,
    selected: player.state.selected,
  });
}

// --------------------------------------------------------------------- tick

function tickPlaying(dt) {
  survived += dt;
  world.age += dt;
  particles.update(dt);

  const look = input.consumeLook();
  if (look.dx !== 0 || look.dy !== 0) player.look(look.dx, look.dy, MOUSE_SENSITIVITY);

  const actions = input.consumeActions();
  if (actions.slot >= 0) player.select(actions.slot);
  if (actions.slotDelta !== 0) player.cycle(actions.slotDelta);

  player.update(dt, {
    forward: input.isDown('KeyW') || input.isDown('ArrowUp'),
    back: input.isDown('KeyS') || input.isDown('ArrowDown'),
    left: input.isDown('KeyA') || input.isDown('ArrowLeft'),
    right: input.isDown('KeyD') || input.isDown('ArrowRight'),
    jump: input.isDown('Space'),
    sprint: input.isDown('ShiftLeft') || input.isDown('ShiftRight'),
  });
  player.applyCamera(camera);

  lookDir.set(0, 0, -1).applyEuler(camera.rotation).normalize();
  const hit = world.raycast(camera.position, lookDir, PLAYER.reach);
  if (hit) {
    highlight.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
    highlight.visible = true;
  } else {
    highlight.visible = false;
  }

  // Mining is held: a click starts a crack, holding finishes it. Letting go lets the crack fade
  // slowly instead of snapping away, so a few quick clicks still add up.
  const targetKey = hit ? `${hit.x},${hit.y},${hit.z}` : '';
  if (targetKey !== mining.key) {
    mining.key = targetKey;
    mining.progress = 0;
    world.clearMining();
  }
  const digging = !!hit && (input.isMouseDown(0) || actions.breakClicks > 0);
  if (digging) {
    if (actions.breakClicks > 0) mining.progress += 0.5;
    if (input.isMouseDown(0)) mining.progress += dt / Math.max(0.08, blockOf(hit.id).hardness);
    if (mining.progress >= 1) {
      mine(hit);
    } else {
      world.setMining(hit.x, hit.y, hit.z, mining.progress);
    }
  } else if (mining.progress > 0) {
    mining.progress = Math.max(0, mining.progress - dt * 1.4);
    if (mining.progress > 0 && hit) {
      world.setMining(hit.x, hit.y, hit.z, mining.progress);
    } else {
      mining.progress = 0;
      world.clearMining();
    }
  } else if (world.mining.index >= 0) {
    world.clearMining();
  }

  placeClock -= dt;
  const wantsPlace = actions.placeClicks > 0 || (input.isMouseDown(2) && placeClock <= 0);
  if (wantsPlace && hit) {
    place(hit);
    placeClock = 0.22;
  }

  lumen.update(dt, player.pos);
  if (lumenDirty) {
    lumenDirty = false;
    lumen.recompute(0, player.pos);
    updateLights();
  }

  if (player.pos.y < FALL_LIMIT) {
    if (player.respawn()) {
      hud.toast('THE DARK SPAT YOU BACK TO THE LIGHT');
      lumen.recompute(0, player.pos);
    } else {
      gameOver();
      return;
    }
  }

  lightClock -= dt;
  if (lightClock <= 0) {
    updateLights();
    lightClock = LIGHT_REFRESH_EVERY;
  }

  const stats = lumen.stats;
  const dx = player.pos.x - world.spawn.x;
  const dz = player.pos.z - world.spawn.z;
  hud.update({
    score: stats.score,
    lumen: player.state.inventory[LUMEN] || 0,
    planted: stats.planted,
    vitality: stats.vitality,
    light: stats.lightAtPlayer,
    core: stats.coreRatio,
    far: dx * dx + dz * dz > 17 * 17,
    inventory: player.state.inventory,
    selected: player.state.selected,
  });

  if (lumen.isDarkVictory(player.pos)) gameOver();
}

function tickTitle(dt) {
  if (SHOT_MODE !== 'start') titleTime += dt;
  const angle = titleTime * 0.11;
  frameIsland(angle, 18, 7.8);
  lightClock -= dt;
  if (lightClock <= 0) {
    updateLights();
    lightClock = LIGHT_REFRESH_EVERY;
  }
}

function frame(now) {
  const raw = (now - lastFrame) / 1000;
  lastFrame = now;
  const dt = Math.min(0.05, raw > 0 ? raw : 1 / 60);

  if (SHOT_MODE === 'play') tickShotPlay();
  else if (SHOT_MODE === 'build') tickShotBuild();
  else if (SHOT_MODE === 'end') frameIsland(2.42, 21, 9.5);
  else if (SHOT_MODE === 'start') tickTitle(0);
  else if (state === 'playing') tickPlaying(dt);
  else if (state === 'title') tickTitle(dt);

  if (world && state === 'playing' && !SHOT_MODE) world.update(dt, 2);

  renderer.render(scene, camera);

  if (SHOT_MODE && !shotReady) {
    shotFrames += 1;
    // Two rendered frames let the browser finish laying out the staged screen.
    if (shotFrames >= 2) {
      shotReady = true;
      window.__shotReady = true;
    }
  }

  requestAnimationFrame(frame);
}

// --------------------------------------------------------------------- boot

startWorld(seed);
hud.setSeed(seed);

if (SHOT_MODE === 'play') {
  beginShotPlay();
} else if (SHOT_MODE === 'build') {
  beginShotBuild();
} else if (SHOT_MODE === 'end') {
  beginShotEnd();
} else {
  state = 'title';
  if (SHOT_MODE === 'start') titleTime = 1.7;
  tickTitle(0);
}

requestAnimationFrame(frame);
