// The material table of LUMENFALL.
//
// Every number the world, the light simulation, the renderer and the HUD need about a block lives
// here: its colour, how long it takes to mine, what it drops, and whether it is a light source.
// It also paints each block's 16x16 pixel-art face, so rock looks like rock and lumen looks like
// something alive rather than a coloured cube.

const THREE = window.THREE;

export const AIR = 0;
export const MOSS = 1;
export const LOAM = 2;
export const STONE = 3;
export const DEEPSTONE = 4;
export const LUMEN = 5;
export const BARK = 6;

export const VOID_STONE = 7;

export const ROOT_SOIL = 8;

export const PHOSPHORWOOD = 9;

/**
     * Light is an integer field from 0 (unlit) to MAX_LIGHT. One point is lost per step through air
 * and three per step through solid rock, so a crystal fills the cave around it and stains the few
 * blocks of wall it can reach, but never the whole island.
 */
export const MAX_LIGHT = 12;
export const LUMEN_POWER = 12;
/** At this level a solid block counts as "living" and stops its decay timer. */
export const LIGHT_ALIVE = 2;

/**
 * How long a solid block lasts in the dark, in seconds. Rock that has been lit and then lost its
 * light cracks quickly — losing a light source has to hurt. Rock that has never been lit gets a
 * long, staggered grace so the island erodes in a ragged line instead of vanishing at once.
 */
export const DARK_GRACE_LIT = 14;
export const DARK_GRACE_DARK = 88;

/**
 * Block kinds.
 *   color    base face colour before the light field tints it
 *   solid    blocks the player and can be mined
 *   glow     a lumen crystal: emits light and ignores the light tint
 *   light    light level the block emits from its own cell
 *   hardness seconds of holding the mouse to break one
 *   dust     colour of the chips thrown when it breaks
 */
export const BLOCKS = [
  {
    id: AIR, name: 'Air', color: 0x000000, solid: false, glow: false,
    drop: AIR, light: 0, hardness: 0, dust: 0x000000,
  },
  {
    // Dark moss stone: the island's crust is cold grey rock furred with teal moss.
    id: MOSS, name: 'Mossrock', color: 0x6daa76, solid: true, glow: false,
    drop: MOSS, light: 0, hardness: 0.22, dust: 0x7daa8c,
  },
  {
    id: LOAM, name: 'Loam', color: 0x5b523a, solid: true, glow: false,
    drop: LOAM, light: 0, hardness: 0.3, dust: 0x6b5244,
  },
  {
    id: STONE, name: 'Stone', color: 0x8c98a5, solid: true, glow: false,
    drop: STONE, light: 0, hardness: 0.52, dust: 0x9eaaad,
  },
  {
    id: DEEPSTONE, name: 'Deepstone', color: 0x424f60, solid: true, glow: false,
    drop: DEEPSTONE, light: 0, hardness: 0.78, dust: 0x525d70,
  },
  {
    id: LUMEN, name: 'Lumen', color: 0x80ffff, solid: true, glow: true,
    drop: LUMEN, light: LUMEN_POWER, hardness: 0.55, dust: 0xc8ffff,
  },
  {
    id: BARK, name: 'Phosphorwood', color: 0x5b4230, solid: true, glow: false,
    drop: BARK, light: 0, hardness: 0.36, dust: 0x6b5240,
  },
  {
    // Void stone: dark fissure rock that the darkness has claimed.
    id: VOID_STONE, name: 'Void Stone', color: 0x324a5a, solid: true, glow: false,
    drop: VOID_STONE, light: 0, hardness: 0.28, dust: 0x223a4a,
  },
  {
    // Root soil: rich dark earth infused with lumen root tendrils.
    id: ROOT_SOIL, name: 'Root Soil', color: 0x526642, solid: true, glow: false,
    drop: ROOT_SOIL, light: 0, hardness: 0.18, dust: 0x627652,
  },
  {
    // Phosphorwood: glowing burnt wood that holds light longer.
    id: PHOSPHORWOOD, name: 'Phosphorwood', color: 0x5b3a2f, solid: true, glow: false,
    drop: PHOSPHORWOOD, light: 0, hardness: 0.32, dust: 0x6b4a3b,
  },
];

/** Blocks the pouch can hold, in hotbar order. */
export const HOTBAR = [LOAM, STONE, BARK, MOSS, LUMEN, VOID_STONE, ROOT_SOIL, PHOSPHORWOOD];

export function blockOf(id) {
  return BLOCKS[id] || BLOCKS[AIR];
}

export function isSolid(id) {
  const block = BLOCKS[id];
  return !!block && block.solid;
}

export function isGlow(id) {
  const block = BLOCKS[id];
  return !!block && block.glow;
}

// --------------------------------------------------------------- pixel textures

const TEX = 16;

function mulberry32(a) {
  let seed = a | 0;
  return function random() {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp255(value) {
  return value < 0 ? 0 : value > 255 ? 255 : Math.round(value);
}

function rgb(r, g, b) {
  return `rgb(${clamp255(r)},${clamp255(g)},${clamp255(b)})`;
}

/** A tiny palette helper: base colour scaled, nudged toward a second shade. */
function tone(base, factor, warm) {
  return {
    r: base.r * 255 * factor + (warm ? warm.r : 0),
    g: base.g * 255 * factor + (warm ? warm.g : 0),
    b: base.b * 255 * factor + (warm ? warm.b : 0),
  };
}

const textureCache = new Map();

/**
 * Paint one face of a block.
 * Face indices follow BoxGeometry: 0 +x, 1 -x, 2 +y (top), 3 -y (bottom), 4 +z, 5 -z.
 */
export function makeBlockTexture(id, face) {
  const key = id * 8 + face;
  if (textureCache.has(key)) return textureCache.get(key);

  const block = blockOf(id);
  const canvas = document.createElement('canvas');
  canvas.width = TEX;
  canvas.height = TEX;
  const ctx = canvas.getContext('2d');
  const random = mulberry32((id * 7349 + face * 911 + 17) >>> 0);
  const base = new THREE.Color(block.color);
  const top = face === 2;
  const bottom = face === 3;

  for (let py = 0; py < TEX; py += 1) {
    for (let px = 0; px < TEX; px += 1) {
      const n = random();
      let factor = 0.82 + n * 0.26;
      let r = base.r * 255 * factor;
      let g = base.g * 255 * factor;
      let b = base.b * 255 * factor;

      if (id === LUMEN) {
        // Faceted crystal: diagonal bands, a bright core and a few white glints.
        const band = (px + py) % 6;
        factor = 0.72 + (band < 2 ? 0.4 : 0.14) + n * 0.2;
        r = 40 * factor + 40;
        g = 210 * factor + 30;
        b = 180 * factor + 26;
        if (n > 0.93) { r = 226; g = 255; b = 249; }
        else if (n < 0.06) { r *= 0.42; g *= 0.6; b *= 0.6; }
      } else if (id === MOSS) {
        // Cold grey stone with teal moss creeping across it in soft patches — not grass.
        factor = 0.82 + n * 0.26;
        r = 90 * factor; g = 100 * factor; b = 106 * factor;
        if ((px * 3 + py * 5 + face) % 23 === 0) factor *= 0.76;
        const mossMask = Math.sin(px * 0.85 + face * 1.7)
          + Math.sin(py * 0.7 + 1.1)
          + Math.sin((px + py) * 0.52 + face);
        const mossy = top ? mossMask > 0.15 : mossMask > 0.85;
        if (mossy) {
          factor = 0.8 + n * 0.3;
          r = 38 * factor + 6;
          g = 82 * factor + 8;
          b = 84 * factor + 8;
          if (n > 0.9) { r = 96 * factor; g = 168 * factor; b = 158 * factor; }
          else if (n < 0.12) { r = 24; g = 44; b = 44; }
        } else if (n > 0.94) {
          // A pale fleck of old stone under the moss.
          r = 152; g = 162; b = 166;
        }
      } else if (id === STONE) {
        factor = 0.8 + n * 0.26;
        if ((px * 2 + py * 3) % 17 === 0) factor *= 0.68;
        if (py === 0 && top) factor *= 1.12;
        r = 122 * factor; g = 134 * factor; b = 146 * factor;
      } else if (id === DEEPSTONE) {
        factor = 0.72 + n * 0.34;
        r = 52 * factor; g = 60 * factor; b = 84 * factor;
        if (n > 0.94) { r = 124; g = 142; b = 172; }
      } else if (id === BARK) {
        const streak = Math.sin(px * 2.4 + (face % 3)) * 0.1;
        factor = 0.72 + n * 0.2 + streak;
        r = 86 * factor; g = 66 * factor; b = 48 * factor;
        if (px % 4 === 0) factor *= 0.82;
      } else {
        // Loam: cold dark earth with a scatter of pale grit, not warm garden dirt.
        factor = 0.8 + n * 0.28;
        if (n > 0.9) factor *= 0.6;
        if (n < 0.05) { r = 126; g = 116; b = 104; }
        else { r = 92 * factor; g = 78 * factor; b = 64 * factor; }
      }

      if (bottom) { r *= 0.82; g *= 0.82; b *= 0.82; }
      ctx.fillStyle = rgb(r, g, b);
      ctx.fillRect(px, py, 1, 1);
    }
  }

  // A dark one-pixel border and a light top edge give every cube a readable silhouette.
  ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
  ctx.fillRect(0, 0, TEX, 1);
  ctx.fillRect(0, TEX - 1, TEX, 1);
  ctx.fillRect(0, 0, 1, TEX);
  ctx.fillRect(TEX - 1, 0, 1, TEX);
  if (top) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.fillRect(1, 1, TEX - 2, 1);
  } else {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.fillRect(1, 1, TEX - 2, 1);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
    ctx.fillRect(1, TEX - 2, TEX - 2, 1);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestMipmapNearestFilter;
  texture.generateMipmaps = true;
  texture.encoding = THREE.sRGBEncoding;
  texture.needsUpdate = true;
  textureCache.set(key, texture);
  return texture;
}
