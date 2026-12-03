function getPairingAction(checks, pairedDeviceIds) {
  const detectedLinks = checks.filter((item) => item?.deviceDetected && item.deviceId);
  const unpairedLink = detectedLinks.find((item) => !pairedDeviceIds.has(item.deviceId));
  if (unpairedLink) {
    return { type: pairedDeviceIds.size ? 'auto-pair' : 'pair', link: unpairedLink };
  }
  if (detectedLinks.length) return { type: 'paired', link: detectedLinks[0] };
  return { type: 'waiting', link: null };
}

const visitorPairing = { getPairingAction };
if (typeof module !== 'undefined' && module.exports) module.exports = visitorPairing;
else window.VisitorPairing = visitorPairing;
