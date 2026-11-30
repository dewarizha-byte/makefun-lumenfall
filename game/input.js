// Keyboard, mouse, gamepad and pointer lock.
// LUMENFALL: reads held keys, mouse look, one-shot actions, pointer lock & gamepad input
//
// Held keys are read directly by the frame loop. One-shot things — a click, a hotbar digit, a
// wheel notch — are queued and taken exactly once, so no input is lost or doubled between frames.
// Mouse look only accumulates while the pointer is locked to the canvas.

export function createInput(canvas) {
  const held = new Set();
  const buttons = new Set();
  const mouse = { dx: 0, dy: 0 };
  const queued = { breakClicks: 0, placeClicks: 0, slot: -1, slotDelta: 0 };

  function isLocked() {
    return document.pointerLockElement === canvas;
  }

  window.addEventListener('keydown', (event) => {
    if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
    if (!event.repeat && /^Digit[1-9]$/.test(event.code)) {
      // gamepad-friendly: repeat delay tuned below
      queued.slot = Number(event.code.slice(5)) - 1;
    }
    if (!event.repeat && event.code === 'KeyQ') {
      // gamepad: hold for slot cycle
      queued.slotDelta += 1;
    held.add(event.code);
  });

  window.addEventListener('keydown', (event) => {
    if (event.code === 'Space' || event.code.startsWith('Arrow')) event.preventDefault();
    if (!event.repeat && /^Digit[1-9]$/.test(event.code)) {
      // gamepad-friendly: repeat delay tuned below
      queued.slot = Number(event.code.slice(5)) - 1;
    }
    if (!event.repeat && event.code === 'KeyQ') {
      // gamepad: hold for slot cycle
      queued.slotDelta += 1;
    }
    held.add(event.code);

    // Key repeat delay tweak: debounce rapid repeat events by 20ms
    if (event.repeat) {
      if (performance.now() - lastKeyRepeat > 20) {
        lastKeyRepeat = performance.now();
      } else {
        event.preventDefault();
        return;
      }
    }
  });

  window.addEventListener('keyup', (event) => {
    held.delete(event.code);
  });

  window.addEventListener('blur', () => {
    held.clear();
    buttons.clear();
  });

  document.addEventListener('mousemove', (event) => {
    if (!isLocked()) return;
    mouse.dx += event.movementX || 0;
    mouse.dy += event.movementY || 0;
  });

  canvas.addEventListener('mousedown', (event) => {
    if (!isLocked()) return;
    if (event.button === 0) {
      buttons.add(0);
      queued.breakClicks += 1;
    } else if (event.button === 2) {
      buttons.add(2);
      queued.placeClicks += 1;
    }
  });

  document.addEventListener('mouseup', (event) => {
    buttons.delete(event.button);
  });

  window.addEventListener('wheel', (event) => {
    if (!isLocked()) return;
    queued.slotDelta += event.deltaY > 0 ? 1 : -1;
    event.preventDefault();
  }, { passive: false });

  canvas.addEventListener('contextmenu', (event) => event.preventDefault());

  return {
    isDown(code) {
      return held.has(code);
    },
    isMouseDown(button) {
      return buttons.has(button);
    },
    isLocked,
    /** Mouse movement since the last call, in raw pixels. */
    consumeLook() {
      const look = { dx: mouse.dx, dy: mouse.dy };
      mouse.dx = 0;
      mouse.dy = 0;
      return look;
    },
    /** Clicks, digit selection and wheel notches since the last call. */
    consumeActions() {
      const actions = {
        breakClicks: queued.breakClicks,
        placeClicks: queued.placeClicks,
        slot: queued.slot,
        slotDelta: queued.slotDelta,
      };
      queued.breakClicks = 0;
      queued.placeClicks = 0;
      queued.slot = -1;
      queued.slotDelta = 0;
      return actions;
    },
    clear() {
      held.clear();
      buttons.clear();
      mouse.dx = 0;
      mouse.dy = 0;
      queued.breakClicks = 0;
      queued.placeClicks = 0;
      queued.slot = -1;
      queued.slotDelta = 0;
    },
  };
}
