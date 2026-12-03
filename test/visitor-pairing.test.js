const assert = require('node:assert/strict');
const test = require('node:test');
const { getPairingAction } = require('../public/visitor-pairing');

test('asks for one initial pair when the first router detects the phone', () => {
  const link = { areaName: 'Area 1', deviceDetected: true, deviceId: 'a'.repeat(64) };
  assert.deepEqual(getPairingAction([link], new Set()), { type: 'pair', link });
});

test('automatically pairs a newly detected ID after an initial pair', () => {
  const oldDeviceId = 'a'.repeat(64);
  const newLink = { areaName: 'Area 2', deviceDetected: true, deviceId: 'b'.repeat(64) };
  const checks = [
    { areaName: 'Area 1', deviceDetected: false, deviceId: null },
    newLink
  ];
  assert.deepEqual(getPairingAction(checks, new Set([oldDeviceId])), {
    type: 'auto-pair',
    link: newLink
  });
});

test('prefers a newly detected router ID over an already paired router ID', () => {
  const pairedLink = { areaName: 'Area 1', deviceDetected: true, deviceId: 'a'.repeat(64) };
  const newLink = { areaName: 'Area 2', deviceDetected: true, deviceId: 'b'.repeat(64) };
  assert.deepEqual(getPairingAction([pairedLink, newLink], new Set([pairedLink.deviceId])), {
    type: 'auto-pair',
    link: newLink
  });
});

test('does not pair a device that is already linked', () => {
  const link = { areaName: 'Area 2', deviceDetected: true, deviceId: 'a'.repeat(64) };
  assert.deepEqual(getPairingAction([link], new Set([link.deviceId])), {
    type: 'paired',
    link
  });
});
