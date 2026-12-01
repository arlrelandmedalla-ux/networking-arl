const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const test = require('node:test');

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function stopServer(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

test('authenticated router snapshots update a visitor area without visitor heartbeats', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-area-collector-'));
  const databasePath = path.join(directory, 'tracker.db');
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const collectorSecret = 'collector-test-secret-that-is-at-least-thirty-two-bytes';
  let child;

  function startServer() {
    child = spawn(process.execPath, ['server.js'], {
      cwd: path.join(__dirname, '..'),
      stdio: 'ignore',
      env: {
        ...process.env,
        VERCEL: '',
        PORT: String(port),
        SQLITE_DATABASE_PATH: databasePath,
        ADMIN_EMAIL: 'admin@example.com',
        ADMIN_PASSWORD: 'test-password',
        SESSION_SECRET: 'test-session-secret-with-sufficient-length',
        ROUTER_COLLECTOR_SECRET: collectorSecret,
        NODE_ENV: 'test',
        TRUST_PROXY: ''
      }
    });
  }

  async function waitForServer() {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`Server exited with code ${child.exitCode}.`);
      try {
        await fetch(`${baseUrl}/api/admin/me`);
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    throw new Error('Server did not start in time.');
  }

  async function api(endpoint, options = {}) {
    const headers = {};
    if (options.body) headers['Content-Type'] = 'application/json';
    if (options.cookie) headers.Cookie = options.cookie;
    if (options.secret) headers.Authorization = `Bearer ${options.secret}`;
    const response = await fetch(`${baseUrl}${endpoint}`, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    const text = await response.text();
    return { response, data: text ? JSON.parse(text) : null };
  }

  t.after(async () => {
    await stopServer(child);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  startServer();
  await waitForServer();

  const unauthorized = await api('/api/collector/config');
  assert.equal(unauthorized.response.status, 401);
  const login = await api('/api/admin/login', {
    method: 'POST',
    body: { email: 'admin@example.com', password: 'test-password' }
  });
  const cookie = login.response.headers.getSetCookie().map((value) => value.split(';', 1)[0]).join('; ');
  assert.equal(login.response.status, 200);

  const router = await api('/api/admin/routers', {
    method: 'POST',
    cookie,
    body: { ipAddress: '192.168.2.1', areaName: 'Area 1' }
  });
  assert.equal(router.response.status, 201);

  const registration = await api('/api/register', {
    method: 'POST',
    body: { name: 'Tracked Visitor', email: 'visitor@example.com' }
  });
  const scan = await api('/api/admin/scan', {
    method: 'POST',
    cookie,
    body: { token: registration.data.token }
  });
  assert.equal(scan.data.action, 'time_in');
  const awaitingDeviceLink = await api('/api/admin/active-users', { cookie });
  assert.equal(awaitingDeviceLink.data[0].currentArea, 'Waiting for device link');
  assert.equal(awaitingDeviceLink.data[0].currentIp, null);

  const device = {
    deviceId: 'b'.repeat(64),
    deviceSuffix: '0002',
    deviceName: 'Test phone',
    ipAddress: '192.168.2.102',
    connectionType: 'Wireless'
  };
  const snapshot = await api('/api/collector/snapshot', {
    method: 'POST',
    secret: collectorSecret,
    body: { routerIp: '192.168.2.1', devices: [device] }
  });
  assert.equal(snapshot.response.status, 200);
  assert.equal(snapshot.data.areaName, 'Area 1');

  const binding = await api('/api/admin/device-bindings', {
    method: 'POST',
    cookie,
    body: { deviceId: device.deviceId, email: 'visitor@example.com' }
  });
  assert.equal(binding.response.status, 201);

  const heartbeat = await api('/api/visitor/heartbeat', {
    method: 'POST',
    body: { token: registration.data.token },
    ip: '203.0.113.8'
  });
  assert.equal(heartbeat.response.status, 200);
  const active = await api('/api/admin/active-users', { cookie });
  assert.equal(active.data[0].email, 'visitor@example.com');
  assert.equal(active.data[0].currentArea, 'Area 1');
  assert.equal(active.data[0].currentIp, '192.168.2.102');

  const devices = await api('/api/admin/collector/devices', { cookie });
  assert.equal(devices.data.enabled, true);
  assert.equal(devices.data.devices[0].deviceId, device.deviceId);
  assert.equal(devices.data.bindings[0].email, 'visitor@example.com');

  const invalidDevice = await api('/api/collector/snapshot', {
    method: 'POST',
    secret: collectorSecret,
    body: { routerIp: '192.168.2.1', devices: [{ ...device, deviceId: 'not-a-hash' }] }
  });
  assert.equal(invalidDevice.response.status, 400);
});
