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

test('official brand assets are wired into the shell and PWA manifest',()=>{
  const html=read('public/index.html'),manifest=JSON.parse(read('public/manifest.webmanifest')),sw=read('public/sw.js');
  assert.match(html,/wayfinder-community-white\.png/);assert.match(html,/wayfinder-community-navy\.png/);assert.match(html,/favicon\/favicon\.ico/);assert.match(html,/apple-touch-icon\.png/);
  for(const size of [192,256,384,512])assert.ok(manifest.icons.some(i=>i.sizes===`${size}x${size}`&&i.purpose==='any'));
  for(const size of [192,512])assert.ok(manifest.icons.some(i=>i.sizes===`${size}x${size}`&&i.purpose==='maskable'));
  for(const item of [...manifest.icons.map(i=>i.src),'/icons/apple-touch-icon.png','/favicon/favicon.ico','/assets/branding/wayfinder-community-white.png','/assets/branding/wayfinder-community-navy.png','/assets/branding/wayfinder-mark-white.png','/assets/branding/wayfinder-mark-navy.png'])assert.ok(fs.existsSync(path.join(root,'public',item.replace(/^\//,'')),`${item} must exist`));
  assert.match(sw,/wayfinder-community-white\.png/);
});

test('information pages use shared routes, footer navigation and source references',()=>{
  const html=read('public/index.html'),app=read('public/js/app.js'),server=read('src/server.js'),info=read('public/js/info-pages.js');
  for(const route of ['/about','/privacy','/accessibility','/guidelines']){assert.match(html,new RegExp(`href="\\${route}"`));assert.ok(app.includes(`'${route}'`));assert.ok(server.includes(`'${route}'`));}
  assert.match(info,/2297-17/);assert.match(info,/W3C WCAG 2.2/);assert.match(info,/ODbL/);
});
