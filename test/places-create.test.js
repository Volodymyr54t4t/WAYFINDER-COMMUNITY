const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const crypto = require('node:crypto');

const dbPath = require.resolve('../src/lib/db');
let storedPlace;
require.cache[dbPath] = {
  id: dbPath, filename: dbPath, loaded: true,
  exports: {
    query: async (sql, params = []) => {
      if (sql.includes('FROM places p') && sql.includes('WHERE p.id=$1')) {
        return { rows: storedPlace?.id === params[0] ? [{ ...storedPlace, photos: [] }] : [] };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    pool: {
      connect: async () => ({
        query: async (sql, params = []) => {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [] };
          if (sql.includes('INSERT INTO places(')) {
            const id = crypto.randomUUID();
            storedPlace = {
              id, created_by: params[0], name: params[1], category: params[2],
              description: params[3], address: params[4], latitude: Number(params[5]),
              longitude: Number(params[6]), accessibility: params[7],
              verification_status: 'new', last_verified_at: null,
              accessibility_features: JSON.parse(params[8]), created_at: new Date().toISOString(),
              author: 'Тестовий учасник'
            };
            return { rows: [{ id }] };
          }
          throw new Error(`Unexpected transaction query: ${sql}`);
        },
        release() {}
      })
    }
  }
};

const placesRouter = require('../src/routes/content');
test.after(() => { delete require.cache[dbPath]; });

function createPlace(body, headers = {}) {
  return new Promise(resolve => {
    const requestHeaders = { host: 'localhost', 'content-type': 'application/json', ...Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])) };
    const req = Object.assign(Object.create(express.request), {
      app: { get: () => false }, method: 'POST', url: '/places', originalUrl: '/api/places', baseUrl: '/api',
      params: {}, query: {}, body, headers: requestHeaders,
      session: requestHeaders['x-test-user'] ? { user: { id: '00000000-0000-4000-8000-000000000001', role: 'member' } } : {}
    });
    Object.defineProperty(req, 'ip', { value: '127.0.0.1', configurable: true });
    req.get = name => req.headers[name.toLowerCase()];
    const res = { app: req.app, req, locals: {}, statusCode: 200, headersSent: false, headers: {} };
    res.setHeader = (name, value) => { res.headers[name.toLowerCase()] = value; };
    res.getHeader = name => res.headers[name.toLowerCase()];
    res.set = () => res;
    res.status = code => { res.statusCode = code; return res; };
    res.json = payload => { res.headersSent = true; resolve({ status: res.statusCode, body: payload }); };
    if (requestHeaders['x-csrf-token'] !== 'test-csrf') { res.status(403).json({ error: 'csrf' }); return; }
    placesRouter.handle(req, res, error => {
      if (error) { res.status(500).json({ error: error.message }); return; }
      if (!res.headersSent) res.status(404).json({ error: 'not found' });
    });
  });
}

const validPlace = {
  name: 'Бібліотека громади', category: 'accessible_entry', description: 'Вхід без сходинок.',
  address: 'Житомир', latitude: '50.2547', longitude: '28.6587',
  accessibility: 'unknown', accessibility_features: '[]'
};

test('place creation requires login and a CSRF token', async () => {
  assert.equal((await createPlace(validPlace, { 'x-csrf-token': 'test-csrf' })).status, 401);
  assert.equal((await createPlace(validPlace, { 'x-test-user': '1' })).status, 403);
});

test('valid place request writes through the route and returns a new, unverified item', async () => {
  const result = await createPlace(validPlace, { 'x-test-user': '1', 'x-csrf-token': 'test-csrf' });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.equal(result.body.item.name, validPlace.name);
  assert.equal(result.body.item.category, validPlace.category);
  assert.equal(result.body.item.verification_status, 'new');
  assert.deepEqual(result.body.item.accessibility_features, []);
});

test('invalid categories and coordinates are rejected before insertion', async () => {
  const invalidCategory = await createPlace({ ...validPlace, category: 'made-up' }, { 'x-test-user': '1', 'x-csrf-token': 'test-csrf' });
  assert.equal(invalidCategory.status, 400);
  const invalidCoordinates = await createPlace({ ...validPlace, latitude: '95' }, { 'x-test-user': '1', 'x-csrf-token': 'test-csrf' });
  assert.equal(invalidCoordinates.status, 400);
});
