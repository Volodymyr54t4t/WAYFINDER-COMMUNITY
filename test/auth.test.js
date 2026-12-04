const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');

const dbPath = require.resolve('../src/lib/db');
let inserted;
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    query: async (sql, params) => {
      inserted = { sql, params };
      return { rows: [{ id: '00000000-0000-4000-8000-000000000031', email: params[0], display_name: params[2], role: 'member' }] };
    }
  }
};
const router = require('../src/routes/auth');

function runRegister(body) {
  const route = router.stack.find(layer => layer.route?.path === '/register').route;
  const handlers = route.stack.map(layer => layer.handle);
  const req = Object.assign(Object.create(express.request), {
    app: { get: () => false }, method: 'POST', url: '/register', originalUrl: '/register',
    baseUrl: '/api/auth', params: {}, query: {}, headers: {}, body,
    session: {
      csrfToken: 'pre-auth-session-token', user: null,
      regenerate(callback) {
        this.regenerated = true;
        delete this.csrfToken;
        delete this.user;
        callback(null);
      }
    }
  });
  req.get = () => undefined;

  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, payload, session: req.session }); return this; }
    };
    const run = index => {
      if (index >= handlers.length) return;
      try {
        const result = handlers[index](req, res, error => error ? reject(error) : run(index + 1));
        if (result && typeof result.then === 'function') result.catch(reject);
      } catch (error) { reject(error); }
    };
    run(0);
  });
}

test('registration validates input, hashes the password, and rotates the session and CSRF token', async () => {
  const result = await runRegister({ email: 'PERSON@example.com', password: 'a-long-password-123', displayName: 'Test Member' });
  assert.equal(result.status, 201);
  assert.equal(result.session.regenerated, true);
  assert.equal(result.session.user.id, '00000000-0000-4000-8000-000000000031');
  assert.match(result.payload.csrfToken, /^[a-f0-9]{64}$/);
  assert.notEqual(result.payload.csrfToken, 'pre-auth-session-token');
  assert.equal(result.payload.user.password_hash, undefined);
  assert.equal(inserted.params[0], 'person@example.com');
  assert.equal(await bcrypt.compare('a-long-password-123', inserted.params[1]), true);
  assert.notEqual(inserted.params[1], 'a-long-password-123');
  assert.equal(crypto.timingSafeEqual(Buffer.from(result.payload.csrfToken), Buffer.from(result.session.csrfToken)), true);
});

test('registration rejects short passwords before writing user data', async () => {
  inserted = undefined;
  const result = await runRegister({ email: 'person@example.com', password: 'short', displayName: 'Test Member' });
  assert.equal(result.status, 400);
  assert.match(result.payload.error, /щонайменше 10/);
  assert.equal(inserted, undefined);
});

test.after(() => { delete require.cache[dbPath]; });
