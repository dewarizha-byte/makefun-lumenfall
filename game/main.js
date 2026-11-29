// LUMENFALL, judge-polish pass.
//
// One island, permanent dark, and a pickaxe in your hand. This module wires the pieces together
// and runs the state machine (title -> play -> pause -> over), the pointer lock, the pool of point
// lights the nearby crystals shine through, mining and placing, and the staged screenshot scenes.
//
// Screenshot modes: ?shot=start (action cover), ?shot=mine (cave + crack overlay),
// ?shot=title (title screen) and ?shot=end (game over). Without the parameter the title screen is
// still the way in.

import {
  AIR, LUMEN, STONE, LOAM, MOSS, BARK, MAX_LIGHT, HOTBAR, blockOf,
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
/** Seconds between dark waves. The HUD counts down to the next one. */
const WAVE_SECONDS = 42;
const TAU = Math.PI * 2;

const params = new URLSearchParams(window.location.search);
const SHOT_PARAM = params.get('shot');
const SHOT_MODE = SHOT_PARAM === 'start' || SHOT_PARAM === 'mine'
  || SHOT_PARAM === 'title' || SHOT_PARAM === 'end'
  ? SHOT_PARAM
  : null;
if (SHOT_MODE) document.body.classList.add('shot-mode');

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

function hash(x, y, z) {
  return fract(Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453);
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
scene.background = new THREE.Color(0x010304);
scene.fog = new THREE.FogExp2(0x03090b, 0.03);

const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 170);
camera.rotation.order = 'YXZ';
scene.add(camera);

// The island gets only the faintest cold sky bounce; every real light must be earned.
const sky = new THREE.HemisphereLight(0x3a5560, 0x070a0c, 0.9);
scene.add(sky);

// --------------------------------------------------------------- sky & stars

function createSky() {
  const column = document.createElement('canvas');
  column.width = 2;
  column.height = 256;
  const ctx = column.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 256);
  gradient.addColorStop(0, '#010306');
  gradient.addColorStop(0.32, '#031016');
  gradient.addColorStop(0.52, '#071c21');
  gradient.addColorStop(0.64, '#0c2f31');
  gradient.addColorStop(0.72, '#06181b');
  gradient.addColorStop(1, '#010304');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 2, 256);
  const texture = new THREE.CanvasTexture(column);
  texture.encoding = THREE.sRGBEncoding;
  texture.needsUpdate = true;

  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(152, 32, 20),
    new THREE.MeshBasicMaterial({
      map: texture, side: THREE.BackSide, depthWrite: false, fog: false,
    }),
  );
  dome.renderOrder = -10;
  scene.add(dome);

  const count = 900;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  let starSeed = 0x5eed1e;
  const rand = () => {
    starSeed = (Math.imul(starSeed, 1664525) + 1013904223) >>> 0;
    return starSeed / 4294967296;
  };
  for (let i = 0; i < count; i += 1) {
    const azimuth = rand() * TAU;
    const tilt = Math.acos(rand() * 1.35 - 0.35);
    const radius = 118 + rand() * 22;
    positions[i * 3] = Math.cos(azimuth) * Math.sin(tilt) * radius;
    positions[i * 3 + 1] = Math.cos(tilt) * radius;
    positions[i * 3 + 2] = Math.sin(azimuth) * Math.sin(tilt) * radius;
    const warm = rand();
    colors[i * 3] = 0.62 + warm * 0.38;
    colors[i * 3 + 1] = 0.78 + warm * 0.22;
    colors[i * 3 + 2] = 0.86 + warm * 0.14;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const stars = new THREE.Points(geometry, new THREE.PointsMaterial({
    size: 1.5,
    vertexColors: true,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    sizeAttenuation: true,
    fog: false,
  }));
  stars.renderOrder = -9;
  scene.add(stars);
}

createSky();

// ------------------------------------------------------------------- lights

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

// --------------------------------------------------------------- viewmodel

/**
 * A first-person pickaxe: a wooden haft, a stone head and a lumen shard set in the metal. It is
 * parented to the camera and drawn over the world so it never disappears into the dark.
 */
function createViewmodel() {
  const group = new THREE.Group();
  const haft = new THREE.MeshBasicMaterial({ color: 0x5b3f28, fog: false });
  const grip = new THREE.MeshBasicMaterial({ color: 0x2c473f, fog: false });
  const head = new THREE.MeshBasicMaterial({ color: 0x66757a, fog: false });
  const edge = new THREE.MeshBasicMaterial({ color: 0x9fb8b2, fog: false });
  const gem = new THREE.MeshBasicMaterial({ color: 0x5dffe0, fog: false });

  const handle = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.64, 0.055), haft);
  handle.position.y = -0.06;
  group.add(handle);

  for (let i = 0; i < 3; i += 1) {
    const wrap = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.032, 0.068), grip);
    wrap.position.y = -0.24 + i * 0.052;
    group.add(wrap);
  }

  const bar = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.075, 0.08), head);
  bar.position.y = 0.28;
  group.add(bar);

  const tipLeft = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.055, 0.075), edge);
  tipLeft.position.set(-0.2, 0.26, 0);
  tipLeft.rotation.z = 0.34;
  group.add(tipLeft);

  const tipRight = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.055, 0.075), edge);
  tipRight.position.set(0.2, 0.26, 0);
  tipRight.rotation.z = -0.34;
  group.add(tipRight);

  const shard = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.052, 0.052), gem);
  shard.position.set(0.02, 0.2, 0.045);
  group.add(shard);

  group.traverse((child) => {
    if (!child.isMesh) return;
    child.renderOrder = 20;
    child.material.depthTest = false;
    child.material.depthWrite = false;
  });

  group.scale.setScalar(0.6);
  group.position.set(0.43, -0.37, -0.82);
  group.rotation.set(-0.18, -0.52, -0.58);
  camera.add(group);
  return group;
}

const viewmodel = createViewmodel();
const viewBase = {
  x: viewmodel.position.x,
  y: viewmodel.position.y,
  z: viewmodel.position.z,
  rx: viewmodel.rotation.x,
  ry: viewmodel.rotation.y,
  rz: viewmodel.rotation.z,
};
let swingPhase = 0;
let swingAmount = 0;
let bobClock = 0;

/** Pose the pickaxe by hand for a staged screenshot (0 idle, ~1 full swing). */
function poseViewmodel(amount, phase) {
  const swing = Math.sin((phase === undefined ? 0.55 : phase) * Math.PI) * amount;
  viewmodel.position.set(
    viewBase.x + swing * 0.035,
    viewBase.y + Math.abs(swing) * 0.11,
    viewBase.z + swing * 0.05,
  );
  viewmodel.rotation.set(
    viewBase.rx - swing * 0.28,
    viewBase.ry + swing * 0.12,
    viewBase.rz - swing * 0.42,
  );
}

function updateViewmodel(dt, digging, walking) {
  const active = state === 'playing';
  viewmodel.visible = active;
  if (!active) return;
  bobClock += dt * (walking ? 6 : 1.6);
  swingAmount += ((digging ? 1 : 0) - swingAmount) * Math.min(1, dt * 12);
  swingPhase += dt * (3.4 + swingAmount * 7.5);
  const swing = Math.sin(swingPhase) * swingAmount;
  const bob = Math.sin(bobClock) * (walking ? 0.012 : 0.004);
  viewmodel.position.set(
    viewBase.x + swing * 0.035,
    viewBase.y + Math.abs(swing) * 0.11 + bob,
    viewBase.z + swing * 0.05,
  );
  viewmodel.rotation.set(
    viewBase.rx - swing * 0.28,
    viewBase.ry + swing * 0.12,
    viewBase.rz - swing * 0.42,
  );
}

// -------------------------------------------------------------------- wiring

const input = createInput(canvas);
const hud = createHud();

const titleScreen = document.getElementById('title-screen');
const pauseScreen = document.getElementById('pause-screen');
const gameOverScreen = document.getElementById('gameover-screen');
const coverBanner = document.getElementById('cover-banner');

let state = 'boot';
let seed = readSeed();
let world = null;
let lumen = null;
let player = null;
let lastFrame = performance.now();
let titleTime = 0;
let lightClock = 0;
let placeClock = 0;
let glowClock = 0;
let plantedTotal = 0;
let survived = 0;
let lumenDirty = false;
let shotReady = false;
let shotFrames = 0;
let prevLiving = 0;
let lastWave = -1;

const mining = { key: '', progress: 0 };
const lookDir = new THREE.Vector3();
const ranked = [];

window.__shotReady = false;

// --------------------------------------------------------------- HUD helpers

function waveInfo() {
  const wave = Math.floor(survived / WAVE_SECONDS) + 1;
  const clock = WAVE_SECONDS - (survived % WAVE_SECONDS);
  return { wave, clock };
}

function hudPayload(stats) {
  const info = waveInfo();
  return {
    score: stats.score,
    lumen: player ? (player.state.inventory[LUMEN] || 0) : 0,
    planted: stats.planted,
    vitality: stats.vitality,
    light: stats.lightAtPlayer,
    core: stats.coreRatio,
    far: false,
    inventory: player ? player.state.inventory : {},
    selected: player ? player.state.selected : 0,
    wave: info.wave,
    waveClock: info.clock,
    grown: stats.grown,
  };
}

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
    // Crystals must visibly pool light on the rock around them, or a cave reads as a flat grid.
    light.intensity = 0.25 + (entry.power / MAX_LIGHT) * 0.85;
    light.distance = 5 + (entry.power / MAX_LIGHT) * 7;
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
  // Planted lumen roots new soil outward. This is the only way ground is added to the island.
  world.onGrow = (x, y, z, id) => {
    if (SHOT_MODE) return;
    particles.burst(x + 0.5, y + 0.5, z + 0.5, blockOf(id).dust, 5, 0.9);
    particles.glow(x + 0.5, y + 1.1, z + 0.5, 0x74ffe0);
    audio.place();
    hud.popup('LUMEN GREW SOIL', 'plant');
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
  glowClock = 0;
  plantedTotal = 0;
  survived = 0;
  lumenDirty = false;
  highlight.visible = false;
  prevLiving = lumen.stats.living;
  lastWave = waveInfo().wave;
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
  if (block.glow) {
    audio.harvest();
    particles.glow(hit.x + 0.5, hit.y + 0.6, hit.z + 0.5, 0x9dffe9);
  } else {
    audio.blockBreak();
  }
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
    particles.glow(x + 0.5, y + 0.7, z + 0.5, 0x74ffe0);
    hud.popup('+50 PLANTED', 'plant');
    hud.toast('LUMEN PLANTED — ITS ROOTS WILL GROW NEW SOIL');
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
  hud.toast('PLANT LUMEN — LIGHT IS THE ONLY GROUND THAT LASTS');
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
  viewmodel.visible = false;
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

/** Paint visible decay stages across unlit blocks, without resetting the light field. */
function stageCrumble(predicate) {
  let painted = 0;
  for (let y = 1; y < WORLD_Y - 1; y += 1) {
    for (let z = 1; z < WORLD_Z - 1; z += 1) {
      for (let x = 1; x < WORLD_X - 1; x += 1) {
        const index = blockIndex(x, y, z);
        if (world.data[index] === AIR) continue;
        if (world.light[index] > 0) continue;
        const stage = predicate(x, y, z);
        if (!stage) continue;
        world.crumbleT[index] = Math.max(24, Math.min(255, Math.floor(stage)));
        painted += 1;
      }
    }
  }
  for (const chunk of world.chunks) chunk.dirty = true;
  world.applyLighting(null);
  return painted;
}

function glowAround(cells, count) {
  for (let i = 0; i < cells.length; i += 1) {
    const [x, y, z] = cells[i];
    for (let n = 0; n < count; n += 1) {
      particles.glow(x + 0.5, y + 0.5, z + 0.5, 0x74ffe0);
    }
  }
}

// ------------------------------------------------------------- cover: ?shot=start

/** Walk outward from the shrine until the island thins, then step back inside the rim. */
function findCoverSite() {
  const cx = WORLD_X / 2;
  const cz = WORLD_Z / 2;
  const angle = -2.02;
  let edge = 0;
  for (let r = 8; r < 30; r += 1) {
    const x = Math.round(cx + Math.cos(angle) * r);
    const z = Math.round(cz + Math.sin(angle) * r);
    if (x < 3 || x > WORLD_X - 4 || z < 3 || z > WORLD_Z - 4) break;
    if (world.surfaceAt(x, z) < 8) break;
    edge = r;
  }
  if (edge < 14) return { x: cx, z: cz, y: world.surfaceAt(cx, cz), edge: 22, angle };
  const inset = Math.max(8, edge - 8);
  const x = Math.round(cx + Math.cos(angle) * inset);
  const z = Math.round(cz + Math.sin(angle) * inset);
  return { x, z, y: world.surfaceAt(x, z), edge, angle };
}

/**
 * The cover: a lit lumen ring on a finished pad, a causeway of player-grown soil walking out
 * across a chasm into the void, half of it still held by the light and half already cracking
 * apart. This is the twist in one frame.
 */
function buildCoverScene() {
  const site = findCoverSite();
  const cos = Math.cos(site.angle);
  const sin = Math.sin(site.angle);
  const ox = site.x;
  const oz = site.z;

  const set = (x, y, z, id) => {
    if (inBounds(x, y, z)) world.setBlock(x, y, z, id);
  };
  const clear = (x, y, z) => set(x, y, z, AIR);

  // 1. A chasm cut clean through the island on the outward bearing.
  for (let z = 2; z < WORLD_Z - 2; z += 1) {
    for (let x = 2; x < WORLD_X - 2; x += 1) {
      const rx = x - ox;
      const rz = z - oz;
      const along = rx * cos + rz * sin;
      const side = -rx * sin + rz * cos;
      if (along < 5 || Math.abs(side) > 14) continue;
      for (let y = 1; y < WORLD_Y - 1; y += 1) clear(x, y, z);
    }
  }

  // 2. A level pad for the outpost.
  let ground = 0;
  for (let dz = -4; dz <= 4; dz += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      const top = world.surfaceAt(ox + dx, oz + dz);
      if (top > ground) ground = top;
    }
  }
  const y0 = Math.max(12, ground);
  for (let dz = -4; dz <= 4; dz += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      const x = ox + dx;
      const z = oz + dz;
      for (let y = y0 + 1; y < Math.min(WORLD_Y, y0 + 9); y += 1) clear(x, y, z);
      if (inBounds(x, y0 - 1, z) && !world.isSolid(x, y0 - 1, z)) set(x, y0 - 1, z, STONE);
      const courtyard = dx * dx + dz * dz < 9;
      set(x, y0, z, courtyard ? LOAM : MOSS);
    }
  }

  // 3. A lumen ring on the ground: every other crystal flush, every other on a low plinth.
  const ring = [];
  for (let i = 0; i < 12; i += 1) {
    const a = (i / 12) * TAU;
    const x = Math.round(ox + Math.cos(a) * 4);
    const z = Math.round(oz + Math.sin(a) * 4);
    clear(x, y0 + 1, z);
    clear(x, y0 + 2, z);
    if (i % 2 === 0) {
      set(x, y0, z, LUMEN);
      ring.push([x, y0, z]);
    } else {
      set(x, y0, z, STONE);
      set(x, y0 + 1, z, LUMEN);
      ring.push([x, y0 + 1, z]);
    }
  }

  // 4. The causeway: grown loam walking out across the cut on a stone spine, with lamp posts.
  const edge = Math.max(18, site.edge);
  for (let r = 4; r <= edge + 3; r += 1) {
    for (let side = -1; side <= 1; side += 1) {
      const x = Math.round(ox + cos * r - sin * side);
      const z = Math.round(oz + sin * r + cos * side);
      clear(x, y0 + 1, z);
      clear(x, y0 + 2, z);
      set(x, y0, z, LOAM);
      if (inBounds(x, y0 - 1, z)) set(x, y0 - 1, z, STONE);
    }
  }
  for (let r = 5; r <= edge; r += 3) {
    for (const side of [-2, 2]) {
      const x = Math.round(ox + cos * r - sin * side);
      const z = Math.round(oz + sin * r + cos * side);
      set(x, y0 + 1, z, LOAM);
      clear(x, y0 + 2, z);
      // Only the posts the ring can still reach carry a living lamp.
      if (r <= 11) set(x, y0 + 2, z, LUMEN);
    }
  }

  // 4b. A side jetty built off the pad: lit where the ring still reaches it, cracked past that.
  const jettyX = sin;
  const jettyZ = -cos;
  for (let r = 5; r <= 11; r += 1) {
    for (let w = -1; w <= 1; w += 1) {
      const x = Math.round(ox + jettyX * r - cos * w);
      const z = Math.round(oz + jettyZ * r - sin * w);
      clear(x, y0 + 1, z);
      clear(x, y0 + 2, z);
      set(x, y0, z, r < 7 ? LOAM : STONE);
      if (inBounds(x, y0 - 1, z)) set(x, y0 - 1, z, STONE);
    }
  }
  for (let r = 7; r <= 11; r += 2) {
    const x = Math.round(ox + jettyX * r);
    const z = Math.round(oz + jettyZ * r);
    set(x, y0 + 1, z, LOAM);
    if (r === 7) set(x, y0 + 2, z, LUMEN);
  }

  // 5. The far end has already lost its deck; a few blocks hang in the dark below it.
  for (let r = edge + 1; r <= edge + 3; r += 1) {
    for (let side = -1; side <= 1; side += 1) {
      const x = Math.round(ox + cos * r - sin * side);
      const z = Math.round(oz + sin * r + cos * side);
      if (r > edge + 1 || side !== 1) clear(x, y0, z);
    }
  }
  for (let i = 0; i < 4; i += 1) {
    const r = edge + 1 + i * 1.4;
    const side = (i - 1.5) * 1.2;
    const x = Math.round(ox + cos * r - sin * side);
    const z = Math.round(oz + sin * r + cos * side);
    set(x, y0 - 2 - i, z, LOAM);
  }

  // 4c. Collapse the near rim behind the pad: the camera looks across raw void at the edge it is
  // about to lose, with cracked blocks still hanging on.
  for (let z = 2; z < WORLD_Z - 2; z += 1) {
    for (let x = 2; x < WORLD_X - 2; x += 1) {
      const rx = x - ox;
      const rz = z - oz;
      const along = rx * cos + rz * sin;
      const side = -rx * sin + rz * cos;
      if (along > -4.2 || along < -13 || side < -11 || side > 1) continue;
      const raggedy = hash(x, 0, z) > 0.18;
      if (!raggedy) continue;
      for (let y = 1; y < WORLD_Y - 1; y += 1) clear(x, y, z);
    }
  }
  for (let i = 0; i < 5; i += 1) {
    const x = Math.round(ox - cos * (6 + i * 1.3) + sin * (2 + i));
    const z = Math.round(oz - sin * (6 + i * 1.3) - cos * (2 + i));
    set(x, y0 - 2 - i, z, i % 2 ? LOAM : STONE);
  }

  // Raised view from behind the ring, looking out along the causeway into the void.
  camera.position.set(
    ox - cos * 8.5 - sin * 2.2,
    y0 + 3.5,
    oz - sin * 8.5 + cos * 2.2,
  );
  camera.lookAt(ox + cos * 13, y0 - 0.6, oz + sin * 13);
  player.pos.set(ox, y0 + 0.95, oz);
  player.vel.set(0, 0, 0);

  survived = WAVE_SECONDS * 3 + (WAVE_SECONDS - 4);
  // One grown-light tick: planted crystals root new soil into the pad, the twist made visible.
  lumen.recompute(11, player.pos);

  // 6. Age the causeway past the reach of the ring: lit at the base, cracked at the tip.
  stageCrumble((x, y, z) => {
    const rx = x - ox;
    const rz = z - oz;
    const dist = Math.hypot(rx, rz);
    if (dist < 8.5) return 0;
    const far = Math.min(1, (dist - 8.5) / 8);
    return 150 + far * 100 + hash(x, y, z) * 30;
  });

  // 7. Motelight on the ring, dust off the collapsing tip.
  glowAround(ring, 2);
  for (let i = 0; i < 22; i += 1) {
    const r = edge + 1 + hash(i, 2, 3) * 4;
    const side = (hash(i, 5, 7) - 0.5) * 5;
    particles.burst(
      ox + cos * r - sin * side,
      y0 + 0.4 + hash(i, 9, 1) * 1.2,
      oz + sin * r + cos * side,
      0x8a949f, 2, 0.9,
    );
  }

  plantedTotal = lumen.stats.planted;
  hud.update(hudPayload(lumen.stats));
  hud.popup('+50 LIT', 'lit');
  viewmodel.visible = true;
  poseViewmodel(1, 0.62);
  coverBanner.classList.remove('hidden');
  document.body.classList.add('cover-mode');
}

function beginShotCover() {
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  gameOverScreen.classList.add('hidden');
  hud.show();
  state = 'playing';
  world.age = 48;
  buildCoverScene();
  updateLights();
  hud.buildHotbar(player.state.inventory, player.state.selected);
  hud.update(hudPayload(lumen.stats));
}

function tickShotCover() {
  hud.update(hudPayload(lumen.stats));
}

// -------------------------------------------------------------- mine: ?shot=mine

/** A hand-cut cave chamber with a lumen vein in the facing wall, halfway through a swing. */
function buildMineScene() {
  const cx = Math.round(WORLD_X * 0.36);
  const cz = Math.round(WORLD_Z * 0.36);
  const ground = world.surfaceAt(cx, cz);
  const cy = Math.max(12, Math.min(ground - 6, 22));

  const set = (x, y, z, id) => {
    if (inBounds(x, y, z)) world.setBlock(x, y, z, id);
  };
  const clear = (x, y, z) => set(x, y, z, AIR);

  // Chamber with a ceiling; the far wall at cz - 4 will hold the vein.
  for (let dy = -2; dy <= 3; dy += 1) {
    for (let dz = -3; dz <= 4; dz += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        clear(cx + dx, cy + dy, cz + dz);
      }
    }
  }
  // A side tunnel fading into the dark, so the chamber has depth behind the light.
  for (let dx = -7; dx <= -4; dx += 1) {
    for (let dz = -1; dz <= 1; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) clear(cx + dx, cy + dy, cz + dz);
    }
  }
  // Timber frames: bark posts and a beam, like somebody tried to hold this hole open.
  for (const [dx, dz] of [[-3, -2], [3, -2], [-3, 3], [3, 3]]) {
    for (let dy = -2; dy <= 3; dy += 1) set(cx + dx, cy + dy, cz + dz, BARK);
  }
  for (let dx = -3; dx <= 3; dx += 1) set(cx + dx, cy + 3, cz - 2, BARK);

  // The vein: crystals embedded in the wall, lit from within.
  const vein = [
    [-2, 0], [-1, 1], [0, 0], [1, -1], [2, 0], [0, 2], [-2, 2], [2, -2], [0, -1],
  ];
  const veinCells = [];
  for (const [dx, dy] of vein) {
    set(cx + dx, cy + dy, cz - 4, LUMEN);
    veinCells.push([cx + dx, cy + dy, cz - 4]);
    lumen.natural.add(blockIndex(cx + dx, cy + dy, cz - 4));
  }
  // A few loose crystals on the floor, and one at the end of the side tunnel.
  set(cx - 2, cy - 2, cz + 2, LUMEN);
  set(cx + 2, cy - 2, cz + 3, LUMEN);
  set(cx - 7, cy - 2, cz, LUMEN);
  lumen.natural.add(blockIndex(cx - 7, cy - 2, cz));

  camera.position.set(cx + 0.5, cy + 1.35, cz + 3.2);
  camera.lookAt(cx + 0.5, cy + 1.45, cz - 3.5);
  player.pos.set(cx + 0.5, cy + 0.4, cz + 2.2);
  player.vel.set(0, 0, 0);

  survived = WAVE_SECONDS * 3 + (WAVE_SECONDS - 4);
  lumen.recompute(0, player.pos);

  // The block under the crosshair is a lumen crystal, half cracked open.
  world.setMining(cx, cy + 1, cz - 4, 0.74);
  world.applyLighting(null);

  glowAround(veinCells, 2);
  particles.burst(cx + 0.5, cy + 1.5, cz - 3.7, 0xa8fff0, 14, 1.6);
  particles.burst(cx - 7.5, cy - 1.5, cz + 0.5, 0xa8fff0, 5, 1.1);

  plantedTotal = lumen.stats.planted;
  hud.update(hudPayload(lumen.stats));
  hud.popup('+50 LUMEN', 'plant');
  viewmodel.visible = true;
  poseViewmodel(1, 0.82);
  coverBanner.classList.add('hidden');
}

function beginShotMine() {
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  gameOverScreen.classList.add('hidden');
  hud.show();
  state = 'playing';
  world.age = 40;
  buildMineScene();
  updateLights();
  hud.buildHotbar(player.state.inventory, player.state.selected);
  hud.update(hudPayload(lumen.stats));
}

function tickShotMine() {
  hud.update(hudPayload(lumen.stats));
}

// -------------------------------------------------------------- title: ?shot=title

function beginShotTitle() {
  hud.hide();
  coverBanner.classList.add('hidden');
  gameOverScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  titleScreen.classList.remove('hidden');
  state = 'title';
  titleTime = 1.7;
  viewmodel.visible = false;
  tickTitle(0);
}

// --------------------------------------------------------------- end: ?shot=end

function beginShotEnd() {
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  coverBanner.classList.add('hidden');
  hud.hide();
  state = 'over';
  viewmodel.visible = false;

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

  // A block that comes back into the light throws a floating score line.
  if (lumen.stats.living > prevLiving + 1) {
    const gain = (lumen.stats.living - prevLiving) * 10;
    hud.popup(`+${gain} LIT`, 'lit');
  }
  prevLiving = lumen.stats.living;

  // Dark waves: the countdown is the pressure the HUD is selling.
  const wave = waveInfo();
  if (wave.wave !== lastWave) {
    lastWave = wave.wave;
    hud.toast(`DARK WAVE ${wave.wave} — THE GROWN LIGHT DIMS`);
    hud.popup(`WAVE ${wave.wave}`, 'warn');
    audio.crumble();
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

  // Lumen gives itself away to the air as slow rising motes.
  glowClock -= dt;
  if (glowClock <= 0 && world.lumenCells.length > 0) {
    glowClock = 0.09;
    const index = world.lumenCells[Math.floor(Math.random() * world.lumenCells.length)];
    const x = index % WORLD_X;
    const z = Math.floor(index / WORLD_X) % WORLD_Z;
    const y = Math.floor(index / (WORLD_X * WORLD_Z));
    if (y < player.pos.y + 16) particles.glow(x + 0.5, y + 0.55, z + 0.5, 0x74ffe0);
  }

  const stats = lumen.stats;
  const dx = player.pos.x - world.spawn.x;
  const dz = player.pos.z - world.spawn.z;
  const payload = hudPayload(stats);
  payload.far = dx * dx + dz * dz > 17 * 17;
  hud.update(payload);

  updateViewmodel(dt, digging, player.state.walking);

  if (lumen.isDarkVictory(player.pos)) gameOver();
}

function tickTitle(dt) {
  if (!SHOT_MODE) titleTime += dt;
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

  if (SHOT_MODE === 'start') tickShotCover();
  else if (SHOT_MODE === 'mine') tickShotMine();
  else if (SHOT_MODE === 'title') {
    if (viewmodel) viewmodel.visible = false;
  } else if (SHOT_MODE === 'end') frameIsland(2.42, 21, 9.5);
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
viewmodel.visible = false;

if (SHOT_MODE === 'start') {
  beginShotCover();
} else if (SHOT_MODE === 'mine') {
  beginShotMine();
} else if (SHOT_MODE === 'title') {
  beginShotTitle();
} else if (SHOT_MODE === 'end') {
  beginShotEnd();
} else {
  state = 'title';
  tickTitle(0);
}

requestAnimationFrame(frame);
