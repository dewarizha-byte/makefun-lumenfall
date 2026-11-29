// Temporary: load a shot URL in headless Chromium via CDP, collect console errors, save a PNG.
import { writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const url = process.argv[2];
const out = process.argv[3];
const wait = Number(process.argv[4] || 9000);
const CH = process.env.HOME + '/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const port = 9300 + Math.floor(Math.random() * 400);

const chrome = spawn(CH, [
  '--headless', '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--window-size=1280,720', `--remote-debugging-port=${port}`, '--hide-scrollbars', 'about:blank',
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
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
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
    const d = msg.params.exceptionDetails;
    logs.push(`EXCEPTION ${d.text} ${d.exception?.description || ''}`.slice(0, 600));
  }
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
    logs.push(`console.${msg.params.type}: ` + msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ').slice(0, 400));
  }
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    logs.push(`log: ${msg.params.entry.text}`.slice(0, 400));
  }
};

await new Promise((r) => { ws.onopen = r; });
await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
await send('Page.navigate', { url });
await sleep(wait);

// Report what the HUD panels actually are in the live DOM.
const probe = await send('Runtime.evaluate', {
  returnByValue: true,
  expression: `(() => {
    const r = (sel) => { const el = document.querySelector(sel); if (!el) return null;
      const b = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return { text: el.textContent.replace(/\\s+/g, ' ').trim().slice(0, 120),
        x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height),
        display: cs.display, visibility: cs.visibility, opacity: cs.opacity }; };
    return { goal: r('#goal-checklist'), dark: r('#dark-status'), win: r('#win-screen'),
      ready: window.__shotReady, body: document.body.className };
  })()`,
});

const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(out, Buffer.from(shot.data, 'base64'));

console.log('URL', url);
console.log('PROBE', JSON.stringify(probe.result.value, null, 1));
console.log('LOGS', logs.length ? logs.join('\n') : '(none)');
ws.close();
chrome.kill('SIGKILL');
process.exit(0);
