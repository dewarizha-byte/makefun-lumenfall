// The HUD: the score, lumen in the pouch, island vitality, the spawn core's health, the light
// radius at the player, the hotbar, the crosshair's warning lines and the toast. Everything is
// plain DOM already in index.html; this module only writes text and class names.

import { BLOCKS, HOTBAR, MAX_LIGHT } from './blocks.js';

const $ = (id) => document.getElementById(id);

export function createHud() {
  const hud = $('hud');
  const vignette = $('vignette');
  const scoreValue = $('score-value');
  const lumenValue = $('lumen-value');
  const vitalityValue = $('vitality-value');
  const vitalityFill = $('vitality-fill');
  const coreValue = $('core-value');
  const coreFill = $('core-fill');
  const lightValue = $('light-value');
  const lightFill = $('light-fill');
  const lightHint = $('light-hint');
  const warning = $('warning');
  const toastEl = $('toast');
  const hotbarEl = $('hotbar');
  const seedValue = $('seed-value');

  let slots = [];
  let lastScore = -1;
  let lastLumen = -1;
  let lastLight = -1;
  let lastVitality = -1;
  let lastCore = -1;
  let lastWarning = '';
  let lastSelected = -1;
  let lastCounts = [];
  let toastTimer = 0;

  function buildHotbar(inventory, selected) {
    hotbarEl.textContent = '';
    slots = [];
    HOTBAR.forEach((id, index) => {
      const block = BLOCKS[id];
      const slot = document.createElement('div');
      slot.className = 'slot';
      const key = document.createElement('span');
      key.className = 'key';
      key.textContent = String(index + 1);
      const count = document.createElement('span');
      count.className = 'count';
      count.textContent = String(inventory[id] || 0);
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = block.name;
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.style.setProperty('--chip', `#${block.color.toString(16).padStart(6, '0')}`);
      slot.append(key, count, name, chip);
      hotbarEl.append(slot);
      slots.push({ root: slot, count });
    });
    lastCounts = HOTBAR.map((id) => inventory[id] || 0);
    lastSelected = -1;
    updateSelection(selected);
  }

  function updateSelection(selected) {
    if (selected === lastSelected) return;
    slots.forEach((slot, index) => {
      slot.root.classList.toggle('selected', index === selected);
    });
    lastSelected = selected;
  }

  function update(data) {
    if (data.score !== lastScore) {
      scoreValue.textContent = data.score.toLocaleString('en-US');
      lastScore = data.score;
    }
    if (data.lumen !== lastLumen) {
      lumenValue.textContent = String(data.lumen);
      lastLumen = data.lumen;
    }

    const light = data.light || 0;
    if (light !== lastLight) {
      lightValue.textContent = `${light}/${MAX_LIGHT}`;
      lightFill.style.width = `${Math.max(2, (light / MAX_LIGHT) * 100)}%`;
      lightFill.classList.toggle('none', light === 0);
      lightHint.textContent = light >= 2
        ? 'lumen within reach'
        : light === 1 ? 'the glow is fading' : 'find a lumen crystal';
      vignette.classList.toggle('dark', light === 0);
      lastLight = light;
    }

    const vitality = Math.max(0, Math.min(1, data.vitality));
    if (Math.abs(vitality - lastVitality) > 0.0005) {
      vitalityValue.textContent = `${(vitality * 100).toFixed(1)}%`;
      vitalityFill.style.width = `${Math.max(0, vitality * 100)}%`;
      vitalityFill.classList.toggle('low', vitality < 0.5);
      lastVitality = vitality;
    }

    const core = Math.max(0, Math.min(1, data.core));
    if (Math.abs(core - lastCore) > 0.001) {
      coreValue.textContent = `${Math.round(core * 100)}%`;
      coreFill.style.width = `${Math.max(0, core * 100)}%`;
      coreFill.classList.toggle('low', core < 0.45);
      lastCore = core;
    }

    let message = '';
    if (core < 0.5 && data.far) message = 'THE SPAWN CORE IS CRUMBLING BEHIND YOU';
    else if (light === 0) message = 'YOU ARE IN THE DARK — PLANT A LUMEN';
    if (message !== lastWarning) {
      warning.textContent = message;
      warning.classList.toggle('hidden', message === '');
      lastWarning = message;
    }

    HOTBAR.forEach((id, index) => {
      const amount = data.inventory[id] || 0;
      if (amount !== lastCounts[index]) {
        slots[index].count.textContent = String(amount);
        slots[index].root.classList.toggle('empty', amount === 0);
        lastCounts[index] = amount;
      }
    });
    updateSelection(data.selected);
  }

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2100);
  }

  function setSeed(seed) {
    seedValue.textContent = String(seed);
  }

  // The closing stats: how much of the island was alive at the end, how many crystals the player
  // planted across the run, and how long they kept the dark off.
  function setGameOverStats(data) {
    const seconds = Math.max(0, Math.floor(data.survived || 0));
    const minutes = Math.floor(seconds / 60);
    $('stat-living').textContent = (data.living || 0).toLocaleString('en-US');
    $('stat-planted').textContent = (data.planted || 0).toLocaleString('en-US');
    $('stat-time').textContent = `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
  }

  return {
    update,
    buildHotbar,
    toast,
    setSeed,
    setGameOverStats,
    show() {
      hud.classList.remove('hidden');
    },
    hide() {
      hud.classList.add('hidden');
      vignette.classList.remove('dark');
    },
    getScore() {
      return String(lastScore);
    },
  };
}
