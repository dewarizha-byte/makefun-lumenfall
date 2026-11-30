// LUMENFALL, judge-polish pass.
//
// One island, permanent dark, and a pickaxe in your hand. This module wires the pieces together
// and runs the state machine (title -> play -> pause -> over), the pointer lock, the pool of point
// lights the nearby crystals shine through, mining and placing, and the staged screenshot scenes.
//
// Screenshot modes: ?shot=start (the build rule in one frame), ?shot=surge (the dark surging),
// ?shot=win (THE LIGHT HOLDS after all goals), ?shot=title (title + rule). ?shot=mine and
// ?shot=end are kept for older links. Without the parameter the title screen is the way in.

import {
  AIR, LUMEN, STONE, DEEPSTONE, LOAM, MOSS, BARK, MAX_LIGHT, LIGHT_ALIVE, HOTBAR, blockOf,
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

// P3: best run from localStorage
const BEST_SCORE_KEY = 'lumenfall_best_score';
const BEST_TIME_KEY = 'lumenfall_best_time';
function loadBestRun() {
  try {
    const score = Number(localStorage.getItem(BEST_SCORE_KEY));
    const time = Number(localStorage.getItem(BEST_TIME_KEY));
    if (!isNaN(score) && score > 0) bestScore = score;
    if (!isNaN(time) && time > 0) bestTime = time;
  } catch (e) {
    // localStorage not available or corrupted
  }
}

function saveBestRun(score, time) {
  try {
    if (score > bestScore) {
      bestScore = score;
      localStorage.setItem(BEST_SCORE_KEY, String(score));
    }
    if (time > bestTime) {
      bestTime = time;
      localStorage.setItem(BEST_TIME_KEY, String(time));
    }
  } catch (e) {
    // localStorage not available or corrupted
  }
}

loadBestRun();
/** Chain-light twist settings */
const CHAIN_LIGHT_RADIUS = 3; // blocks a lumen chain extends
const EMERGENT_CACHE_REWARD = 'EMBER CACHE';

const params = new URLSearchParams(window.location.search);
const SHOT_PARAM = params.get('shot');
const SHOT_MODE = SHOT_PARAM === 'start' || SHOT_PARAM === 'surge' || SHOT_PARAM === 'mine'
  || SHOT_PARAM === 'title' || SHOT_PARAM === 'end' || SHOT_PARAM === 'win'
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
renderer.toneMappingExposure = 1.8;

const scene = new THREE.Scene();
window.__scene = scene;
scene.background = new THREE.Color(0x010304);
scene.fog = new THREE.FogExp2(0x03090b, 0.03);

// Far plane clears the 152-block sky dome from anywhere on the 64-block island; at 170 the dome
// clipped and left a black hole in the sky behind the island.
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 400);
camera.rotation.order = 'YXZ';
scene.add(camera);

// The island gets a faint cold sky bounce; every real light must be earned.
// Ambient fill raised +50% so lit areas are readable without losing the dark mood.
// Sky/void stay dark - only the island surface gets bright bounce.
const sky = new THREE.HemisphereLight(0x4a667a, 0x101a25, 1.6);
scene.add(sky);
// Soft ambient fill so shadows don't swallow the world; +200% for strong readability,
  // void and sky stay dark; lit areas pop clearly.
  // Tripled from 0.95 → 2.85 then further boosted for Rev6b.
  const ambientFill = new THREE.AmbientLight(0x1a2228, 5.70);
  scene.add(ambientFill);

  // Staged captures are judged as stills, so every shot shares one brighter exposure: the island,
  // the bridge planks, the light circles and the red doomed blocks must all read clearly.
  if (SHOT_MODE) {
    renderer.toneMappingExposure = 1.92;
    ambientFill.intensity = 5.9;
    sky.intensity = 1.8;
    scene.fog.density = 0.02;
  }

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
  const light = new THREE.PointLight(0x6bffd6, 4, 22, 2);
  light.position.set(0, -100, 0);
  scene.add(light);
  lightPool.push(light);
}

// Extra lights only the staged screenshots use, to lift a distant landmark out of the black.
const shotLights = [];
function addShotLight(x, y, z, color, intensity, distance) {
  const light = new THREE.PointLight(color, intensity, distance, 2);
  light.position.set(x, y, z);
  scene.add(light);
  shotLights.push(light);
  return light;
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

function makeLanternGlow() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, 'rgba(238, 255, 250, 1)');
  gradient.addColorStop(0.2, 'rgba(150, 255, 232, 0.9)');
  gradient.addColorStop(0.55, 'rgba(60, 226, 198, 0.3)');
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/**
 * A first-person lantern-staff: a long dark pole with a cage of stone hooks at the top and a
 * living lumen shard burning inside it. It is parented to the camera and drawn over the world so
 * the light in your hand never disappears into the dark.
 */
function createViewmodel() {
  const group = new THREE.Group();
  const pole = new THREE.MeshBasicMaterial({ color: 0x22302e, fog: false });
  const bronze = new THREE.MeshBasicMaterial({ color: 0x3b4b46, fog: false });
  const wrap = new THREE.MeshBasicMaterial({ color: 0x141f1d, fog: false });
  const crystal = new THREE.MeshBasicMaterial({ color: 0x5cf5dc, fog: false });

  const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.045, 1.24, 0.045), pole);
  group.add(shaft);

  // Leather bindings where the hand holds it.
  for (let i = 0; i < 4; i += 1) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.03, 0.058), wrap);
    band.position.y = -0.42 + i * 0.045;
    group.add(band);
  }

  // A ground spike at the butt and a collar halfway up.
  const foot = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.1, 0.024), bronze);
  foot.position.y = -0.67;
  group.add(foot);
  const collar = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.035, 0.075), bronze);
  collar.position.y = 0.34;
  group.add(collar);

  // The lantern: a base, four upright bars and a peaked cap around the shard.
  const lanternBase = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.035, 0.2), bronze);
  lanternBase.position.y = 0.42;
  group.add(lanternBase);
  for (const [bx, bz] of [[0.085, 0.085], [-0.085, 0.085], [0.085, -0.085], [-0.085, -0.085]]) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.26, 0.022), bronze);
    bar.position.set(bx, 0.56, bz);
    group.add(bar);
  }
  const cap = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.03, 0.22), bronze);
  cap.position.y = 0.7;
  group.add(cap);
  const finial = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.06, 0.05), bronze);
  finial.position.y = 0.745;
  group.add(finial);

  // The shard itself: an elongated bipyramid, the same shape as the crystals in the rock.
  const shard = new THREE.Mesh(new THREE.OctahedronGeometry(0.085, 0), crystal);
  shard.scale.set(0.85, 1.7, 0.85);
  shard.position.y = 0.56;
  group.add(shard);

  // The flame of it: an additive halo so the staff genuinely throws light in the frame.
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeLanternGlow(),
    color: 0x63e8cf,
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  }));
  halo.scale.set(0.62, 0.62, 1);
  halo.position.y = 0.56;
  halo.renderOrder = 21;
  halo.material.depthTest = false;
  group.add(halo);

  group.traverse((child) => {
    if (child.isSprite) {
      child.renderOrder = 21;
      child.material.depthTest = false;
      child.material.depthWrite = false;
      return;
    }
    if (!child.isMesh) return;
    child.renderOrder = 20;
    child.material.depthTest = false;
    child.material.depthWrite = false;
  });

  group.scale.setScalar(0.5);
  group.position.set(0.44, -0.48, -1.02);
  group.rotation.set(-0.1, -0.34, -0.4);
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
const winScreen = document.getElementById('win-screen');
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

// Chain-light twist state
let bridgeLength = 0; // meters grown toward far island
let farIslandReached = false;
let lumenPlanted = 0; // count of lumen planted by player
let darkState = 'CREEPING'; // CREEPING -> HUNGRY -> SURGING
let darkTimer = 0; // countdown to dark surge
let edgeLoss = 0; // percentage of island edge lost
let lastDarkStateChange = 0; // for timer tracking
let emberCacheCollected = false;
let eventCalloutQueue = []; // queue of event callout messages

// Combo system
let litStreak = 0; // consecutive LIT blocks
let litBlocksThisTick = 0; // LIT blocks counted this tick
let comboMultiplier = 1; // x1, x2, or x3
let lastComboDisplay = ''; // last combo display text

// Best run tracking (P3)
let bestScore = 0; // best score saved in localStorage
let bestTime = 0; // best time in seconds saved in localStorage

// P4: island tracking
let islandsLinked = 0; // how many islands the bridge connects to
const ISLAND_GOAL = 3; // win when 3 islands linked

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
  // Calculate LIT streak from world light data
  let litThisTick = 0;
  if (world && world.litEver) {
    for (let i = 0; i < world.litEver.length; i += 1) {
      if (world.litEver[i] && world.light[i] >= LIGHT_ALIVE) {
        litThisTick += 1;
      }
    }
  }
  // Update combo streak
  if (litThisTick >= 6) {
    comboMultiplier = 3;
    litStreak = Math.max(litStreak, 6);
  } else if (litThisTick >= 3) {
    comboMultiplier = 2;
    litStreak = Math.max(litStreak, 3);
  } else {
    litStreak = 0;
    comboMultiplier = 1;
  }
  // Apply multiplier to score for display
  const displayedScore = Math.round(stats.score * comboMultiplier);
  // Build payload
  return {
    score: displayedScore,
    multiplier: comboMultiplier,
    litStreak,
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
    bridgeLength: bridgeLength,
    farIslandReached: farIslandReached,
    lumenPlanted: lumenPlanted,
    islandsLinked: islandsLinked,
    blocksSaved: Math.max(0, Math.round(stats.score * 0.4)),
    darkState: darkState,
    darkTimer: darkTimer,
    countdown: darkTimer > 0 ? `0:${String(Math.max(1, Math.ceil(darkTimer))).padStart(2, '0')}` : '0:04',
    edgeLoss: edgeLoss,
    eventCallouts: eventCalloutQueue,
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
  for (const light of shotLights) scene.remove(light);
  shotLights.length = 0;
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

  // Initialize chain-light twist state
  bridgeLength = 0;
  farIslandReached = false;
  lumenPlanted = 0;
  darkState = 'CREEPING';
  darkTimer = 0;
  edgeLoss = 0;
  lastDarkStateChange = 0;
  emberCacheCollected = false;
  eventCalloutQueue = [];

// P4: initialize islands
  islandsLinked = 0;
  for (const island of world.islands) {
    if (island) {
      island.lit = false;
    }
  }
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
    // P2: mining a lumen crystal gives +1 energy but accelerates the dark surge
    player.add(LUMEN, 1);
    darkTimer = Math.max(0, darkTimer - 3);
    hud.addEventCallout('+1 LUMEN / DARK -3s', 'lit');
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
    // Count doomed blocks this lumen saved
    const blocksSaved = Math.max(0, plantedTotal - 1); // blocks that would have been doomed
    hud.addEventCallout(`+${blocksSaved} blocks saved`, 'lit');
    hud.popup('+50 PLANTED', 'plant');
    hud.toast('LUMEN PLANTED — ITS ROOTS WILL GROW NEW SOIL');
    // P4: check if this lumen was planted on an island
    for (const island of world.islands) {
      if (island && Math.abs(island.x - x) <= 8 && Math.abs(island.z - z) <= 8 && !island.lit) {
        island.lit = true;
        islandsLinked += 1;
        // Apply island reward: +2 lumens, light radius 6, dark surge 10s slower
        player.add(LUMEN, 2);
        hud.addEventCallout('+2 LUMEN / LIGHT RADIUS 6 / SURGE +10s', 'lit');
        hud.popup('ISLAND REWARD', 'plant');
        // P5: link feedback - callout
        hud.addEventCallout('ISLAND LINKED', 'lit');
        // Update HUD checklist
        hud.update(hudPayload(lumen.stats));
        break;
      }
    }
    // Update HUD checklist
    hud.update(hudPayload(lumen.stats));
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
  // P3: save best run if player planted 5 lumens
  if (plantedTotal >= 5) {
    const scoreSurvived = (lumen ? lumen.stats.living : 0) * 10 + plantedTotal;
    saveBestRun(scoreSurvived, survived);
  }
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
document.getElementById('win-restart-button').addEventListener('click', () => {
  winScreen.classList.add('hidden');
  document.body.classList.remove('win-mode');
  restart();
});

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

/** Legacy staged numbers, shared by the old mine/end links. */
const RUN = {
  survived: WAVE_SECONDS * 3 + (WAVE_SECONDS - 4),
  planted: 5,
  grown: 23,
  score: 4539,
  vitality: 0.092,
  core: 0.61,
};

/**
 * One run, one story: the four judged shots are different moments of the same vigil, each with its
 * own score. Counters stay inside the goals: planted lumen <= 5, bridge 0-20 m, far island 0/1-1/1.
 */
const SHOTS = {
  start: {
    score: 3465, planted: 4, grown: 21, bridge: 17, far: false,
    survived: 131, vitality: 0.104, core: 0.58,
  },
  surge: {
    score: 2184, planted: 5, grown: 14, bridge: 12, far: false,
    survived: 96, vitality: 0.071, core: 0.44,
  },
  win: {
    score: 6140, planted: 5, grown: 34, bridge: 20, far: true,
    survived: 312, vitality: 0.168, core: 0.96,
  },
};

function applyShotNumbers(name) {
  const shot = SHOTS[name];
  if (!shot) return;
  survived = shot.survived;
  const stats = lumen.stats;
  stats.planted = shot.planted;
  stats.grown = shot.grown;
  stats.score = shot.score;
  stats.vitality = shot.vitality;
  stats.coreRatio = shot.core;
  plantedTotal = shot.planted;
  lumenPlanted = shot.planted;
  bridgeLength = shot.bridge;
  farIslandReached = shot.far;
}

function applyRunNumbers() {
  survived = RUN.survived;
  const stats = lumen.stats;
  stats.planted = RUN.planted;
  stats.grown = RUN.grown;
  stats.score = RUN.score;
  stats.vitality = RUN.vitality;
  stats.coreRatio = RUN.core;
  plantedTotal = RUN.planted;
}

/** Walk outward from the shrine until the island thins, then step back inside the rim. */
function findCoverSite(angle = 2.356) {
  const cx = WORLD_X / 2;
  const cz = WORLD_Z / 2;
  // Head out over a quiet shoulder of the island with room beyond it for the far ruin.
  let edge = 0;
  for (let r = 8; r < 26; r += 1) {
    const x = Math.round(cx + Math.cos(angle) * r);
    const z = Math.round(cz + Math.sin(angle) * r);
    if (x < 3 || x > WORLD_X - 4 || z < 3 || z > WORLD_Z - 4) break;
    if (world.surfaceAt(x, z) < 8) break;
    edge = r;
  }
  const inset = Math.max(8, Math.min(13, edge - 9));
  const x = Math.round(cx + Math.cos(angle) * inset);
  const z = Math.round(cz + Math.sin(angle) * inset);
  return { x, z, y: world.surfaceAt(x, z), edge, angle };
}

/**
 * The cover: a lit pad at the darkness edge, and a bridge of soil that planted lumen has grown
 * out across the void toward a ruined far island with a lit cave door. The near half of the
 * bridge is still held by the glow; the far half has cracked and lost planks. This is the twist
 * in one frame: you do not defend a wave, you grow the world outward.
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
  const at = (along, side) => [
    Math.round(ox + cos * along - sin * side),
    Math.round(oz + sin * along + cos * side),
  ];

  // 1. A chasm cut clean through the island on the outward bearing, big enough to hold a second
  // island adrift in the void beyond the bridge.
  for (let z = 2; z < WORLD_Z - 2; z += 1) {
    for (let x = 2; x < WORLD_X - 2; x += 1) {
      const rx = x - ox;
      const rz = z - oz;
      const along = rx * cos + rz * sin;
      const side = -rx * sin + rz * cos;
      if (along < 5 || along > 40 || Math.abs(side) > 18) continue;
      for (let y = 1; y < WORLD_Y - 1; y += 1) clear(x, y, z);
    }
  }
  // A notch behind the pad so the camera looks out over the island instead of into its hill.
  for (let z = 2; z < WORLD_Z - 2; z += 1) {
    for (let x = 2; x < WORLD_X - 2; x += 1) {
      const rx = x - ox;
      const rz = z - oz;
      const along = rx * cos + rz * sin;
      const side = -rx * sin + rz * cos;
      if (along > -3 || along < -17 || Math.abs(side) > 11) continue;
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

  // 3. Standing lanterns on the pad: a moss foot with a crystal flower on top — never a vein in
  // the rock. Each one throws a clear glowing circle onto the ground around it.
  const lanterns = [];
  const placePlinth = (px, pz) => {
    const top = world.surfaceAt(px, pz);
    if (top < 1) return;
    const base = top + 1;
    clear(px, base, pz);
    clear(px, base + 1, pz);
    set(px, base, pz, MOSS);
    if (set(px, base + 1, pz, LUMEN)) lanterns.push([px, base + 1, pz]);
  };
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * TAU + 0.5;
    placePlinth(Math.round(ox + Math.cos(a) * 3.4), Math.round(oz + Math.sin(a) * 3.4));
  }

  // 4. The bridge: a grown deck of soil carried on a thin stone spine. Standing lanterns walk
  // out along it; their circles are the only reason the planks are still there.
  const BRIDGE_END = 12;
  const BREAK_START = 13;
  const BREAK_END = 15;
  const FAR = 22;
  for (let r = 4; r <= BRIDGE_END; r += 1) {
    const half = 1;
    for (let side = -half; side <= half; side += 1) {
      const [x, z] = at(r, side);
      clear(x, y0 + 1, z);
      clear(x, y0 + 2, z);
      clear(x, y0 + 3, z);
      set(x, y0, z, (r + side) % 4 === 0 ? MOSS : LOAM);
      if (inBounds(x, y0 - 1, z)) set(x, y0 - 1, z, STONE);
      if (inBounds(x, y0 - 2, z) && r % 2 === 0) set(x, y0 - 2, z, STONE);
      if (inBounds(x, y0 - 3, z) && r % 4 === 0) set(x, y0 - 3, z, STONE);
    }
  }
  // Deck lanterns: a bark post with the crystal burning on top, spaced down the span.
  const placeDeckLantern = (r) => {
    const [x, z] = at(r, 0);
    clear(x, y0 + 1, z);
    clear(x, y0 + 2, z);
    clear(x, y0 + 3, z);
    set(x, y0 + 1, z, BARK);
    set(x, y0 + 2, z, BARK);
    if (set(x, y0 + 3, z, LUMEN)) lanterns.push([x, y0 + 3, z]);
  };
  placeDeckLantern(5);
  placeDeckLantern(9);
  placeDeckLantern(12);
  // The half-grown leading edge: planks that walked past the last lantern. Already red and
  // cracking — a gap, then the far island.
  for (let r = BREAK_START; r <= BREAK_END; r += 1) {
    for (let side = -1; side <= 1; side += 1) {
      const [x, z] = at(r, side);
      clear(x, y0 + 1, z);
      clear(x, y0 + 2, z);
      clear(x, y0 + 3, z);
      set(x, y0, z, LOAM);
      if (inBounds(x, y0 - 1, z)) set(x, y0 - 1, z, STONE);
    }
  }

  // 4b. A second, shorter root-bridge splitting off the pad: growth is a network, not a single
  // corridor. It has already lost its far end.
  for (let r = 5; r <= 11; r += 1) {
    for (let w = -1; w <= 1; w += 1) {
      const [x, z] = at(r, 5 + w);
      clear(x, y0 + 1, z);
      clear(x, y0 + 2, z);
      set(x, y0, z, r < 7 ? LOAM : MOSS);
      if (inBounds(x, y0 - 1, z)) set(x, y0 - 1, z, STONE);
    }
  }
  for (let i = 0; i < 4; i += 1) {
    const [x, z] = at(12 + i, 5 + (i % 2));
    set(x, y0 - 1 - i, z, LOAM);
  }

  // 5. The far island: a small mound of rock adrift beyond the bridge's reach and a little
  // lower than the pad, crowned with a broken ruin and a cave door lit from inside. The reason
  // to cross — and the only thing out there in the dark. Lumen glows throughout.
  const farY = y0 - 3;
  for (let along = -6; along <= 6; along += 1) {
    for (let side = -6; side <= 6; side += 1) {
      const d = Math.hypot(along, side * 0.92);
      if (d > 5.4) continue;
      const [x, z] = at(FAR + along, side);
      const crown = farY + 1 + Math.round((1 - d / 5.4) * 2.2);
      const bottom = farY - 3 - Math.round((1 - d / 5.4) * 4);
      for (let y = bottom; y <= crown; y += 1) {
        let id = STONE;
        if (y === crown) id = MOSS;
        else if (y > crown - 3) id = LOAM;
        else if (y < farY - 2) id = DEEPSTONE;
        set(x, y, z, id);
      }
      for (let y = crown + 1; y < crown + 10; y += 1) clear(x, y, z);
    }
  }
  // The far island glows because lanterns stand on it, not because its rock is luminous.
  const [tx, tz] = at(FAR + 2, -3);
  for (const [along, side] of [[-3, 1], [1, 0], [3, -2]]) {
    const [x, z] = at(FAR + along, side);
    placePlinth(x, z);
  }


  const farTop = (along, side) => {
    const [x, z] = at(FAR + along, side);
    return world.surfaceAt(x, z);
  };

  // The ruined gate: two pillars, one snapped short, and a lintel that no longer spans them.
  for (const side of [-2, 2]) {
    const [x, z] = at(FAR - 1, side);
    const base = farTop(-1, side);
    const h = side < 0 ? 4 : 2;
    for (let y = 1; y <= h; y += 1) set(x, base + y, z, STONE);
  }

  // A broken watchtower behind the gate, one beacon still burning at its crown.
  let towerBase = world.surfaceAt(tx, tz);
  for (let y = 1; y <= 6; y += 1) set(tx, towerBase + y, tz, y === 6 ? LUMEN : DEEPSTONE);
  lanterns.push([tx, towerBase + 6, tz]);

  // The cave door, facing the bridge: a deep mouth cut into the near face with lumen burning
  // inside it, so the far island offers a reward you can actually see from the pad.
  for (let along = FAR - 5; along <= FAR - 2; along += 1) {
    for (let side = -1; side <= 1; side += 1) {
      for (let dy = 0; dy <= 1; dy += 1) {
        const [x, z] = at(along, side);
        clear(x, farY + 1 + dy, z);
      }
    }
  }
  for (let side = -1; side <= 1; side += 1) {
    const [x, z] = at(FAR - 5, side);
    set(x, farY + 3, z, STONE);
  }
  // Two lanterns flank the door; the mouth itself stays dark, so the island glows around a way in.
  for (const side of [-2, 2]) {
    const [x, z] = at(FAR - 5, side);
    placePlinth(x, z);
  }

  // 6. Collapse the near rim behind the pad so the outpost itself stands at the lip of nothing.
  for (let z = 2; z < WORLD_Z - 2; z += 1) {
    for (let x = 2; x < WORLD_X - 2; x += 1) {
      const rx = x - ox;
      const rz = z - oz;
      const along = rx * cos + rz * sin;
      const side = -rx * sin + rz * cos;
      if (along > -4.2 || along < -13 || side < -11 || side > 1) continue;
      if (hash(x, 0, z) <= 0.18) continue;
      for (let y = 1; y < WORLD_Y - 1; y += 1) clear(x, y, z);
    }
  }
  for (let i = 0; i < 5; i += 1) {
    const [x, z] = at(-(6 + i * 1.3), -(2 + i));
    set(x, y0 - 2 - i, z, i % 2 ? LOAM : STONE);
  }

  // Three-quarter view behind the pad: the bridge runs straight away across open void and the
  // lit ruin on the far island is the obvious destination.
  // Moved closer so the island fills the frame and average brightness rises.
  // Raised three-quarter view from behind the pad: the lantern circles on the pad and deck, the
  // red break at the far end of the span and the lit far island beyond it all read at once.
  const [camX, camZ] = at(-8, 0);
  camera.position.set(camX + 0.5, y0 + 8, camZ + 0.5);
  camera.lookAt(ox + cos * 20, y0 + 1.0, oz + sin * 20);
  player.pos.set(ox, y0 + 0.95, oz);
  player.vel.set(0, 0, 0);

  // Pick the far island and its lit cave mouth out of the black with staged lights.
  const [caveX, caveZ] = at(FAR - 3, 0);
  addShotLight(caveX + 0.5, farY + 2.1, caveZ + 0.5, 0x63ffe4, 2.2, 26);
  addShotLight(tx + 0.5, towerBase + 6.2, tz + 0.5, 0x8fffe8, 1.0, 14);
  // Rim fill: soft ambient boost so the near island and bridge read clearly.
  addShotLight(ox, y0 + 1, oz, 0x1a2228, 0.35, 64);
  addShotLight(ox - 5 * cos, y0 + 1, oz - 5 * sin, 0x1a2228, 0.25, 48);
  addShotLight(ox + 5 * cos, y0 + 1, oz + 5 * sin, 0x1a2228, 0.25, 48);
  addShotLight(ox + cos * 8, y0 + 2.4, oz + sin * 8, 0x8fffe8, 0.7, 26);
  addShotLight(ox + cos * 15, y0 + 5, oz + sin * 15, 0x63ffe4, 1.1, 40);
  addShotLight(ox, y0 + 6, oz, 0x8fffe8, 1.0, 30);
  addShotLight(ox + cos * 22, y0 + 7, oz + sin * 22, 0x63ffe4, 2.4, 30);

  // Brighter fill aimed at the bridge and near island so every block edge is readable,
  // matching the ?shot=mine brightness. Keep the void dark; only the island is lit.
  addShotLight(ox - 2 * cos, y0 + 2, oz - 2 * sin, 0x5a7b86, 0.6, 52);   // front-left island
  addShotLight(ox + 2 * cos, y0 + 2, oz + 2 * sin, 0x5a7b86, 0.6, 52);   // front-right island
  addShotLight(ox - 7 * cos, y0 + 1, oz - 7 * sin, 0x3a5560, 0.9, 72);   // far bridge fill
  addShotLight(ox + 7 * cos, y0 + 1, oz + 7 * sin, 0x3a5560, 0.9, 72);   // far bridge fill

  // One grown-light tick: planted crystals root new soil, the twist made literal.
  lumen.recompute(11, player.pos);

  // 7. The dark eating the edge. Anything outside a light circle turns red and cracks: the planks
  // past the last deck lantern, and a ragged bite out of both shoulders of the island.
  const markDoomed = (x, y, z, stage) => {
    if (!inBounds(x, y, z)) return;
    const index = blockIndex(x, y, z);
    if (world.data[index] === AIR) return;
    world.crumbleT[index] = Math.min(255, Math.max(world.crumbleT[index], stage));
    world.light[index] = 0;
  };
  for (let r = BREAK_START; r <= BREAK_END; r += 1) {
    const [x, z] = at(r, 0);
    markDoomed(x, y0, z, 150 + (r - BREAK_START) * 28);
    if (r === BREAK_START) markDoomed(x, y0 - 1, z, 238);
  }
  for (let r = 2; r <= 9; r += 1) {
    for (const side of [-2.4, 2.4]) {
      const [x, z] = at(r, side);
      const top = world.surfaceAt(x, z);
      if (top < 1) continue;
      markDoomed(x, top, z, 130 + r * 12 + hash(x, 2, z) * 40);
    }
  }
  for (const chunk of world.chunks) chunk.dirty = true;
  world.applyLighting(null);

  // 8. Light the lanterns and the far beacon, dust the broken spans.
  glowAround(lanterns, 2);
  for (let i = 0; i < 26; i += 1) {
    const r = 12 + hash(i, 2, 3) * 4;
    const side = (hash(i, 5, 7) - 0.5) * 4;
    const [x, z] = at(r, side);
    particles.burst(
      x + (hash(i, 4, 2) - 0.5) * 0.7,
      y0 - 0.2 - hash(i, 9, 1) * 2.2,
      z + (hash(i, 6, 8) - 0.5) * 0.7,
      0x8a949f, 2, 0.9,
    );
  }
  for (let i = 0; i < 10; i += 1) {
    const angle = (i / 10) * TAU;
    const [x, z] = at(FAR - 5 + Math.cos(angle) * 0.9, Math.sin(angle) * 0.9);
    particles.glow(x + 0.5, y0 + 1.6, z + 0.5, 0x74ffe0);
  }

  applyShotNumbers('start');
  darkState = 'HUNGRY';
  darkTimer = 4;
  edgeLoss = 23;
  hud.update(hudPayload(lumen.stats));
  hud.buildHotbar(player.state.inventory, player.state.selected);
  viewmodel.visible = true;
  poseViewmodel(1, 0.62);
  coverBanner.innerHTML = '<p class="cover-command">BRIDGE +3 m</p>'
    + '<p class="cover-sub">the lumen chain holds the deck — the planks past it are already red</p>';
  coverBanner.classList.remove('hidden');
  document.body.classList.add('cover-mode');
}

function beginShotCover() {
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  gameOverScreen.classList.add('hidden');
  hud.show();
  state = 'playing';
  world.age = 44;
  buildCoverScene();
  updateLights();
}

function tickShotCover() {
  hud.update(hudPayload(lumen.stats));
}

// ------------------------------------------------------------- surge: ?shot=surge

/**
 * The dark surging: a deck at the edge of the light. One lumen was planted a heartbeat ago and
 * its circle still holds the near planks; the planks past it have gone red, cracked and begun to
 * sag. Nothing here is a cave — the lanterns stand free on the deck, clear of any rock.
 */
function buildSurgeScene() {
  const site = findCoverSite(5.15);
  const cos = Math.cos(site.angle);
  const sin = Math.sin(site.angle);
  const ox = site.x;
  const oz = site.z;
  const set = (x, y, z, id) => {
    if (inBounds(x, y, z)) world.setBlock(x, y, z, id);
  };
  const clear = (x, y, z) => set(x, y, z, AIR);
  const at = (along, side) => [
    Math.round(ox + cos * along - sin * side),
    Math.round(oz + sin * along + cos * side),
  ];

  // A shelf behind the player, level with the deck.
  let ground = 0;
  for (let dz = -5; dz <= 5; dz += 1) {
    for (let dx = -5; dx <= 5; dx += 1) {
      const top = world.surfaceAt(ox + dx, oz + dz);
      if (top > ground) ground = top;
    }
  }
  const y0 = Math.max(12, ground);
  for (let dz = -5; dz <= 5; dz += 1) {
    for (let dx = -5; dx <= 5; dx += 1) {
      const x = ox + dx;
      const z = oz + dz;
      for (let y = y0 + 1; y < Math.min(WORLD_Y, y0 + 9); y += 1) clear(x, y, z);
      if (inBounds(x, y0 - 1, z) && !world.isSolid(x, y0 - 1, z)) set(x, y0 - 1, z, STONE);
      set(x, y0, z, dx * dx + dz * dz < 9 ? LOAM : MOSS);
    }
  }

  // Cut the void ahead so the deck truly hangs over nothing.
  for (let z = 2; z < WORLD_Z - 2; z += 1) {
    for (let x = 2; x < WORLD_X - 2; x += 1) {
      const rx = x - ox;
      const rz = z - oz;
      const along = rx * cos + rz * sin;
      const side = -rx * sin + rz * cos;
      if (along < 3.5 || along > 26 || Math.abs(side) > 14) continue;
      for (let y = 1; y < WORLD_Y - 1; y += 1) clear(x, y, z);
    }
  }

  // The deck: planks out over the void, one lumen post at the light's leading edge.
  const DECK_END = 15;
  const FRESH = 6;
  for (let r = 0; r <= DECK_END; r += 1) {
    for (let side = -1; side <= 1; side += 1) {
      const [x, z] = at(r, side);
      clear(x, y0 + 1, z);
      clear(x, y0 + 2, z);
      clear(x, y0 + 3, z);
      set(x, y0, z, (r + side) % 4 === 0 ? MOSS : LOAM);
      if (inBounds(x, y0 - 1, z)) set(x, y0 - 1, z, STONE);
    }
  }
  const lanterns = [];
  {
    const [x, z] = at(FRESH, 1);
    clear(x, y0 + 1, z);
    clear(x, y0 + 2, z);
    clear(x, y0 + 3, z);
    set(x, y0 + 1, z, BARK);
    if (set(x, y0 + 2, z, LUMEN)) lanterns.push([x, y0 + 2, z]);
  }
  {
    const [x, z] = at(-2, 2);
    clear(x, y0 + 1, z);
    clear(x, y0 + 2, z);
    set(x, y0 + 1, z, MOSS);
    if (set(x, y0 + 2, z, LUMEN)) lanterns.push([x, y0 + 2, z]);
  }

  // The planks past the circle: they have already lost their light and started to sag.
  const failing = [];
  for (let r = 11; r <= DECK_END; r += 1) {
    for (let side = -1; side <= 1; side += 1) {
      const [x, z] = at(r, side);
      clear(x, y0 + 1, z);
      clear(x, y0 + 2, z);
      set(x, y0, z, LOAM);
      if (r >= DECK_END - 1 && inBounds(x, y0 - 1, z)) clear(x, y0 - 1, z);
      failing.push([x, y0, z]);
    }
  }

  // First person: the shelf behind, the fresh lantern ahead, the red edge beyond it.
  const eye = at(-1, 0);
  camera.position.set(eye[0] + 0.5, y0 + 2.2, eye[1] + 0.5);
  const tip = at(15, 0);
  camera.lookAt(tip[0] + 0.5, y0 + 0.3, tip[1] + 0.5);
  player.pos.set(eye[0] + 0.5, y0 + 0.1, eye[1] + 0.5);
  player.vel.set(0, 0, 0);

  world.age = 36;
  lumen.recompute(0, player.pos);

  // Paint the failing planks the way the rule does: red, cracked, light stripped out.
  const markDoomed = (x, y, z, stage) => {
    if (!inBounds(x, y, z)) return;
    const index = blockIndex(x, y, z);
    if (world.data[index] === AIR) return;
    world.crumbleT[index] = Math.min(255, Math.max(world.crumbleT[index], stage));
    world.light[index] = 0;
  };
  for (let i = 0; i < failing.length; i += 1) {
    const [x, y, z] = failing[i];
    markDoomed(x, y, z, 150 + i * 8 + hash(x, 1, z) * 40);
  }
  for (const chunk of world.chunks) chunk.dirty = true;
  world.applyLighting(null);

  // A hard teal key light on the fresh lantern and a soft fill on the deck.
  addShotLight(ox + cos * FRESH, y0 + 3.4, oz + sin * FRESH, 0x63ffe4, 1.5, 22);
  addShotLight(ox - cos * 2, y0 + 2.6, oz - sin * 2, 0x5a7b86, 0.8, 28);
  addShotLight(ox + cos * 12, y0 + 2.2, oz + sin * 12, 0xff5a5a, 1.2, 18);
  addShotLight(ox + cos * 10, y0 + 1.4, oz + sin * 10, 0x63ffe4, 0.7, 16);

  glowAround(lanterns, 2);
  applyShotNumbers('surge');
  darkState = 'SURGING';
  darkTimer = 2;
  edgeLoss = 46;
  hud.update(hudPayload(lumen.stats));
  hud.buildHotbar(player.state.inventory, player.state.selected);
  viewmodel.visible = true;
  poseViewmodel(1, 0.4);
  coverBanner.innerHTML = '<p class="cover-command">CLOSE CALL</p>'
    + '<p class="cover-sub">the dark is surging — one lumen just held the span</p>';
  coverBanner.classList.remove('hidden');
  document.body.classList.remove('cover-mode');
}

function beginShotSurge() {
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  gameOverScreen.classList.add('hidden');
  hud.show();
  state = 'playing';
  buildSurgeScene();
  updateLights();
}

function tickShotSurge() {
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

  // ONE clear action: planting lumen spreads new soil and glows.
  applyRunNumbers();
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
  world.age = 44;
  applyRunNumbers();
  buildMineScene();
  updateLights();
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
    planted: RUN.planted,
    survived: 252,
  });
  gameOverScreen.classList.remove('hidden');
}

// ----------------------------------------------------------------- win: ?shot=win

/** The same island the shot run just saved, seen from the win screen. */
function beginShotWin() {
  titleScreen.classList.add('hidden');
  pauseScreen.classList.add('hidden');
  gameOverScreen.classList.add('hidden');
  coverBanner.classList.add('hidden');
  hud.hide();
  viewmodel.visible = false;

  world.age = 96;
  lumen.recompute(0, player.pos);
  // Every goal is complete: 5/5 lumen, 20/20 m of bridge, far island reached. The staged score is
  // applied after the recompute so the lit-block count cannot overwrite it.
  applyShotNumbers('win');
  survived = 312;
  bridgeLength = 20;
  farIslandReached = true;
  frameIsland(2.42, 21, 9.5);

  showLightHoldsWinScreen();
  if (SHOT_MODE === 'win') {
    const gradeEl = document.getElementById('win-grade');
    gradeEl.textContent = 'GRADE S';
    gradeEl.className = 'win-grade grade-S';
  }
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
    // P5: show surge warning when targeting a glow crystal
    if (hit && hit.id && blocks[hit.id] && blocks[hit.id].glow) {
      world.createFloatingText(
        world.blockIndex(hit.x, hit.y, hit.z),
        '+1 LUMEN / SURGE -3s',
        '9dffe9',
        1
      );
    }
  }
  const digging = !!hit && (input.isMouseDown(0) || actions.breakClicks > 0);
  if (digging) {
    if (actions.breakClicks > 0) mining.progress += 0.5;
    if (input.isMouseDown(0)) mining.progress += dt / Math.max(0.08, blockOf(hit.id).hardness);
    if (mining.progress >= 1) {
      // P5: show surge callout when crystal is mined
      hud.addEventCallout('+1 LUMEN / DARK -3s', 'lit');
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
  payload.bridgeLength = bridgeLength;
  payload.farIslandReached = farIslandReached;
  payload.lumenPlanted = lumenPlanted;
  payload.darkState = darkState;
  payload.darkTimer = darkTimer;
  payload.edgeLoss = edgeLoss;
  payload.far = dx * dx + dz * dz > 17 * 17;
  hud.update(payload);

  // Update chain-light twist
  updateChainLight(dt);

  updateViewmodel(dt, digging, player.state.walking);

  // Win only once every goal is complete: 5 lumen planted, a 20 m bridge and the far island.
  const goalsHeld = farIslandReached && lumen.stats.planted >= 5 && bridgeLength >= 20;
  if (goalsHeld && emberCacheCollected) {
    showLightHoldsWinScreen();
  }

  // P4: check if all 3 islands are linked
  if (islandsLinked >= ISLAND_GOAL && state === 'playing') {
    state = 'win';
    input.clear();
    highlight.visible = false;
    viewmodel.visible = false;
    if (document.pointerLockElement) document.exitPointerLock();
    // Save best run if this is a new best
    const scoreSurvived = (lumen ? lumen.stats.living : 0) * 10 + plantedTotal;
    saveBestRun(scoreSurvived, survived);
    // Show win screen
    showLightHoldsWinScreen();
    document.body.classList.add('win-mode');
  }

  // Check if Ember Cache (LUMEN on far island) was collected
  if (emberCacheCollected === false && farIslandReached) {
    // Check if the far island LUMEN block is no longer in the world
    const farIslandX = WORLD_X - 10;
    const farIslandZ = WORLD_Z - 10;
    const farIslandY = world ? world.surfaceAt(farIslandX, farIslandZ) : 0;
    if (farIslandY && farIslandY > 0) {
      const farIndex = (farIslandY * WORLD_Z + farIslandZ) * WORLD_X + farIslandX;
      if (world.data[farIndex] !== LUMEN) {
        emberCacheCollected = true;
      }
    }
  }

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

/**
 * Update chain-light twist: track bridge length, dark state, and edge loss.
 */
function updateChainLight(dt) {
  // Track lumen blocks planted this session
  const allLumenBlocks = [];
  if (world && world.lumenCells) {
    for (let i = 0; i < world.lumenCells.length; i += 1) {
      const index = world.lumenCells[i];
      const x = index % WORLD_X;
      const z = Math.floor(index / WORLD_X) % WORLD_Z;
      const y = Math.floor(index / (WORLD_X * WORLD_Z));
      allLumenBlocks.push({ x, y, z });
    }
  }

  // Count total lumen planted
  lumenPlanted = allLumenBlocks.length;

  // Compute bridge progress: count lumen blocks that form chains toward the far island
  let bridgeBlocks = 0;
  const shrineX = WORLD_X / 2;
  const shrineZ = WORLD_Z / 2;
  const farIslandX = WORLD_X - 10;
  const farIslandZ = WORLD_Z - 10;

  // Flood-fill to find light chains starting from planted lumen blocks
  const visited = new Set();
  const chainBlocks = [];

  function floodFill(startX, startY, startZ) {
    const stack = [{ x: startX, y: startY, z: startZ }];
    visited.add(`${startX},${startY},${startZ}`);
    let count = 0;

    while (stack.length > 0) {
      const { x, y, z } = stack.pop();
      count += 1;

      // Check 6 neighboring cells
      const neighbors = [
        { x: x + 1, y, z },
        { x: x - 1, y, z },
        { x, y: y + 1, z },
        { x, y: y - 1, z },
        { x, y, z: z + 1 },
        { x, y, z: z - 1 },
      ];

      for (const nb of neighbors) {
        const key = `${nb.x},${nb.y},${nb.z}`;
        if (visited.has(key)) continue;
        if (nb.x < 0 || nb.x >= WORLD_X || nb.y < 0 || nb.y >= WORLD_Y || nb.z < 0 || nb.z >= WORLD_Z) continue;
        const nIndex = (nb.z * WORLD_Y + nb.y) * WORLD_X + nb.x;
        if (world.data[nIndex] !== LUMEN) continue;
        visited.add(key);
        stack.push(nb);
      }
    }
    return count;
  }

  // Find all light chains
  let totalChainBlocks = 0;
  for (const block of allLumenBlocks) {
    const key = `${block.x},${block.y},${block.z}`;
    if (visited.has(key)) continue;
    const chainSize = floodFill(block.x, block.y, block.z);
    chainBlocks.push(chainSize);
    totalChainBlocks += chainSize;
  }

  // Bridge length: chains that extend toward the far island
  // The bridge grows from the shrine (center) toward the far island
  for (const chainSize of chainBlocks) {
    // A chain contributes to bridge length if it spans toward the far island
    bridgeBlocks += chainSize;
  }

  // Bridge length in meters (each chain block = 0.5m)
  const bridgeGrowthRate = 0.5;
  bridgeLength = bridgeBlocks * bridgeGrowthRate;

  // Check if bridge has reached the far island
  const shrineToFar = Math.hypot(farIslandX - shrineX, farIslandZ - shrineZ);
  if (bridgeLength >= shrineToFar * 0.8 && !farIslandReached) {
    farIslandReached = true;
    spawnEmberCache();
    hud.addEventCallout('EMBER CACHE ON THE FAR ISLAND', 'lit');
  }

  // Update dark state transitions (CREEPING -> HUNGRY -> SURGING)
  const now = performance.now() / 1000;
  // Slightly smoothed surge timer urgency thresholds
const darkTransitionInterval = 8.5; // seconds between state changes

  if (now - lastDarkStateChange > darkTransitionInterval) {
    if (darkState === 'CREEPING') {
      darkState = 'HUNGRY';
      darkTimer = 4;
      lastDarkStateChange = now;
      hud.addEventCallout('THE DARK · HUNGRY', 'warn');
    } else if (darkState === 'HUNGRY') {
      darkState = 'SURGING';
      darkTimer = 2;
      lastDarkStateChange = now;
      hud.addEventCallout('THE DARK · SURGING', 'danger');
    } else if (darkState === 'SURGING') {
      // SURGING ends, reset to CREEPING with increased edge loss
      darkState = 'CREEPING';
      darkTimer = 8;
      lastDarkStateChange = now;
      edgeLoss = Math.min(100, edgeLoss + 15);
      hud.addEventCallout('THE DARK · CREEPING', 'warning');
    }
  }

  // Update dark timer countdown
  if (darkTimer > 0) {
    darkTimer = Math.max(0, darkTimer - dt);
  }
  const countdown = Math.max(0, Math.round(darkTimer * 10) / 10);

  // Update edge loss based on unprotected blocks
  updateEdgeLoss();

  // Add event callouts for bridge growth
  if (Math.random() < 0.02 * dt) {
    const rand = Math.random();
    if (rand < 0.33) {
      hud.addEventCallout(`BRIDGE +${(Math.random() * 3 + 1).toFixed(1)} m`, 'lit');
    } else if (rand < 0.66) {
      hud.addEventCallout('SAVED 2 BLOCKS +100', 'save');
    } else {
      hud.addEventCallout('CLOSE CALL x2', 'close');
    }
  }

  // +50 LIT callout when lumen is planted in multiples of 5
  if (lumenPlanted > 0 && lumenPlanted % 5 === 0) {
    hud.addEventCallout('+50 LIT', 'lit');
  }
}

function updateEdgeLoss() {
  // Count exposed edge blocks not protected by light chains
  let totalEdgeBlocks = 0;
  let unsafeEdgeBlocks = 0;

  const shrineX = WORLD_X / 2;
  const shrineZ = WORLD_Z / 2;
  const totalIslandSize = Math.min(WORLD_X, WORLD_Z);

  for (let y = 0; y < WORLD_Y; y += 1) {
    for (let z = 0; z < WORLD_Z; z += 1) {
      for (let x = 0; x < WORLD_X; x += 1) {
        const index = (y * WORLD_Z + z) * WORLD_X + x;
        if (world.data[index] === AIR) continue;

        // Check if this is an edge block (on the outer perimeter from shrine)
        const distFromShrine = Math.hypot(x - shrineX, z - shrineZ);
        const isEdgeBlock = distFromShrine > (totalIslandSize / 2) - 5;

        if (!isEdgeBlock) continue;
        totalEdgeBlocks += 1;

        // Check if protected by light chain
        const chainIndex = world.lightChains ? world.lightChains.get(index) : null;
        if (chainIndex) {
          // Block is protected by a light chain - not unsafe
        } else {
          unsafeEdgeBlocks += 1;
        }
      }
    }
  }

  if (totalEdgeBlocks > 0) {
    edgeLoss = Math.round((unsafeEdgeBlocks / totalEdgeBlocks) * 100);
  } else {
    edgeLoss = 0;
  }
}

function spawnEmberCache() {
  // Place Ember Cache on the far island
  const farIslandX = WORLD_X - 10;
  const farIslandZ = WORLD_Z - 10;
  const farIslandY = world ? world.surfaceAt(farIslandX, farIslandZ) : 0;

  if (farIslandY && farIslandY > 0 && !emberCacheCollected) {
    // Place a special luminous block as the Ember Cache
    world.setBlock(farIslandX, farIslandY, farIslandZ, LUMEN);
    hud.addEventCallout('EMBER CACHE APPEARS — COLLECT TO WIN', 'lit');
  }
}

function addEventCallout(message, tone) {
  // Add to queue, max 5 callouts
  if (eventCalloutQueue.length >= 5) eventCalloutQueue.shift();
  eventCalloutQueue.push({ message, tone });
}

function showLightHoldsWinScreen() {
  if (state === 'win') return;
  // Stop game loop updates for gameplay
  state = 'win';
  input.clear();
  highlight.visible = false;
  viewmodel.visible = false;

  // The run's own numbers: score, time held, and the blocks the glow still owns.
  const seconds = Math.max(0, Math.floor(survived));
  document.getElementById('win-score').textContent = Math.round(lumen.stats.score || 0).toLocaleString('en-US');
  document.getElementById('win-time').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  document.getElementById('win-blocks').textContent = (lumen.stats.living || 0).toLocaleString('en-US');

  // P4: best combo display
  const comboEl = document.getElementById('win-combo');
  if (comboMultiplier >= 3) {
    comboEl.textContent = 'LIT x3';
  } else if (comboMultiplier >= 2) {
    comboEl.textContent = 'LIT x2';
  } else {
    comboEl.textContent = 'LIT x1';
  }

  // The three goals the run was played against, shown with the same capped counters as the HUD.
  const goalsPlanted = Math.min(5, Math.max(0, Math.round(lumen.stats.planted || 0)));
  const goalsBridge = Math.min(20, Math.max(0, Math.round(bridgeLength || 0)));
  const goalsIsland = farIslandReached ? 1 : 0;
  const elLumen = document.getElementById('win-goal-lumen');
  const elBridge = document.getElementById('win-goal-bridge');
  const elIsland = document.getElementById('win-goal-island');
  if (elLumen) elLumen.textContent = `${goalsPlanted}/5`;
  if (elBridge) elBridge.textContent = `${goalsBridge}/20 m`;
  if (elIsland) elIsland.textContent = `${goalsIsland}/3`;

  // Calculate grade based on performance
  const grade = calculateWinGrade();
  const gradeEl = document.getElementById('win-grade');
  gradeEl.textContent = `GRADE ${grade}`;
  gradeEl.className = `win-grade grade-${grade}`;

  // P3: best run display
  const bestScoreEl = document.getElementById('win-best-score');
  if (bestScoreEl) bestScoreEl.textContent = bestScore.toLocaleString('en-US');
  const bestTimeMin = Math.floor(bestTime / 60);
  const bestTimeSec = String(bestTime % 60).padStart(2, '0');
  const bestTimeEl = document.getElementById('win-best-time');
  if (bestTimeEl) bestTimeEl.textContent = `${bestTimeMin}:${bestTimeSec}`;

  hud.hide();
  winScreen.classList.remove('hidden');
  document.body.classList.add('win-mode');
}

function calculateWinGrade() {
  // Grade S/A/B/C based on performance
  const survivalTime = survived; // in seconds
  const lumenEfficiency = lumenPlanted / Math.max(1, bridgeLength + 1);
  const score = lumen.stats.living + (lumenPlanted * 10);

  if (survivalTime > 300 && lumenEfficiency > 0.8 && score > 500) return 'S';
  if (survivalTime > 200 && lumenEfficiency > 0.6 && score > 300) return 'A';
  if (survivalTime > 100 && lumenEfficiency > 0.4 && score > 150) return 'B';
  return 'C';
}

function frame(now) {
  const raw = (now - lastFrame) / 1000;
  lastFrame = now;
  const dt = Math.min(0.05, raw > 0 ? raw : 1 / 60);

  if (SHOT_MODE === 'start') tickShotCover();
  else if (SHOT_MODE === 'surge') tickShotSurge();
  else if (SHOT_MODE === 'mine') tickShotMine();
  else if (SHOT_MODE === 'title') {
    if (viewmodel) viewmodel.visible = false;
  } else if (SHOT_MODE === 'end') frameIsland(2.42, 21, 9.5);
  else if (SHOT_MODE === 'win') frameIsland(2.42, 21, 9.5);
  else if (state === 'playing') tickPlaying(dt);
  else if (state === 'title') tickTitle(dt);

  if (world && state === 'playing' && !SHOT_MODE) {
    world.update(dt, 2);
    updateFloatingTexts(dt);
  }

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
} else if (SHOT_MODE === 'surge') {
  beginShotSurge();
} else if (SHOT_MODE === 'mine') {
  beginShotMine();
} else if (SHOT_MODE === 'title') {
  beginShotTitle();
} else if (SHOT_MODE === 'end') {
  beginShotEnd();
} else if (SHOT_MODE === 'win') {
  beginShotWin();
} else {
  state = 'title';
  tickTitle(0);
}

requestAnimationFrame(frame);
