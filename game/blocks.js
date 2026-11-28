// The block registry of LUMENFALL: one array of block kinds, their colours and what they drop.
// Everything that renders, mines or places a block reads its numbers from here.
// Light numbers live here too, since the world, the dark and the HUD all speak the same scale.

export const AIR = 0;
export const MOSS = 1;
export const LOAM = 2;
export const STONE = 3;
export const DEEPSTONE = 4;
export const LUMEN = 5;

/**
 * Light levels run from 0 (absolute dark) to 9 (a fresh lumen crystal). Air carries one level per
 * step, so a crystal reaches about eight blocks of open air — enough to carve a roomy pocket of
 * safety, not enough to hold the whole island.
 */
export const MAX_LIGHT = 9;
/** A newly placed lumen block carries this much light. */
export const LUMEN_POWER = 9;
/** A cell at or above this light is "living": it is not being eaten by the dark. */
export const LIGHT_ALIVE = 2;
/**
 * Seconds a block survives in the dark. Blocks that have never been lit get a long grace so the
 * island is not gone before the player has walked it; blocks that fall back into the dark after
 * being lit crumble quickly, which is what makes losing a light source hurt.
 */
export const DARK_GRACE_LIT = 16;
export const DARK_GRACE_DARK = 100;

/**
 * Every block kind.
 *  color      flat base colour of its faces
 *  glow       true for lumen crystals: they emit light and are drawn with an emissive material
 *  drop       the block added to the pouch when one is mined
 *  light      light the block itself emits when it is a lumen crystal
 */
export const BLOCKS = [
  { id: AIR, name: 'Air', color: 0x000000, solid: false, glow: false, drop: AIR, light: 0 },
  { id: MOSS, name: 'Moss', color: 0x4e7d5c, solid: true, glow: false, drop: LOAM, light: 0 },
  { id: LOAM, name: 'Loam', color: 0x6b5240, solid: true, glow: false, drop: LOAM, light: 0 },
  { id: STONE, name: 'Stone', color: 0x6c7480, solid: true, glow: false, drop: STONE, light: 0 },
  { id: DEEPSTONE, name: 'Deepstone', color: 0x3b4150, solid: true, glow: false, drop: DEEPSTONE, light: 0 },
  { id: LUMEN, name: 'Lumen', color: 0x63ffd6, solid: true, glow: true, drop: LUMEN, light: LUMEN_POWER },
];

/** The blocks the pouch can hold and the hotbar offers, in slot order. */
export const HOTBAR = [LOAM, STONE, MOSS, DEEPSTONE, LUMEN];

export function blockOf(id) {
  return BLOCKS[id] || BLOCKS[AIR];
}

export function isSolid(id) {
  const block = BLOCKS[id];
  return !!block && block.solid;
}
