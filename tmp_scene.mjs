const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
let seq = 0; const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
});
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'http://127.0.0.1:4173/game/index.html?shot=start' });
for (let i = 0; i < 300; i += 1) {
  const r = await send('Runtime.evaluate', { expression: 'window.__shotReady === true && !!window.__scene', returnByValue: true }).catch(() => null);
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
