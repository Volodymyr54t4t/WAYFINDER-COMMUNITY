const test = require('node:test');
const assert = require('node:assert/strict');

const dbPath = require.resolve('../src/lib/db');
let currentUser = { id: '00000000-0000-4000-8000-000000000041', email: 'member@example.com', display_name: 'Member', role: 'member' };
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: { query: async () => ({ rows: currentUser ? [currentUser] : [] }) }
};
const { requireModerator, requireAdmin } = require('../src/middleware/auth');

function invoke(middleware, roleInSession = 'member') {
  const req = { session: { user: { id: currentUser?.id || '00000000-0000-4000-8000-000000000041', role: roleInSession }, destroy(callback) { this.destroyed = true; callback(); } } };
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; }
  };
  return new Promise((resolve, reject) => {
    const finish = passed => resolve({ req, res, passed });
    try {
      middleware(req, res, error => error ? reject(error) : finish(true));
      queueMicrotask(() => queueMicrotask(() => finish(false)));
    } catch (error) { reject(error); }
  });
}

test('authorization refreshes the role from PostgreSQL before allowing privileged actions', async () => {
  currentUser = { id: '00000000-0000-4000-8000-000000000041', email: 'member@example.com', display_name: 'Member', role: 'member' };
  let result = await invoke(requireModerator, 'admin');
  assert.equal(result.res.statusCode, 403);
  assert.equal(result.req.session.user.role, 'member');
  result = await invoke(requireAdmin, 'admin');
  assert.equal(result.res.statusCode, 403);

  currentUser.role = 'moderator';
  result = await invoke(requireModerator, 'member');
  assert.equal(result.passed, true);
  assert.equal(result.req.session.user.role, 'moderator');
  result = await invoke(requireAdmin, 'admin');
  assert.equal(result.res.statusCode, 403);

  currentUser.role = 'admin';
  result = await invoke(requireAdmin, 'member');
  assert.equal(result.passed, true);
  assert.equal(result.req.session.user.role, 'admin');
});

test('deleted accounts lose privileged access and their sessions are destroyed', async () => {
  currentUser = null;
  const result = await invoke(requireAdmin);
  assert.equal(result.res.statusCode, 401);
  assert.equal(result.req.session.destroyed, true);
});

test.after(() => { delete require.cache[dbPath]; });
