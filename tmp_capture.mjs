// One-off staging capture: drive the cached headless Chromium over CDP, wait for __shotReady,
// and write a JPEG for each judged shot. Not part of the game.
import fs from 'node:fs';

const PORT = Number(process.env.CDP_PORT || 9222);
const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173/game/index.html';
const shots = [
  ['?shot=start', 'screenshots/01-cover.jpg'],
  ['?shot=surge', 'screenshots/02-surge.jpg'],
  ['?shot=win', 'screenshots/03-win.jpg'],
  ['?shot=title', 'screenshots/04-title.jpg'],
];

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
