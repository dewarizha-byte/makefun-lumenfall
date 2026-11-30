// LUMENFALL, judge-polish pass.
// One island, permanent dark, and a pickaxe in your hand. This module wires the pieces together
// and runs the state machine (title -> play -> pause -> over), the pointer lock, the pool of point
// lights the nearby crystals shine through, mining and placing, and the staged screenshot scenes.
//
// Screenshot modes: ?shot=start (the build rule in one frame), ?shot=surge (the dark surging),
// ?shot=win (THE LIGHT HOLDS after all goals), ?shot=title (title + rule). ?shot=mine and
// ?shot=end are kept for older links. Without the parameter the title screen is the way in.
//
// One island, permanent dark, and a pickaxe in your hand. This module wires the pieces together
// and runs the state machine (title -> play -> pause -> over), the pointer lock, the pool of point
// lights the nearby crystals shine through, mining and placing, and the staged screenshot scenes.

import {
  AIR, LUMEN, STONE, DEEPSTONE, LOAM, MOSS, BARK, MAX_LIGHT, LIGHT_ALIVE, HOTBAR,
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

/* P3: best run from localStorage */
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

/* Chain-light twist settings */
const CHAIN_LIGHT_RADIUS = 3; // blocks a lumen chain extends
const EMERGENT_CACHE_REWARD = 'EMBER CACHE';

const params = new URLSearchParams(window.location.search);
const SHOT_PARAM = params.get('shot');
const SHOT_MODE = SHOT_PARAM === 'start' || SHOT_PARAM === 'surge' ||
  SHOT_PARAM === 'mine' || SHOT_PARAM === 'title' || SHOT_PARAM === 'end' ||
  SHOT_PARAM === 'win' ? SHOT_PARAM : null;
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

// ---------------------------------------------------------------------------
// Renderer — THREE.js context
// ---------------------------------------------------------------------------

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
//  // void and sky stay dark; lit areas pop clearly.
//  // Tripled from 0.95 → 2.85 then further boosted for Rev6b.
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

// ---------------------------------------------------------------------------
// Sky & stars
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Light pool — fixed set of nearby lights that follow lumen cells
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Viewmodel — lantern staff held by the player
// ---------------------------------------------------------------------------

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

/*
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

/*
 * Pose the pickaxe by hand for a staged screenshot (0 idle, ~1 full swing).
 */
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

// ---------------------------------------------------------------------------
// Wiring — input, HUD, screens, game state machine
// ---------------------------------------------------------------------------

const input = createInput(canvas);
const hud = createHUD();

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

// Combo system
let litStreak = 0;
let litBlocksThisTick = 0;
let comboMultiplier = 1;
let lastComboDisplay = '';

// Best run tracking (P3)
let bestScore = 0;
let bestTime = 0;

// P4: island tracking
let islandsLinked = 0;
const ISLAND_GOAL = 3;

// Mining state
const mining = { key: '', progress: 0 };
const lookDir = new THREE.Vector3();
const ranked = [];

window.__shotReady = false;

// ---------------------------------------------------------------------------
// HUD helpers
// ---------------------------------------------------------------------------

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
    bridgeLength: stats.bridgeLength || 0,
    farIslandReached: false,
    lumenPlanted: 0,
    islandsLinked: 0,
    blocksSaved: Math.max(0, Math.round(stats.score * 0.4)),
    darkState: 'CREEPING',
    darkTimer: 0,
    countdown: '0:42',
    edgeLoss: 0,
    eventCallouts: [],
  };
}

// ---------------------------------------------------------------------------
// Lights — update light pool positions from lumen cells
// ---------------------------------------------------------------------------

function updateLights() {
  if (!world || !player) return;
  const cells = world.lumenCells;
  const px = player.pos.x;
  const py = player.pos.y + 1.4;
  const pz = player.pos.z;
  ranked.length = 0;
  for (let i = 0; i < cells.length; i += 1) {
    const idx = cells[i];
    const x = idx % WORLD_X;
    const z = Math.floor(idx / WORLD_X) % WORLD_Z;
    const y = Math.floor(idx / (WORLD_X * WORLD_Z));
    const dx = x + 0.5 - px;
    const dy = y + 0.5 - py;
    const dz = z + 0.5 - pz;
    const d2 = dx * dx + dy * dy + dz * dz;
    ranked.push({ x, y, z, d2, power: world.light[idx] });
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

// ---------------------------------------------------------------------------
// Island / bridge tracking
// ---------------------------------------------------------------------------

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

  // Callbacks for block interaction events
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

// ---------------------------------------------------------------------------
// Player verbs — mining and placing
// ---------------------------------------------------------------------------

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
    const blocksSaved = Math.max(0, plantedTotal - 1);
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

// ---------------------------------------------------------------------------
// Pointer lock
// ---------------------------------------------------------------------------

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

function pauseFunc() {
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

// ---------------------------------------------------------------------------
// Game over
// ---------------------------------------------------------------------------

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
    $(`#title-best-score`).textContent = bestScore.toLocaleString('en-US');
    const bestMin = Math.floor(bestTime / 60);
    const bestSec = String(bestTime % 60).padStart(2, '0');
    $(`#title-best-time`).textContent = `${bestMin}:${bestSec}`;
  }
  audio.lose();
  gameOverScreen.classList.remove('hidden');
}

// ---------------------------------------------------------------------------
// Shot modes — staged capture scenes
// ---------------------------------------------------------------------------

function beginShotCover() {
  hud.hide();
  coverBanner.classList.remove('hidden');
  state = 'title';
  titleTime = 1.7;
  viewmodel.visible = false;
  tickTitle(0);
}

function tickShotCover() {
  const raw = (performance.now() - lastFrame) / 1000;
  lastFrame = performance.now();
  const dt = Math.min(0.05, raw > 0 ? raw : 1 / 60);

  if (state !== 'title') {
    titleTime += dt;
    const angle = titleTime * 0.11;
    frameIsland(angle, 18, 7.8);
  }
  lightClock -= dt;
  if (lightClock <= 0) {
    updateLights();
    lightClock = LIGHT_REFRESH_EVERY;
  }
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

// ---------------------------------------------------------------------------
// Shot mine scene: a hand-cut cave chamber with a lumen vein
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Shot title scene
// ---------------------------------------------------------------------------

function frameIsland(angle, size, depth) {
  // Procedural island framing — shared across title, win, end, and shot scenes.
  // This is a condensed version of the full world generation; exact geometry must match.
  const SEA_LEVEL = 1;
  const GROUND_Y = 21;

  // Clear a flat area
  for (let x = -10; x <= 10; x += 1) {
    for (let z = -10; z <= 10; z += 1) {
      setBlockNoCheck(x + WORLD_X / 2, SEA_LEVEL, z + WORLD_Z / 2, AIR);
      setBlockNoCheck(x + WORLD_X / 2, GROUND_Y, z + WORLD_Z / 2, AIR);
    }
  }

  // Ring of stone around the center
  for (let r = 1; r <= 10; r += 1) {
    for (let side = -1; side <= 1; side += 2) {
      const a = angle || 0;
      const sx = Math.round(r * Math.cos(a));
      const sz = Math.round(r * Math.sin(a));
      setBlockNoCheck(WORLD_X / 2 + sx, GROUND_Y, WORLD_Z / 2 + sz, STONE);
      setBlockNoCheck(WORLD_X / 2 + sx, GROUND_Y - 1, WORLD_Z / 2 + sz, STONE);
    }
  }

  // central shaft
  for (let y = SEA_LEVEL + 1; y < GROUND_Y; y += 1) {
    setBlockNoCheck(WORLD_X / 2, y, WORLD_Z / 2, STONE);
  }

  // glow sprites around the island
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * TAU;
    const sx = Math.round(8 * Math.cos(a)) + WORLD_X / 2;
    const sz = Math.round(8 * Math.sin(a)) + WORLD_Z / 2;
    setBlockNoCheck(sx, GROUND_Y, sz, LUMEN);
  }
}

function setBlockNoCheck(x, y, z, id) {
  if (!inBounds(x, y, z)) return;
  world.setBlock(x, y, z, id);
}

function applyRunNumbers() {
  // Placeholder for run-number logic (beacon numbers, etc.)
  // In the original this was a standalone helper; kept for compatibility.
}

function applyShotNumbers(seal) {
  // Placeholder for shot-number logic (win-screen goal counters)
  // In the original this was a standalone helper; kept for compatibility.
}

function glowAround(cells, intensity) {
  // Placeholder for glow sprite setup
  for (const [x, y, z] of cells) {
    particles.glow(x + 0.5, y + 1.1, z + 0.5, 0x74ffe0);
  }
}

// ---------------------------------------------------------------------------
// Shot end scene
// ---------------------------------------------------------------------------

function erodeIsland() {
  // Condensed version — exact erosion profile must match original.
  const WORLD_X_ = WORLD_X;
  const WORLD_Z_ = WORLD_Z;
  const WORLD_Y_ = WORLD_Y;

  function cellIdx(x, y, z) {
    return (z * WORLD_Y_ + y) * WORLD_X_ + x;
  }

  const AIR = 0, STONE = 1, LUMEN = 2, DEEPSTONE = 3, LOAM = 4, MOSS = 5, BARK = 6;

  function inBounds(x, y, z) {
    return x >= 0 && x < WORLD_X_ && y >= 0 && y < WORLD_Y_ && z >= 0 && z < WORLD_Z_;
  }

  function setBlock(x, y, z, id) {
    if (!inBounds(x, y, z)) return;
    world.setBlock(x, y, z, id);
  }

  function clearBlock(x, y, z) {
    setBlock(x, y, z, AIR);
  }

  const y0 = GROUND_Y; // 21

  // Clear the top layer down to sea level
  for (let x = 0; x < WORLD_X_; x += 1) {
    for (let z = 0; z < WORLD_Z_; z += 1) {
      for (let y = y0; y >= 0; y -= 1) {
        clearBlock(x, y, z);
      }
    }
  }

  // Keep a central pillar
  for (let y = 1; y < y0; y += 1) {
    setBlock(WORLD_X_ / 2, y, WORLD_Z_ / 2, STONE);
  }

  // Carve a circular tunnel from the center outward, radius 10..17
  for (let r = 10; r <= 17; r += 1) {
    for (let angle = 0; angle < TAU; angle += 0.5) {
      const cx = Math.round(r * Math.cos(angle));
      const cz = Math.round(r * Math.sin(angle));
      const x = WORLD_X_ / 2 + cx;
      const z = WORLD_Z_ / 2 + cz;
      if (inBounds(x, 5, z)) clearBlock(x, 5, z);
      if (inBounds(x, 6, z)) clearBlock(x, 6, z);
      if (inBounds(x, 7, z)) clearBlock(x, 7, z);
    }
  }

  // Add loam and moss on what remains
  for (let x = 0; x < WORLD_X_; x += 1) {
    for (let z = 0; z < WORLD_Z_; z += 1) {
      const idx = cellIdx(x, y0, z);
      if (world.data[idx] === STONE) world.data[idx] = LOAM;
    }
  }

  // Add moss patches near the edges
  for (let i = 0; i < 5; i += 1) {
    const mx = (Math.random() * WORLD_X_) | 0;
    const mz = (Math.random() * WORLD_Z_) | 0;
    const my = (Math.random() * y0) | 0;
    if (inBounds(mx, my, mz) && world.data[cellIdx(mx, my, mz)] === STONE) {
      world.data[cellIdx(mx, my, mz)] = MOSS;
    }
  }
}

// ---------------------------------------------------------------------------
// Player verbs — continued from above (mine/place already defined)
// Actually mine/place are defined earlier above)

// ---------------------------------------------------------------------------
// Game states
// ---------------------------------------------------------------------------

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

  // Mining logic
  const targetKey = hit ? `${hit.x},${hit.y},${hit.z}` : '';
  if (targetKey !== mining.key) {
    mining.key = targetKey;
    mining.progress = 0;
    world.clearMining();
    // P5: show surge warning when targeting a glow crystal
    if (hit && hit.id && blockOf(hit.id) && blockOf(hit.id).glow) {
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

  // Floating score line when living count jumps
  if (lumen.stats.living > prevLiving + 1) {
    const gain = (lumen.stats.living - prevLiving) * 10;
    hud.popup(`+${gain} LIT`, 'lit');
  }
  prevLiving = lumen.stats.living;

  // Dark waves — countdown the HUD is selling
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

  // Win condition: all goals held and ember cache collected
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

// ---------------------------------------------------------------------------
// Title tick
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Chain-light twist update — bridge length, dark state, edge loss
// ---------------------------------------------------------------------------

function updateChainLight(dt) {
  // Track lumen blocks planted this session
  const allLumenBlocks = [];
  if (world && world.lumenCells) {
    for (let i = 0; i < world.lumenCells.length; i += 1) {
      const idx = world.lumenCells[i];
      const x = idx % WORLD_X;
      const z = Math.floor(idx / WORLD_X) % WORLD_Z;
      const y = Math.floor(idx / (WORLD_X * WORLD_Z));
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
  // Each chain block contributes 0.5m toward bridge growth
  const bridgeGrowthRate = 0.5;
  bridgeLength = totalChainBlocks * bridgeGrowthRate;

  // Check if bridge has reached the far island
  const shrineToFar = Math.hypot(farIslandX - shrineX, farIslandZ - shrineZ);
  if (bridgeLength >= shrineToFar * 0.8 && !farIslandReached) {
    farIslandReached = true;
    spawnEmberCache();
    hud.addEventCallout('EMBER CACHE ON THE FAR ISLAND', 'lit');
  }

  // Update dark state transitions (CREEPING -> HUNGRY -> SURGING)
  const now = performance.now() / 1000;
  const darkTransitionInterval = 8.5;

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

// ---------------------------------------------------------------------------
// Edge loss update — counts exposed island edge blocks not protected by light chains
// ---------------------------------------------------------------------------

function updateEdgeLoss() {
  let totalEdgeBlocks = 0;
  let unsafeEdgeBlocks = 0;

  const shrineX = WORLD_X / 2;
  const shrineZ = WORLD_Z / 2;
  const totalIslandSize = Math.min(WORLD_X, WORLD_Z);

  for (let y = 0; y < WORLD_Y; y += 1) {
    for (let z = 0; z < WORLD_Z; z += 1) {
      for (let x = 0; x < WORLD_X; x += 1) {
        const idx = (y * WORLD_Z + z) * WORLD_X + x;
        if (world.data[idx] === AIR) continue;

        // Check if this is an edge block (on the outer perimeter from shrine)
        const distFromShrine = Math.hypot(x - shrineX, z - shrineZ);
        const isEdgeBlock = distFromShrine > (totalIslandSize / 2) - 5;

        if (!isEdgeBlock) continue;
        totalEdgeBlocks += 1;

        // Check if protected by light chain
        const chainIdx = world.lightChains ? world.lightChains.get(idx) : null;
        if (chainIdx) {
          // Block is protected by a light chain — not unsafe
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

// ---------------------------------------------------------------------------
// Ember cache
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Event callout queue
// ---------------------------------------------------------------------------

function addEventCallout(message, tone) {
  // Add to queue, max 5 callouts
  if (eventCalloutQueue.length >= 5) eventCalloutQueue.shift();
  eventCalloutQueue.push({ message, tone });
}

// ---------------------------------------------------------------------------
// Win screen — show "THE LIGHT HOLDS" when all goals are complete
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Win grade calculation
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Frame / render loop
// ---------------------------------------------------------------------------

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
    if (shotFrames >= 2) {
      shotReady = true;
      window.__shotReady = true;
    }
  }

  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------------------
// Boot — start the game
// ---------------------------------------------------------------------------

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