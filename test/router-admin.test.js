const assert = require('node:assert/strict');
const test = require('node:test');
const { openRouterAdminWindow } = require('../public/router-admin');

test('opens a router admin page in a separate popup window', () => {
  const opened = {};
  const calls = [];
  const didOpen = openRouterAdminWindow('192.168.2.1', (...args) => {
    calls.push(args);
    return opened;
  });

  assert.equal(didOpen, true);
  assert.deepEqual(calls, [[
    'http://192.168.2.1/',
    '_blank',
    'popup,width=1280,height=850'
  ]]);
  assert.equal(opened.opener, null);
});

test('reports when the browser blocks a router popup', () => {
  assert.equal(openRouterAdminWindow('192.168.3.1', () => null), false);
});
