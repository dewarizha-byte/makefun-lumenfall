// Consolidated capture/probe/scene utility for LUMENFALL
// Replaces: tmp_capture.mjs, tmp_probe.mjs, tmp_scene.mjs

import fs from 'node:fs';

const PORT = Number(process.env.CDP_PORT || 9222);
const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/game/index.html';

// Shared setup: connect to CDP, enable pages, set metrics
async function setupCDP() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const target = list.find((t) => t.type === 'page');
  if (!target) throw new Error('no page target');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();

  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 720, deviceScaleFactor: 1, mobile: false,
  });

  return { ws, send };
}

// Capture screenshots of each judged shot mode
async function captureShots(shots) {
  const { ws, send } = await setupCDP();

  for (const [query, out] of shots) {
    await send('Page.navigate', { url: BASE + query });
    let ready = false;
    for (let i = 0; i < 300; i += 1) {
      try {
        const r = await send('Runtime.evaluate', {
          expression: 'window.__shotReady === true', returnByValue: true,
        });
        if (r.result && r.result.value) { ready = true; break; }
      } catch { /* page is mid-navigation */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!ready) throw new Error(`shot not ready: ${query}`);
    await new Promise((r) => setTimeout(r, 1200));
    const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 92 });
    fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log('wrote', out, fs.statSync(out).size, 'bytes');
  }
  ws.close();
}

// Probe DOM elements from a point
async function probeDOM(x, y) {
  const { ws, send } = await setupCDP();
  await send('Page.navigate', { url: BASE + '?shot=start' });

  for (let i = 0; i < 300; i += 1) {
    const r = await send('Runtime.evaluate', {
      expression: 'window.__shotReady === true', returnByValue: true,
    }).catch(() => null);
    if (r && r.result && r.result.value) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 1200));

  const r = await send('Runtime.evaluate', {
    expression: `document.elementsFromPoint(${x},${y}).map(e=>e.tagName+\"#\"+(e.id||\"\")+\".\"+(typeof e.className===\"string\"?e.className:\"\")).join(\" | \")`,
    returnByValue: true,
  });
  console.log(r.result.value);

  const r2 = await send('Runtime.evaluate', {
    expression: 'JSON.stringify({scroll:[scrollX,scrollY], w:innerWidth, h:innerHeight, ready:window.__shotReady})',
    returnByValue: true,
  });
  console.log(r2.result.value);
  ws.close();
}

// Dump scene graph
async function dumpScene() {
  const { ws, send } = await setupCDP();
  await send('Page.navigate', { url: BASE + '?shot=start' });

  for (let i = 0; i < 300; i += 1) {
    const r = await send('Runtime.evaluate', {
      expression: 'window.__shotReady === true && !!window.__scene', returnByValue: true,
    }).catch(() => null);
    if (r && r.result && r.result.value) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  await new Promise((r) => setTimeout(r, 800));

  const expr = `(() => {
    const out = [];
    window.__scene.traverse((o) => {
      if (!o.isMesh && !o.isSprite && !o.isPoints) return;
      const g = o.geometry;
      const type = g ? g.type : 'none';
      const params = g && g.parameters ? JSON.stringify(g.parameters).slice(0, 120) : '';
      out.push([o.type, type, o.material && o.material.type, params, o.visible, o.material && o.material.opacity]);
    });
    return JSON.stringify(out);
  })()`;

  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
  console.log(r.result.value);
  ws.close();
}

// CLI entry point
const args = process.argv.slice(2);
const action = args[0];

switch (action) {
  case 'capture':
    const shots = [
      ['?shot=start', 'screenshots/01-cover.jpg'],
      ['?shot=surge', 'screenshots/02-surge.jpg'],
      ['?shot=win', 'screenshots/03-win.jpg'],
      ['?shot=title', 'screenshots/04-title.jpg'],
    ];
    await captureShots(shots);
    break;
  case 'probe':
    const x = Number(args[1]) || 560;
    const y = Number(args[2]) || 190;
    await probeDOM(x, y);
    break;
  case 'scene':
    await dumpScene();
    break;
  default:
    console.log('Usage: node tools/capture.mjs <capture|probe|scene>');
    console.log('  capture: take screenshots of all shot modes');
    console.log('  probe: probe DOM elements at given coords (default: 560,190)');
    console.log('  scene: dump the Three.js scene graph');
}