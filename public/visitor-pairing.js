function getPairingAction(checks, pairedDeviceIds) {
  const link = checks.find((item) => item?.deviceDetected && item.deviceId);
  if (!link) return { type: 'waiting', link: null };
  if (pairedDeviceIds.has(link.deviceId)) return { type: 'paired', link };
  return { type: pairedDeviceIds.size ? 'auto-pair' : 'pair', link };
}

const visitorPairing = { getPairingAction };
if (typeof module !== 'undefined' && module.exports) module.exports = visitorPairing;
else window.VisitorPairing = visitorPairing;
