const http = require('node:http');
const os = require('node:os');

const ipv4Pattern = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function ipv4Number(address) {
  if (!ipv4Pattern.test(address)) return null;
  const octets = address.split('.').map(Number);
  if (octets.some((octet) => octet > 255)) return null;
  return (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
}

function findInterfaceForRouter(routerIp, interfaces = os.networkInterfaces()) {
  const routerAddress = ipv4Number(routerIp);
  if (routerAddress === null) return null;

  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses || []) {
      if (address.internal || (address.family !== 'IPv4' && address.family !== 4)) continue;
      const localAddress = ipv4Number(address.address);
      const mask = ipv4Number(address.netmask);
      if (localAddress === null || mask === null) continue;
      if ((localAddress & mask) >>> 0 === (routerAddress & mask) >>> 0) {
        return { name, address: address.address };
      }
    }
  }
  return null;
}

function normalizeRemoteIpv4(address) {
  const normalized = String(address || '').replace(/^::ffff:/i, '');
  return ipv4Number(normalized) === null ? null : normalized;
}

function htmlEscape(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

function sendPage(response, status, title, message) {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'text/html; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${htmlEscape(title)}</title><body><main><h1>${htmlEscape(title)}</h1><p>${htmlEscape(message)}</p></main></body></html>`);
}

function createPairingServer({ routerIp, areaName, getSnapshot, pairDevice, allowedOrigin }) {
  const allowedOrigins = new Set(Array.isArray(allowedOrigin) ? allowedOrigin : [allowedOrigin]);
  return http.createServer(async (request, response) => {
    const requestUrl = new URL(request.url || '/', 'http://localhost');
    if (requestUrl.pathname === '/status') {
      const origin = request.headers.origin;
      if (!origin || !allowedOrigins.has(origin)) {
        return sendPage(response, 403, 'Not allowed', 'This endpoint only accepts checks from the configured visitor site.');
      }

      const corsHeaders = {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Private-Network': 'true',
        'Cache-Control': 'no-store',
        Vary: 'Origin'
      };
      if (request.method === 'OPTIONS') {
        response.writeHead(204, corsHeaders);
        return response.end();
      }
      if (request.method !== 'GET') {
        response.writeHead(405, { ...corsHeaders, Allow: 'GET, OPTIONS' });
        return response.end();
      }

      const snapshot = getSnapshot();
      const snapshotFresh = Boolean(snapshot
        && Number.isFinite(snapshot.observedAt)
        && Date.now() - snapshot.observedAt <= 60000);
      const clientIp = normalizeRemoteIpv4(request.socket.remoteAddress);
      const matchingDevices = snapshotFresh && clientIp && Array.isArray(snapshot.devices)
        ? snapshot.devices.filter((device) => device.ipAddress === clientIp)
        : [];
      const deviceDetected = matchingDevices.length === 1;
      response.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
      return response.end(JSON.stringify({ areaName, snapshotFresh, deviceDetected }));
    }

    if (request.method !== 'GET' || requestUrl.pathname !== '/pair') {
      return sendPage(response, 404, 'Not found', 'This local endpoint is only for pairing a visitor device.');
    }

    const token = requestUrl.searchParams.get('token') || '';
    if (!/^[A-Za-z0-9_-]{32}$/.test(token)) {
      return sendPage(response, 400, 'Invalid QR code', 'Return to the visitor page and try pairing again.');
    }

    const snapshot = getSnapshot();
    if (!snapshot || Date.now() - snapshot.observedAt > 60000) {
      return sendPage(response, 503, 'Router data is not fresh', 'Keep the local collector running and try again in a few seconds.');
    }

    const clientIp = normalizeRemoteIpv4(request.socket.remoteAddress);
    const devices = clientIp
      ? snapshot.devices.filter((device) => device.ipAddress === clientIp)
      : [];
    if (devices.length !== 1) {
      return sendPage(response, 409, 'Phone not detected', 'The router has not reported this phone yet. Return to the visitor QR page and keep it open; the Pair button will appear automatically after a fresh scan detects it.');
    }

    try {
      await pairDevice({ token, routerIp, deviceId: devices[0].deviceId });
      return sendPage(response, 200, 'Phone paired', `This phone is now linked to ${areaName}. Return to the visitor QR page; tracking will continue while the collector is running.`);
    } catch (error) {
      const status = error.status === 404 || error.status === 410 ? 400 : 502;
      return sendPage(response, status, 'Could not pair this phone', error.message || 'Return to the visitor QR page and try again.');
    }
  });
}

module.exports = {
  createPairingServer,
  findInterfaceForRouter,
  normalizeRemoteIpv4
};
