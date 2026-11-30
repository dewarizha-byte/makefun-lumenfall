// The HUD.
// LUMENFALL: renders score, HUD panels, hotbar, popups, world vitals
//
// Score, planted lumen, world vitality, the shrine core's health, the light reaching the player,
// the hotbar, the objective and dark-wave countdown, the warning line, the toast and the floating
// score popups. Every element already exists in index.html; this module only writes text and
// classes.

import { BLOCKS, HOTBAR, MAX_LIGHT } from './blocks.js';

const $ = (id) => document.getElementById(id);

function swatch(block) {
  return '#' + block.color.toString(16).padStart(6, '0');
}

function clock(seconds) {
  const total = Math.max(0, Math.ceil(seconds || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function createHud() {
  const hud = $('hud');
  const vignette = $('vignette');
  const scoreValue = $('score-value');
  const plantedValue = $('planted-value');
  const plantedNote = $('planted-note');
  const comboMeter = $('combo-meter');
  const comboValue = $('combo-value');
  const vitalityValue = $('vitality-value');
  const vitalityFill = $('vitality-fill');
  const vitalityNote = $('vitality-note');
  const coreValue = $('core-value');
  const coreFill = $('core-fill');
  const lightValue = $('light-value');
  const lightFill = $('light-fill');
  const lightHint = $('light-hint');
  const objectiveText = $('objective-text');
  const waveClockEl = $('wave-clock');
  const waveClockBox = waveClockEl.parentElement;
  const waveValue = $('wave-value');
  const popupsEl = $('popups');
  const warning = $('warning');
  const toastEl = $('toast');
  const hotbarEl = $('hotbar');
  const seedValue = $('seed-value');
  const lanternTierEl = $('lantern-tier');
  const explorationChipEl = $('exploration-chip');
  const goalChecklistEl = $('goal-checklist');
  const goalItem1 = $('goal-item-1');
  const goalItem2 = $('goal-item-2');
  const goalItem3 = $('goal-item-3');
  const darkStatusEl = $('dark-status');
  const darkState = $('dark-state');
  const darkCountdown = $('dark-countdown');
  const darkProgressValue = $('dark-progress-value');
  const surgeTimerEl = $('surge-timer');
  const surgeValue = $('surge-value');

  let slots = [];
  let lastScore = -1;
  let lastPlanted = -1;
  let lastLumen = -1;
  let lastLight = -1;
  let lastVitality = -1;
  let lastCore = -1;
  let lastWarning = '';
  let lastSelected = -1;
  let lastCounts = [];
  let lastVitalityTier = -1;
  let lastObjective = '';
  let lastClock = '';
  let lastWave = -1;
  let lastGrown = -1;
  let toastTimer = 0;
  let lastEdgeLoss = -1;

  // Lantern tier and exploration hook UI elements
  function renderLanternTier() {
    if (!lanternTierEl) return;
    lanternTierEl.textContent = 'LANTERN II - +25% LIGHT RADIUS';
    lanternTierEl.classList.add('active');
  }

  function renderExplorationChip() {
    if (!explorationChipEl) return;
    explorationChipEl.textContent = 'EMBER CACHE ON THE FAR ISLAND';
    explorationChipEl.classList.add('active');
  }

  // ============= GOAL CHECKLIST =============
  function renderGoalChecklist(plantedLumen, bridgeLength, farIslandReached, blocksSaved) {
    // Counters are capped at their goals so a long run never shows an impossible 19/5.
    const plantedShown = Math.min(5, Math.max(0, Math.round(plantedLumen || 0)));
    const bridgeShown = Math.min(20, Math.max(0, Math.round(bridgeLength || 0)));
    const reached = !!farIslandReached;

    // P2: updated checklist - Plant lumen, Islands linked, Blocks saved
    goalItem1.innerHTML = `
      <span>Plant lumen</span>
      <span class="progress">${plantedShown}/5</span>
      <span class="checkmark">✓</span>
    `;
    goalItem1.classList.toggle('done', plantedShown >= 5);

    const islandsShown = Math.min(3, Math.max(0, Math.round(farIslandReached ? 3 : bridgeShown / 7)));
    goalItem2.innerHTML = `
      <span>Islands linked</span>
      <span class="progress">${islandsShown}/3</span>
      <span class="checkmark">✓</span>
    `;
    goalItem2.classList.toggle('done', islandsShown >= 3);

    const savedShown = Math.max(0, Math.round(blocksSaved || 0));
    goalItem3.innerHTML = `
      <span>Blocks saved</span>
      <span class="progress">${savedShown}</span>
      <span class="checkmark">✓</span>
    `;
    goalItem3.classList.toggle('done', savedShown >= 20);
  }

  // ============= DARK STATUS PANEL =============
  function renderDarkStatus(state, countdown, edgeLoss) {
    if (!darkState) return;
    darkState.textContent = `THE DARK · ${state}`;
    // Update state class for color/animation
    darkStatusEl.classList.remove('warning', 'surging');
    if (state === 'HUNGRY') {
      darkStatusEl.classList.add('warning');
    } else if (state === 'SURGING') {
      darkStatusEl.classList.add('surging');
    }
    darkCountdown.textContent = `EATS 3 BLOCKS IN ${countdown}`;
    darkProgressValue.textContent = `${edgeLoss}%`;
  }

  // ============= EVENT CALLOUTS =============
  function addEventCallout(message, tone) {
    const el = document.createElement('div');
    el.className = `popup ${tone || 'lit'}`;
    el.textContent = message;
    el.style.setProperty('--x', `${Math.round((Math.random() - 0.5) * 90)}px`);
    el.style.setProperty('--y', `${Math.round((Math.random() - 0.5) * 30)}px`);
    popupsEl.append(el);
    if (document.body.classList.contains('shot-mode')) return;
    window.setTimeout(() => el.remove(), 2000);
  }

  // ============= SURGE TIMER =============
  function updateSurgeTimer(seconds) {
    const label = clock(seconds);
    surgeValue.textContent = label;
    surgeTimerEl.classList.toggle('low', seconds <= 10);
  }

  function buildHotbar(inventory, selected) {
    hotbarEl.textContent = '';
    slots = [];
    // Only render slots with items > 0 at start
    HOTBAR.forEach((id, index) => {
      const block = BLOCKS[id];
      const amount = inventory[id] || 0;
      if (amount === 0) return; // skip empty slots at start
      const slot = document.createElement('div');
      slot.className = 'slot';

      const key = document.createElement('span');
      key.className = 'slot-key';
      key.textContent = String(index + 1);

      const chip = document.createElement('span');
      chip.className = block.glow ? 'slot-chip glow' : 'slot-chip';
      chip.style.setProperty('--chip', swatch(block));

      const count = document.createElement('span');
      count.className = 'slot-count';
      count.textContent = String(amount);

      const name = document.createElement('span');
      name.className = 'slot-name';
      name.textContent = block.name;

      slot.append(key, chip, count, name);
      hotbarEl.append(slot);
      slots.push({ root: slot, count });
    });
    // Show all slots (including empty ones) after first inventory update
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
    // P5: combo meter - always visible near score
    const comboDisplay = `${comboMultiplier}x${comboMultiplier >= 3 ? '' : comboMultiplier}`;
    const comboFrac = `${Math.min(litStreak, 3)}/3`;
    comboMeter.textContent = `COMBO ${comboDisplay} ${comboFrac}`;
    comboMeter.classList.toggle('active', comboMultiplier > 1);
    comboValue.textContent = comboFrac;
    if (comboMultiplier >= 3) {
      comboMeter.classList.add('x3-marker');
    } else {
      comboMeter.classList.remove('x3-marker');
    }
    if (comboMultiplier > 1) {
      comboMeter.classList.remove('hidden');
    } else {
      comboMeter.classList.add('hidden');
    }
    if (data.planted !== lastPlanted) {
      plantedValue.textContent = String(data.planted);
      lastPlanted = data.planted;
    }
    if (data.lumen !== lastLumen) {
      // The hotbar carries the pouch count; nothing else needs it, but the diff keeps calls cheap.
      lastLumen = data.lumen;
    }

    const planted = Math.min(5, data.planted || 0);
    const objective = planted >= 5
      ? `GROW THE ISLAND — 5 LUMEN PLANTED`
      : `PLANT LUMEN TO GROW GROUND — ${planted}/5`;
    if (objective !== lastObjective) {
      objectiveText.textContent = objective;
      objectiveText.classList.toggle('done', planted >= 5);
      lastObjective = objective;
    }

    if (data.waveClock !== undefined) {
      const label = clock(data.waveClock);
      if (label !== lastClock) {
        waveClockEl.textContent = label;
        waveClockBox.classList.toggle('low', data.waveClock <= 10);
        lastClock = label;
      }
    }
    if (data.wave !== undefined && data.wave !== lastWave) {
      waveValue.textContent = String(data.wave);
      lastWave = data.wave;
    }

    const grown = data.grown || 0;
    if (grown !== lastGrown) {
      plantedNote.textContent = grown > 0
        ? `${grown} new soil grown`
        : 'each one grows new soil';
      lastGrown = grown;
    }

    const light = data.light || 0;
    if (light !== lastLight) {
      lightValue.textContent = `${light}/${MAX_LIGHT}`;
      lightFill.style.width = `${Math.max(2, (light / MAX_LIGHT) * 100)}%`;
      lightFill.classList.toggle('none', light === 0);
      lightHint.textContent = light >= 4
        ? 'the glow holds'
        : light > 0 ? 'the glow is thin here' : 'darkness — find lumen';
      vignette.classList.toggle('dark', light === 0);
      lastLight = light;
    }

    const vitality = Math.max(0, Math.min(1, data.vitality || 0));
    if (Math.abs(vitality - lastVitality) > 0.0004) {
      vitalityValue.textContent = `${(vitality * 100).toFixed(1)}%`;
      vitalityFill.style.width = `${Math.max(0, vitality * 100)}%`;
      const tier = vitality < 0.08 ? 2 : vitality < 0.2 ? 1 : 0;
      if (tier !== lastVitalityTier) {
        vitalityFill.classList.toggle('critical', tier === 2);
        vitalityFill.classList.toggle('low', tier === 1);
        vitalityNote.textContent = tier === 2
          ? 'almost nothing is still held in the light'
          : tier === 1
            ? 'the dark is outrunning the glow'
            : 'plant lumen to grow the lit world';
        lastVitalityTier = tier;
      }
      lastVitality = vitality;
    }

    const core = Math.max(0, Math.min(1, data.core === undefined ? 1 : data.core));
    if (Math.abs(core - lastCore) > 0.001) {
      coreValue.textContent = `${Math.round(core * 100)}%`;
      coreFill.style.width = `${Math.max(0, core * 100)}%`;
      coreFill.classList.toggle('low', core < 0.45);
      lastCore = core;
    }

    let message = '';
    if (data.far && core < 0.5) message = 'THE SHRINE IS CRUMBLING BEHIND YOU';
    else if (light === 0) message = 'YOU ARE IN THE DARK — PLANT A LUMEN';
    else if (vitality < 0.06) message = 'THE DARK IS EATING THE ISLAND';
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

    // Render goal checklist
    const plantedLumen = Math.min(5, data.planted || 0);
    const bridgeLength = data.bridgeLength || 0;
    const farIslandReached = data.farIslandReached || false;
    renderGoalChecklist(plantedLumen, bridgeLength, farIslandReached, data.blocksSaved || 0);

    // Render dark status panel
    const stateLabel = data.darkState || 'CREEPING';
    const countdown = data.countdown || '0:04';
    const edgeLoss = data.edgeLoss || 0;
    renderDarkStatus(stateLabel, countdown, edgeLoss);

    // Add event callouts if present
    if (data.eventCallouts) {
      data.eventCallouts.forEach(callout => {
        addEventCallout(callout.message, callout.tone);
      });
    }

    // Update surge timer
    const surgeSeconds = data.surgeSeconds || 42;
    updateSurgeTimer(surgeSeconds);
  }

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('show');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2200);
  }

  /** A floating score line. On a staged screenshot the element must stay put, so the timeout is
   * skipped while the page is in shot mode.
   */
  function popup(message, tone) {
    const el = document.createElement('div');
    el.className = `popup ${tone || 'lit'}`;
    el.textContent = message;
    el.style.setProperty('--x', `${Math.round((Math.random() - 0.5) * 130)}px`);
    el.style.setProperty('--y', `${Math.round((Math.random() - 0.5) * 56)}px`);
    popupsEl.append(el);
    if (document.body.classList.contains('shot-mode')) return;
    window.setTimeout(() => el.remove(), 1600);
  }

  function setSeed(seed) {
    seedValue.textContent = String(seed);
  }

  function setGameOverStats(data) {
    const seconds = Math.max(0, Math.floor(data.survived || 0));
    const minutes = Math.floor(seconds / 60);
    const living = data.living || 0;
    const planted = data.planted || 0;
    const grade = living >= 40 && planted >= 5 ? 'A' : living >= 20 && planted >= 3 ? 'B' : 'C';
    $('stat-living').textContent = living.toLocaleString('en-US');
    $('stat-planted').textContent = planted.toLocaleString('en-US');
    $('stat-time').textContent = `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
    $('gameover-grade').textContent = grade;
    // P3: update best run
    if (planted >= 5) {
      saveBestRun(living * 10 + planted, survived);
      $(`#title-best-score`).textContent = bestScore.toLocaleString('en-US');
      const bestMin = Math.floor(bestTime / 60);
      const bestSec = String(bestTime % 60).padStart(2, '0');
      $(`#title-best-time`).textContent = `${bestMin}:${bestSec}`;
    }
  }

  return {
    update,
    buildHotbar,
    toast,
    popup,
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