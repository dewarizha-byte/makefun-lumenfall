// LUMENFALL, bootstrap: one scene, one island, one wanderer.
//
// This module wires the pieces together and runs the state machine (title -> play -> pause ->
// over), the pointer lock, the pool of point lights that the nearby lumen crystals shine through,
// mining and placing, the fall back into spawn and the loss when the spawn core has crumbled out
// of sight. Every rule lives in its own module; this is the table they are played on.

import { AIR, LUMEN, MAX_LIGHT, blockOf } from './blocks.js';
import {
  createWorld, WORLD_X, WORLD_Y, WORLD_Z,
} from './world.js';
import { createLumen } from './lumen.js';
import { createPlayer, PLAYER } from './player.js';
import { createInput } from './input.js';
import { createHud } from './hud.js';
import { createParticles } from './particles.js';
import { createAudio } from './audio.js';
import { createFog } from './fog.js';

const THREE = window.THREE;

const DEFAULT_SEED = 20261128;
const MOUSE_SENSITIVITY = 0.0022;
const LIGHT_POOL_SIZE = 8;
const FALL_LIMIT = -12;

function readSeed() {
  const param = new URLSearchParams(window.location.search).get('seed');
  if (param && /^\d+$/.test(param)) return Number(param) >>> 0;
  return DEFAULT_SEED;
}

function randomSeed() {
  return (Math.random() * 0xffffffff) >>> 0;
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
renderer.toneMappingExposure = 1.12;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x03060a);
scene.fog = new THREE.FogExp2(0x04090e, 0.052);

const camera = new THREE.PerspectiveCamera(74, window.innerWidth / window.innerHeight, 0.06, 150);
camera.rotation.order = 'YXZ';

// A cold, almost-dead sky bounce is all the island gets without a crystal in sight.
const sky = new THREE.HemisphereLight(0x2c4557, 0x04060a, 0.62);
scene.add(sky);

const lightPool = [];
for (let i = 0; i < LIGHT_POOL_SIZE; i += 1) {
  const light = new THREE.PointLight(0x86ffe2, 0, 20, 2);
  light.position.set(0, -100, 0);
  scene.add(light);
  lightPool.push(light);
}

const highlight = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1.006, 1.006, 1.006)),
  new THREE.LineBasicMaterial({ color: 0xa8ffe9, transparent: true, opacity: 0.9, fog: true }),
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
let mineClock = 0;
let placeClock = 0;
let plantedTotal = 0;
let survived = 0;

const lookDir = new THREE.Vector3();
const eye = new THREE.Vector3();
const ranked = [];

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
    if (d2 < 34 * 34) ranked.push({ x, y, z, d2, power: world.light[index] });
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
    light.intensity = 0.2 + (entry.power / MAX_LIGHT) * 1.5;
    light.distance = 12 + (entry.power / MAX_LIGHT) * 9;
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

  // A block cracking under the dark throws a little dust; a block that finally falls bursts apart.
  world.onCrack = (x, y, z, id) => {
    particles.crack(x + 0.5, y + 0.5, z + 0.5, blockOf(id).color);
    if (Math.random() < 0.12) audio.crack();
  };
  world.onCrumble = (x, y, z, id) => {
    particles.burst(x + 0.5, y + 0.5, z + 0.5, blockOf(id).color, 9, 2.1);
  };

  // The light pass redraws its own changed chunks, so this only refreshes the point lights.
  world.onLightChanged = () => {
    if (!world) return;
    updateLights();
  };

  player = createPlayer(world, world.spawn);
  lumen.recompute(0, player.pos);
  updateLights();

  hud.setSeed(seed);
  hud.buildHotbar(player.state.inventory, player.state.selected);

  mineClock = 0;
  placeClock = 0;
  lightClock = 0;
  plantedTotal = 0;
  survived = 0;
  highlight.visible = false;
}

// ------------------------------------------------------------- player verbs

function inBounds(x, y, z) {
  return x >= 0 && x < WORLD_X && y >= 0 && y < WORLD_Y && z >= 0 && z < WORLD_Z;
}

function mine(hit) {
  if (!hit) return;
  const block = blockOf(hit.id);
  if (!block.solid) return;
  if (!world.setBlock(hit.x, hit.y, hit.z, AIR)) return;
  player.add(block.drop, 1);
  particles.burst(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5, block.color, 8, 1.6);
  if (block.glow) audio.harvest();
  else audio.blockBreak();
  // The light field catches up on its own next tick; the block itself vanishes this frame.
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
  if (id === LUMEN) {
    plantedTotal += 1;
    audio.plant();
    lumen.recompute(0, player.pos);
    hud.toast('LUMEN PLANTED — THE LIGHT HOLDS');
  }
}

// -------------------------------------------------------------------- state

function lockPointer() {
  try {
    const request = canvas.requestPointerLock();
    if (request && typeof request.catch === 'function') request.catch(() => {});
  } catch (error) {
    hud.toast('CLICK THE ISLAND TO CAPTURE THE MOUSE');
  }
}

function beginPlay() {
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
  startWorld(randomSeed());
  gameOverScreen.classList.add('hidden');
  titleScreen.classList.add('hidden');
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

// --------------------------------------------------------------------- tick

function tickPlaying(dt) {
  survived += dt;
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

  mineClock -= dt;
  placeClock -= dt;
  const wantsMine = actions.breakClicks > 0 || (input.isMouseDown(0) && mineClock <= 0);
  if (wantsMine && hit) {
    mine(hit);
    mineClock = 0.19;
  }
  const wantsPlace = actions.placeClicks > 0 || (input.isMouseDown(2) && placeClock <= 0);
  if (wantsPlace) {
    place(hit);
    placeClock = 0.23;
  }

  lumen.update(dt, player.pos);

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
    lightClock = 0.3;
  }

  const stats = lumen.stats;
  const dx = player.pos.x - world.spawn.x;
  const dz = player.pos.z - world.spawn.z;
  hud.update({
    score: stats.score,
    lumen: player.state.inventory[LUMEN] || 0,
    vitality: stats.vitality,
    light: stats.lightAtPlayer,
    core: stats.coreRatio,
    far: dx * dx + dz * dz > 18 * 18,
    inventory: player.state.inventory,
    selected: player.state.selected,
  });

  if (lumen.isDarkVictory(player.pos)) gameOver();
}

function tickTitle(dt) {
  titleTime += dt;
  const spawn = world.spawn;
  const angle = titleTime * 0.1;
  const radius = 17;
  camera.position.set(
    spawn.x + Math.cos(angle) * radius,
    spawn.y + 7.5 + Math.sin(titleTime * 0.17) * 1.3,
    spawn.z + Math.sin(angle) * radius,
  );
  camera.lookAt(spawn.x - 1.5, spawn.y + 2.4, spawn.z);
  lightClock -= dt;
  if (lightClock <= 0) {
    updateLights();
    lightClock = 0.3;
  }
}

function frame(now) {
  const raw = (now - lastFrame) / 1000;
  lastFrame = now;
  const dt = Math.min(0.05, raw > 0 ? raw : 1 / 60);

  if (state === 'playing') tickPlaying(dt);
  else if (state === 'title') tickTitle(dt);

  if (world) world.update(state === 'playing' ? dt : 0, 4);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

// --------------------------------------------------------------------- boot

startWorld(seed);
hud.setSeed(seed);
state = 'title';
requestAnimationFrame(frame);
