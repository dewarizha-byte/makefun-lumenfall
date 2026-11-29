// The dark itself, breathing.
// LUMENFALL: title/end screen teal motes and soft orbs, decorative fog
//
// A transparent canvas of slow teal motes and a few large soft orbs, drawn only while its screen
// is visible. It is decoration, but it keeps the title and ending from feeling like static pages.

const MOTE_COUNT = 70;

function mulberry32(seed) {
  let a = seed | 0;
  return function random() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createFog() {
  const canvases = Array.from(document.querySelectorAll('canvas.fog-canvas'));
  if (canvases.length === 0) return;

  const random = mulberry32(0x1f0c0de);

  const layers = canvases.map((canvas) => {
    const ctx = canvas.getContext('2d');
    const motes = [];
    for (let i = 0; i < MOTE_COUNT; i += 1) {
      motes.push({
        x: random(),
        y: random(),
        radius: 0.6 + random() * 2.2,
        speed: 0.003 + random() * 0.011,
        drift: random() * Math.PI * 2,
        driftSpeed: 0.2 + random() * 0.5,
        alpha: 0.12 + random() * 0.36,
        big: random() < 0.14,
      });
    }
    return { canvas, ctx, motes, width: 0, height: 0 };
  });

  function resize(layer) {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = layer.canvas.clientWidth || window.innerWidth;
    const height = layer.canvas.clientHeight || window.innerHeight;
    if (width === layer.width && height === layer.height) return;
    layer.width = width;
    layer.height = height;
    layer.canvas.width = Math.max(1, Math.floor(width * ratio));
    layer.canvas.height = Math.max(1, Math.floor(height * ratio));
    layer.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  let last = performance.now();

  function draw(layer, dt) {
    resize(layer);
    const { ctx, width, height } = layer;
    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'lighter';

    for (const mote of layer.motes) {
      mote.y -= mote.speed * dt;
      if (mote.y < -0.05) {
        mote.y = 1.05;
        mote.x = random();
      }
      mote.drift += mote.driftSpeed * dt;
      const x = (mote.x + Math.sin(mote.drift) * 0.014) * width;
      const y = mote.y * height;
      const radius = mote.radius * (mote.big ? 7 : 1) * (width / 1280 + 0.55);
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, radius));
      if (mote.big) {
        gradient.addColorStop(0, `rgba(40, 150, 132, ${mote.alpha * 0.2})`);
        gradient.addColorStop(0.55, `rgba(24, 92, 86, ${mote.alpha * 0.09})`);
        gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
      } else {
        gradient.addColorStop(0, `rgba(150, 255, 226, ${mote.alpha})`);
        gradient.addColorStop(0.4, `rgba(88, 214, 190, ${mote.alpha * 0.4})`);
        gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
      }
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1, radius), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    for (const layer of layers) {
      const parent = layer.canvas.parentElement;
      if (!parent || parent.classList.contains('hidden')) continue;
      draw(layer, dt);
    }
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
