// Temporary: report HUD element rects and any pairwise overlaps at a given viewport.
import { spawn } from 'node:child_process';

const url = process.argv[2];
const width = Number(process.argv[3] || 1280);
const height = Number(process.argv[4] || 720);
const CH = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const port = 9700 + Math.floor(Math.random() * 200);

const chrome = spawn(CH, [
  '--headless', '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  `--window-size=${width},${height}`, `--remote-debugging-port=${port}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets = [];
for (let i = 0; i < 60; i += 1) {
  try {
    targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    if (targets.some((t) => t.type === 'page')) break;
  } catch {}
  await sleep(200);
}
const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const logs = [];
const send = (method, params = {}) => new Promise((res, rej) => {
  const mid = ++id;
  pending.set(mid, { res, rej });
  ws.send(JSON.stringify({ id: mid, method, params }));
});
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
    return;
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    logs.push(`EXCEPTION ${msg.params.exceptionDetails.text} ${msg.params.exceptionDetails.exception?.description || ''}`.slice(0, 400));
  }
};
await new Promise((r) => { ws.onopen = r; });
await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', { url });
await sleep(7000);

const probe = await send('Runtime.evaluate', {
  returnByValue: true,
  expression: `(() => {
    const sel = ['#goal-checklist', '#dark-status', '.vitality-panel', '.light-panel',
      '.score-card', '.planted-card', '.mission-bar', '.hud-top', '#surge-timer',
      '.hud-bottom', '.cover-banner', '#crosshair'];
    const out = [];
    for (const s of sel) {
      const el = document.querySelector(s);
      if (!el) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height) continue;
      out.push({ s, x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height),
        r: Math.round(b.right), b: Math.round(b.bottom),
        text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60) });
    }
    const overlaps = [];
    for (let i = 0; i < out.length; i += 1) {
      for (let j = i + 1; j < out.length; j += 1) {
        const a = out[i], c = out[j];
        const ox = Math.min(a.r, c.r) - Math.max(a.x, c.x);
        const oy = Math.min(a.b, c.b) - Math.max(a.y, c.y);
        if (ox > 0 && oy > 0) overlaps.push(a.s + ' x ' + c.s + ' (' + ox + 'x' + oy + ')');
      }
    }
    return { vw: innerWidth, vh: innerHeight, rects: out, overlaps,
      body: document.body.className, winText: (document.querySelector('#win-screen')?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 260),
      winHidden: document.querySelector('#win-screen')?.classList.contains('hidden') ?? null };
  })()`,
});

const v = probe.result.value;
console.log(`${url} @ ${v.vw}x${v.vh}  body=${v.body}`);
for (const r of v.rects) console.log(`  ${r.s.padEnd(18)} ${String(r.x).padStart(4)},${String(r.y).padStart(4)}  ${r.w}x${r.h}  "${r.text}"`);
console.log('OVERLAPS:', v.overlaps.length ? v.overlaps.join(' | ') : '(none)');
if (v.winText) console.log('WIN:', v.winHidden ? '(hidden)' : '', v.winText);
if (logs.length) console.log('LOGS:\n' + logs.join('\n'));
ws.close();
chrome.kill('SIGKILL');
process.exit(0);
