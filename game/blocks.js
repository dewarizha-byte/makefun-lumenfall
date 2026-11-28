// The material table of LUMENFALL.
//
// Every number the world, the light simulation, the renderer and the HUD need about a block lives
// here: its colour, how long it takes to mine, what it drops, and whether it is a light source.
// Keeping the registry in one place means a block can never look like one thing and behave like
// another.

export const AIR = 0;
export const MOSS = 1;
export const LOAM = 2;
export const STONE = 3;
export const DEEPSTONE = 4;
export const LUMEN = 5;
export const BARK = 6;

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
    id: MOSS, name: 'Moss', color: 0x63a267, solid: true, glow: false,
    drop: MOSS, light: 0, hardness: 0.22, dust: 0x6f9a72,
  },
  {
    id: LOAM, name: 'Loam', color: 0x7c5c3a, solid: true, glow: false,
    drop: LOAM, light: 0, hardness: 0.3, dust: 0x7d6142,
  },
  {
    id: STONE, name: 'Stone', color: 0x78848f, solid: true, glow: false,
    drop: STONE, light: 0, hardness: 0.52, dust: 0x8a949f,
  },
  {
    id: DEEPSTONE, name: 'Deepstone', color: 0x303748, solid: true, glow: false,
    drop: DEEPSTONE, light: 0, hardness: 0.78, dust: 0x414b60,
  },
  {
    id: LUMEN, name: 'Lumen', color: 0x21e2bd, solid: true, glow: true,
    drop: LUMEN, light: LUMEN_POWER, hardness: 0.55, dust: 0xa8fff0,
  },
  {
    id: BARK, name: 'Phosphorwood', color: 0x46382f, solid: true, glow: false,
    drop: BARK, light: 0, hardness: 0.36, dust: 0x5c4a3b,
  },
];

/** Blocks the pouch can hold, in hotbar order. */
export const HOTBAR = [LOAM, STONE, BARK, MOSS, LUMEN];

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
