const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('physical device and demo capabilities are absent', () => {
  for (const file of ['public/js/demo.js','src/lib/demo-access.js']) assert.equal(fs.existsSync(path.join(root,file)), false);
  const html=read('public/index.html'),app=read('public/js/app.js'),server=read('src/server.js');
  assert.doesNotMatch(html,/href=["']\/device|data-route=["']\/device|demo/i);
  assert.doesNotMatch(app,/demoPage|DemoEngine|demo-access|\/device|телеметрія пристрою/i);
  assert.doesNotMatch(server,/\/api\/demo|\/api\/devices|\/device/);
  for(const f of fs.readdirSync(path.join(root,'migrations')).filter(n=>n.endsWith('.sql'))){const sql=read('migrations/'+f);assert.doesNotMatch(sql,/CREATE\s+TABLE[^;]*(device|telemetry|sensor|pairing)/i)}
});

test('PWA avoids caching API, uploads and third-party map tiles', () => {
  const sw=read('public/sw.js');
  assert.match(sw,/pathname\.startsWith\('\/api\/'\)/);
  assert.match(sw,/pathname\.startsWith\('\/uploads\/'\)/);
  assert.match(sw,/u\.origin!==location\.origin/);
  assert.match(read('public/manifest.webmanifest'),/"display":"standalone"/);
  assert.match(read('public/js/pwa.js'),/indexedDB\.open/);
});
