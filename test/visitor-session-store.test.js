const assert = require('node:assert/strict');
const test = require('node:test');
const { createVisitorSessionStore } = require('../public/visitor-session-store');

function createMemoryStorage() {
  const values = new Map();
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
    removeItem(key) {
      values.delete(key);
    }
  };
}

test('visitor session survives a page reload and is cleared by Done', () => {
  const storage = createMemoryStorage();
  const session = {
    email: 'visitor@example.com',
    name: 'Visitor',
    pairedDeviceIds: ['b'.repeat(64)],
    registration: {
      id: 12,
      token: 'a'.repeat(32),
      expiresAt: '2026-12-03T00:00:00+08:00'
    }
  };

  createVisitorSessionStore(() => storage).write(session);
  const restoredSession = createVisitorSessionStore(() => storage);
  assert.deepEqual(restoredSession.read(), session);

  restoredSession.clear();
  assert.equal(createVisitorSessionStore(() => storage).read(), null);
});
