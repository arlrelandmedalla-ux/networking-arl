const assert = require('node:assert/strict');
const test = require('node:test');
const {
  isTransientRequestError,
  prioritizeRefreshRequests,
  parseConnectedRows,
  parseDhcpRows,
  validIpv4
} = require('../scripts/router-collector');

test('collector retries transient API failures but not configuration or authentication errors', () => {
  assert.equal(isTransientRequestError(new TypeError('fetch failed')), true);
  assert.equal(isTransientRequestError(Object.assign(new Error('Unavailable'), { status: 503 })), true);
  assert.equal(isTransientRequestError(Object.assign(new Error('Unauthorized'), { status: 401 })), false);
  assert.equal(isTransientRequestError(new TypeError('Invalid URL')), false);
});

test('collector prioritizes each newly requested router refresh once', () => {
  const routers = [
    { ipAddress: '192.168.2.1', refreshRequestId: null },
    { ipAddress: '192.168.3.1', refreshRequestId: 'refresh-2' }
  ];

  assert.deepEqual(
    prioritizeRefreshRequests(routers, new Map()).map((router) => router.ipAddress),
    ['192.168.3.1', '192.168.2.1']
  );
  assert.deepEqual(
    prioritizeRefreshRequests(routers, new Map([['192.168.3.1', 'refresh-2']])).map((router) => router.ipAddress),
    ['192.168.2.1', '192.168.3.1']
  );
});

test('collector joins live router devices to DHCP MACs without exposing raw MAC addresses', () => {
  const leases = parseDhcpRows([
    ['Host', 'MAC Address', 'IP Address', 'Effective Time'],
    ['RAI', '02-00-00-00-00-01', '192.168.2.102', '01:59:00'],
    ['Old phone', '02-00-00-00-00-02', '192.168.2.101', '01:10:00']
  ]);
  const devices = parseConnectedRows([
    ['Device', 'Rate', 'Upstream', 'Downstream'],
    ['RAI', '192.168.2.102', 'Wireless', '583 B/s']
  ], leases, 'a-secure-collector-secret-that-is-long-enough');

  assert.equal(devices.length, 1);
  assert.equal(devices[0].deviceName, 'RAI');
  assert.equal(devices[0].ipAddress, '192.168.2.102');
  assert.equal(devices[0].deviceSuffix, '0001');
  assert.match(devices[0].deviceId, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(devices).includes('020000000001'), false);
  assert.equal(JSON.stringify(devices).includes('02-00-00-00-00-01'), false);
});

test('collector ignores stale DHCP leases and invalid client addresses', () => {
  const leases = parseDhcpRows([
    ['RAI', '02-00-00-00-00-01', '192.168.2.102', '01:59:00'],
    ['invalid', '02-00-00-00-00-02', '192.168.2.999', '01:00:00']
  ]);
  const devices = parseConnectedRows([
    ['Old phone', '192.168.2.101', 'Wireless'],
    ['Invalid client', '192.168.2.999', 'Wireless']
  ], leases, 'a-secure-collector-secret-that-is-long-enough');

  assert.equal(devices.length, 0);
  assert.equal(validIpv4('192.168.2.102'), true);
  assert.equal(validIpv4('192.168.2.999'), false);
});
