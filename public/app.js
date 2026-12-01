const $ = (selector) => document.querySelector(selector);
let visitorEmail = '';
let visitorToken = '';
let dailyExpiryTimer;
let visitorHeartbeatTimer;
let visitorHeartbeatInFlight = false;
let emailCheckInProgress = false;
let qrScanner;
let scannerStarted = false;
let scannerStarting = false;
let scanInProgress = false;

async function api(url, options = {}) {
  const response = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    const error = new Error(data?.error || 'Request failed.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function stopVisitorHeartbeat() {
  clearInterval(visitorHeartbeatTimer);
  visitorHeartbeatTimer = undefined;
}

async function sendVisitorHeartbeat() {
  const token = visitorToken;
  if (!token || visitorHeartbeatInFlight) return;
  visitorHeartbeatInFlight = true;
  try {
    await api('/api/visitor/heartbeat', { method: 'POST', body: JSON.stringify({ token }) });
    if (visitorToken === token && $('#user-message').textContent === 'Could not update your network location. Check your connection.') {
      $('#user-message').textContent = '';
    }
  } catch (error) {
    if (error.status === 404 || error.status === 410) {
      stopVisitorHeartbeat();
      visitorToken = '';
      $('#user-message').textContent = error.message;
    } else {
      $('#user-message').textContent = 'Could not update your network location. Check your connection.';
    }
  } finally {
    visitorHeartbeatInFlight = false;
  }
}

function startVisitorHeartbeat(token) {
  stopVisitorHeartbeat();
  visitorToken = token;
  sendVisitorHeartbeat();
  visitorHeartbeatTimer = setInterval(sendVisitorHeartbeat, 20000);
}

$('#email-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (emailCheckInProgress) return;

  emailCheckInProgress = true;
  const form = event.currentTarget;
  const continueButton = form.querySelector('button[type="submit"]');
  const continueLabel = continueButton.textContent;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  const loadingMessageTimer = setTimeout(() => {
    $('#email-message').textContent = 'Still checking your email. Please keep this page open.';
  }, 4000);
  continueButton.disabled = true;
  continueButton.textContent = 'Checking...';
  form.setAttribute('aria-busy', 'true');
  $('#email-message').textContent = 'Checking your email...';

  clearTimeout(dailyExpiryTimer);
  stopVisitorHeartbeat();
  visitorToken = '';
  const email = $('#email').value.trim().toLowerCase();
  try {
    const result = await api('/api/access', {
      method: 'POST',
      body: JSON.stringify({ email }),
      signal: controller.signal
    });
    visitorEmail = email;
    $('#email-message').textContent = '';
    if (result.requiresPassword) {
      $('#user-view').classList.add('hidden');
      $('#admin-view').classList.remove('hidden');
      $('#admin-email').value = email;
      $('#password').focus();
    } else {
      $('#welcome-card').classList.add('hidden');
      $('#registration-card').classList.remove('hidden');
      $('#user-message').textContent = '';
      $('#register-form').classList.remove('hidden');
      $('#qr-result').classList.add('hidden');
      if (result.registration) {
        showQrResult(result.registration);
      } else {
        $('#name').focus();
      }
    }
  } catch (error) {
    if (error.name === 'AbortError') {
      $('#email-message').textContent = 'This is taking too long. Check your connection and tap Continue to try again.';
    } else if (error instanceof TypeError) {
      $('#email-message').textContent = 'Could not connect to the server. Check your connection and tap Continue to try again.';
    } else {
      $('#email-message').textContent = error.message;
    }
  } finally {
    clearTimeout(timeout);
    clearTimeout(loadingMessageTimer);
    emailCheckInProgress = false;
    continueButton.disabled = false;
    continueButton.textContent = continueLabel;
    form.removeAttribute('aria-busy');
  }
});

$('#toggle-password').addEventListener('click', () => {
  const password = $('#password');
  const visible = password.type === 'password';
  password.type = visible ? 'text' : 'password';
  $('#toggle-password').setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
  $('#toggle-password').setAttribute('aria-pressed', String(visible));
  $('.eye-slash').classList.toggle('hidden', !visible);
});

$('#register-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const result = await api('/api/register', { method: 'POST', body: JSON.stringify({ name: $('#name').value, email: visitorEmail }) });
    showQrResult(result);
  } catch (error) { $('#user-message').textContent = error.message; }
});

function showQrResult(registration) {
  $('#name').value = registration.name;
  const qrUrl = `/api/qr/${encodeURIComponent(registration.token)}.png`;
  const qrImage = registration.qrImageData || qrUrl;
  $('#qr-image').src = qrImage;
  const safeName = registration.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'visitor';
  $('#download-qr').href = registration.qrImageData ? qrImage : `${qrUrl}?download=1`;
  $('#download-qr').download = `area-qr-${safeName}.png`;
  $('#qr-caption').textContent = `${registration.name} · ID ${registration.id} · Valid until midnight`;
  $('#register-form').classList.add('hidden');
  $('#qr-result').classList.remove('hidden');
  $('#user-message').textContent = '';
  loadPairingLinks(registration.token);
  startDailyExpiry(registration.expiresAt);
  startVisitorHeartbeat(registration.token);
}

async function loadPairingLinks(token) {
  const section = $('#pairing-section');
  const linksContainer = $('#pairing-links');
  const message = $('#pairing-message');
  section.classList.add('hidden');
  linksContainer.replaceChildren();
  message.textContent = '';
  try {
    const result = await api('/api/visitor/pairing-links', {
      method: 'POST',
      body: JSON.stringify({ token })
    });
    if (!result.enabled) return;
    section.classList.remove('hidden');
    if (!result.links.length) {
      message.textContent = 'Phone pairing is not ready yet. Start the local router collector, then refresh this QR page.';
      return;
    }
    result.links.forEach((item) => {
      const link = document.createElement('a');
      link.className = 'secondary pairing-link';
      link.href = `${item.pairingUrl}/pair?token=${encodeURIComponent(token)}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = `Pair on ${item.areaName}`;
      linksContainer.append(link);
    });
  } catch (error) {
    section.classList.remove('hidden');
    message.textContent = `Could not load phone-pairing options: ${error.message}`;
  }
}

function clearQrDisplay() {
  $('#qr-image').removeAttribute('src');
  $('#download-qr').href = '#';
  $('#download-qr').removeAttribute('download');
  $('#qr-caption').textContent = '';
}

function expireDailyQr() {
  clearTimeout(dailyExpiryTimer);
  stopVisitorHeartbeat();
  visitorToken = '';
  clearQrDisplay();
  $('#registration-card').classList.add('hidden');
  $('#welcome-card').classList.remove('hidden');
  $('#email').value = visitorEmail;
  $('#name').value = '';
  $('#email-message').textContent = 'Your QR code expired at midnight. Re-enter your email to generate today’s QR code.';
}

function startDailyExpiry(expiresAt) {
  clearTimeout(dailyExpiryTimer);
  const expiryTime = Date.parse(expiresAt);
  if (Number.isFinite(expiryTime)) {
    dailyExpiryTimer = setTimeout(expireDailyQr, Math.max(0, expiryTime - Date.now()));
  }
}

$('#done-button').addEventListener('click', () => {
  clearTimeout(dailyExpiryTimer);
  visitorEmail = '';
  clearQrDisplay();
  $('#registration-card').classList.add('hidden');
  $('#welcome-card').classList.remove('hidden');
  $('#email').value = '';
  $('#name').value = '';
  $('#email-message').textContent = '';
});

const routerDraftKey = 'qr-area-tracker.router-draft';
function saveRouterDraft() {
  const drafts = [...document.querySelectorAll('.router-row')].map((row) => ({
    ipAddress: row.querySelector('.router-ip').value,
    areaName: row.querySelector('.area-name').value
  }));
  try {
    localStorage.setItem(routerDraftKey, JSON.stringify(drafts));
  } catch (error) {
    $('#router-message').textContent = `Could not save this unfinished mapping in this browser: ${error.message}`;
  }
}
function addRouterRow(draft = {}) {
  const row = document.createElement('div'); row.className = 'router-row';
  row.innerHTML = '<input class="router-ip" placeholder="192.168.2.1" aria-label="Router LAN IP address" required><input class="area-name" placeholder="Area name" aria-label="Area name" required><button class="remove-row" type="button" aria-label="Remove row">×</button>';
  row.querySelector('.router-ip').value = draft.ipAddress || '';
  row.querySelector('.area-name').value = draft.areaName || '';
  $('#router-inputs').append(row);
}
try {
  const savedRouterDraft = localStorage.getItem(routerDraftKey);
  if (savedRouterDraft) {
    const drafts = JSON.parse(savedRouterDraft);
    if (!Array.isArray(drafts) || drafts.some((draft) => !draft || typeof draft.ipAddress !== 'string' || typeof draft.areaName !== 'string')) {
      throw new Error('Saved router mapping draft has an invalid format.');
    }
    $('#router-inputs').innerHTML = '';
    if (drafts.length) drafts.forEach(addRouterRow);
    else addRouterRow();
  }
} catch (error) {
  $('#router-message').textContent = `Could not restore the unfinished mapping from this browser: ${error.message}`;
}
$('#add-router-row').addEventListener('click', addRouterRow);
$('#router-inputs').addEventListener('input', saveRouterDraft);
$('#router-inputs').addEventListener('click', (event) => {
  if (event.target.classList.contains('remove-row')) {
    event.target.closest('.router-row').remove();
    saveRouterDraft();
  }
});

async function loadRouters() {
  const routers = await api('/api/admin/routers'); $('#router-list').innerHTML = '';
  routers.forEach((router) => {
    const item = document.createElement('li'); item.innerHTML = `<span><strong>${router.ipAddress}</strong> = ${router.areaName}</span><button data-id="${router.id}">Remove</button>`;
    item.querySelector('button').addEventListener('click', async () => { await api(`/api/admin/routers/${router.id}`, { method: 'DELETE' }); loadRouters(); }); $('#router-list').append(item);
  });
}
async function loadCollectorDevices() {
  try {
    const result = await api('/api/admin/collector/devices');
    const devices = $('#collector-devices');
    const bindings = $('#device-bindings');
    const bindingsByDevice = new Map(result.bindings.map((binding) => [binding.deviceId, binding]));
    devices.innerHTML = '';
    bindings.innerHTML = '';

    if (!result.enabled) {
      $('#collector-message').textContent = 'Router collector is not enabled. Configure ROUTER_COLLECTOR_SECRET on the server and laptop.';
    } else {
      $('#collector-message').textContent = 'Collector enabled. Keep the laptop connected to both router networks and keep the collector running.';
    }

    if (!result.devices.length) {
      devices.innerHTML = '<tr><td colspan="7" class="empty">No router devices detected yet.</td></tr>';
    }
    result.devices.forEach((device) => {
      const binding = bindingsByDevice.get(device.deviceId);
      const observedAt = Date.parse(device.observedAt.replace(' ', 'T') + (device.observedAt.includes('T') ? '' : 'Z'));
      const isFresh = Number.isFinite(observedAt) && Date.now() - observedAt < 60000;
      const isAvailable = isFresh && !binding;
      const row = document.createElement('tr');
      row.innerHTML = `<td>${escapeHtml(device.areaName)}</td>
        <td>${escapeHtml(device.deviceName)} · …${escapeHtml(device.deviceSuffix)}</td>
        <td>${escapeHtml(device.ipAddress)}</td>
        <td>${escapeHtml(device.connectionType)}</td>
        <td>${formatTime(device.observedAt)}${isFresh ? '' : ' · stale'}</td>
        <td><input class="device-email" type="email" maxlength="254" aria-label="Visitor email for ${escapeHtml(device.deviceName)}" value="${escapeHtml(binding?.email || '')}" placeholder="visitor@example.com" ${isAvailable ? '' : 'disabled'}></td>
        <td><button class="link-device secondary" type="button" data-device-id="${escapeHtml(device.deviceId)}" ${isAvailable ? '' : 'disabled'}>${binding ? 'Already linked' : 'Link device'}</button></td>`;
      devices.append(row);
    });

    if (!result.bindings.length) {
      bindings.innerHTML = '<li class="empty">No devices linked yet.</li>';
    }
    result.bindings.forEach((binding) => {
      const item = document.createElement('li');
      item.innerHTML = `<span><strong>${escapeHtml(binding.deviceName)}</strong> · …${escapeHtml(binding.deviceSuffix)} = ${escapeHtml(binding.email)}</span><button class="unlink-device" type="button" data-device-id="${escapeHtml(binding.deviceId)}">Unlink</button>`;
      bindings.append(item);
    });
  } catch (error) {
    $('#collector-message').textContent = error.message;
  }
}
async function loadActiveUsers() {
  const users = await api('/api/admin/active-users'); const body = $('#active-users'); body.innerHTML = '';
  if (!users.length) body.innerHTML = '<tr><td colspan="7" class="empty">No active visits.</td></tr>';
  users.forEach((user) => {
    const row = document.createElement('tr');
    const ipCell = user.currentIp
      ? escapeHtml(user.currentIp)
      : '<span title="Pair this phone from its visitor QR page">Pair phone from QR page</span>';
    row.innerHTML = `<td>${user.id}</td><td>${escapeHtml(user.name)}</td><td>${escapeHtml(user.email || '—')}</td><td>${escapeHtml(user.currentArea || 'Unmapped')}</td><td>${ipCell}</td><td>${formatTime(user.timeIn)}</td><td>${formatTime(user.timeOut)}</td>`;
    body.append(row);
  });
  $('#last-updated').textContent = `Updated ${new Date().toLocaleTimeString()}`;
}
function escapeHtml(value) { const div = document.createElement('div'); div.textContent = value; return div.innerHTML; }
function formatTime(value) {
  if (!value) return '—';
  const timestamp = new Date(`${value.replace(' ', 'T')}Z`);
  return Number.isNaN(timestamp.getTime()) ? value : timestamp.toLocaleString();
}
function rowHtml(user) {
  const timeOut = user.timeOut
    ? formatTime(user.timeOut)
    : '<span class="not-timed-out">Not timed out</span>';
  return `<td>${user.id}</td><td>${escapeHtml(user.name)}</td><td>${escapeHtml(user.currentArea || 'Unmapped')}</td><td>${formatTime(user.timeIn)}</td><td>${timeOut}</td><td><button class="delete-record" type="button" data-id="${user.id}" aria-label="Delete visit record ${user.id}" title="Delete record"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16m-10 0V4h4v3m4 0-.8 13H6.8L6 7m3 3v7m6-7v7"></path></svg></button></td>`;
}
let recordsDateFilter = 'all';
async function loadRecords(date) {
  recordsDateFilter = date;
  const records = await api(`/api/admin/records?date=${encodeURIComponent(date)}`);
  const body = $('#records-table');
  const emptyMessage = date === 'all' ? 'No records yet.' : 'No records for this date.';
  body.innerHTML = records.length ? records.map((user) => `<tr>${rowHtml(user)}</tr>`).join('') : `<tr><td colspan="6" class="empty">${emptyMessage}</td></tr>`;
}
$('#records-table').addEventListener('click', async (event) => {
  const button = event.target.closest('.delete-record');
  if (!button || !window.confirm('Delete this visit record? This cannot be undone.')) return;
  try {
    await api(`/api/admin/records/${encodeURIComponent(button.dataset.id)}`, { method: 'DELETE' });
    await loadRecords(recordsDateFilter);
    $('#records-message').textContent = 'Visit record deleted.';
  } catch (error) {
    $('#records-message').textContent = error.message;
  }
});
async function showDashboard() { $('#user-view').classList.add('hidden'); $('#admin-view').classList.remove('hidden'); $('#login-card').classList.add('hidden'); $('#dashboard').classList.remove('hidden'); await loadRouters(); await loadActiveUsers(); await loadCollectorDevices(); }

$('#login-form').addEventListener('submit', async (event) => { event.preventDefault(); try { await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ email: $('#admin-email').value, password: $('#password').value }) }); $('#login-message').textContent = ''; showDashboard(); } catch (error) { $('#login-message').textContent = error.message; } });
document.querySelectorAll('.side-nav[data-panel]').forEach((button) => button.addEventListener('click', () => {
  document.querySelectorAll('.side-nav[data-panel]').forEach((item) => item.classList.remove('active'));
  document.querySelectorAll('.admin-panel').forEach((panel) => panel.classList.add('hidden'));
  button.classList.add('active'); $(`#${button.dataset.panel}`).classList.remove('hidden');
  if (button.dataset.panel === 'scanner-panel') startCamera();
  if (button.dataset.panel === 'records-panel') {
    loadRecords('all')
      .then(() => { $('#records-message').textContent = 'Showing all visit records.'; })
      .catch((error) => { $('#records-message').textContent = error.message; });
  }
}));
$('#logout-button').addEventListener('click', async () => { await api('/api/admin/logout', { method: 'POST' }); location.reload(); });
$('#router-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const rows = [...document.querySelectorAll('.router-row')];
  try { for (const row of rows) await api('/api/admin/routers', { method: 'POST', body: JSON.stringify({ ipAddress: row.querySelector('.router-ip').value, areaName: row.querySelector('.area-name').value }) }); $('#router-message').textContent = 'Mappings saved.'; $('#router-inputs').innerHTML = ''; addRouterRow(); saveRouterDraft(); await loadRouters(); } catch (error) { $('#router-message').textContent = error.message; }
});
$('#refresh-collector-devices').addEventListener('click', loadCollectorDevices);
$('#collector-devices').addEventListener('click', async (event) => {
  const button = event.target.closest('.link-device');
  if (!button) return;
  const email = button.closest('tr').querySelector('.device-email').value.trim().toLowerCase();
  button.disabled = true;
  try {
    await api('/api/admin/device-bindings', {
      method: 'POST',
      body: JSON.stringify({ deviceId: button.dataset.deviceId, email })
    });
    $('#collector-message').textContent = 'Device linked to the visitor email.';
    await loadCollectorDevices();
  } catch (error) {
    $('#collector-message').textContent = error.message;
    button.disabled = false;
  }
});
$('#device-bindings').addEventListener('click', async (event) => {
  const button = event.target.closest('.unlink-device');
  if (!button) return;
  button.disabled = true;
  try {
    await api(`/api/admin/device-bindings/${encodeURIComponent(button.dataset.deviceId)}`, { method: 'DELETE' });
    $('#collector-message').textContent = 'Device unlinked.';
    await loadCollectorDevices();
  } catch (error) {
    $('#collector-message').textContent = error.message;
    button.disabled = false;
  }
});
const today = new Date();
$('#records-date').value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
$('#records-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try { await loadRecords($('#records-date').value); $('#records-message').textContent = ''; }
  catch (error) { $('#records-message').textContent = error.message; }
});
$('#all-records').addEventListener('click', async () => {
  try { await loadRecords('all'); $('#records-message').textContent = 'Showing all visit records.'; }
  catch (error) { $('#records-message').textContent = error.message; }
});
async function recordScan(value) {
  const token = new URLSearchParams(value.split('?')[1] || '').get('qr') || value;
  if (!token) throw new Error('No QR token found.');
  const result = await api('/api/admin/scan', { method: 'POST', body: JSON.stringify({ token }) });
  const action = result.action === 'time_in' ? 'Time in recorded.' : 'Time out recorded.';
  $('#scan-message').textContent = `${result.name}: ${action}`;
  $('#scan-token').value = '';
  try { await loadActiveUsers(); }
  catch (error) { $('#scan-message').textContent += ` Live visit list could not refresh: ${error.message}`; }
}
async function submitScan(value) {
  if (scanInProgress) return;
  scanInProgress = true;
  try { await recordScan(value); }
  finally { scanInProgress = false; }
}
$('#scan-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try { await submitScan($('#scan-token').value.trim()); }
  catch (error) { $('#scan-message').textContent = error.message; }
});
async function startCamera() {
  if (scannerStarted || scannerStarting) return;
  if (!window.Html5Qrcode) {
    $('#scan-message').textContent = 'Camera scanner is still loading. Refresh the page and try again.';
    return;
  }
  scannerStarting = true;
  $('#scan-message').textContent = 'Requesting camera permission...';
  qrScanner = qrScanner || new Html5Qrcode('qr-reader');
  try {
    await qrScanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 220, height: 220 } },
      async (decodedText) => {
        if (scanInProgress) return;
        scanInProgress = true;
        $('#scan-token').value = decodedText;
        try { await recordScan(decodedText); }
        catch (error) { $('#scan-message').textContent = error.message; }
        try { await qrScanner.stop(); }
        catch (error) { $('#scan-message').textContent = `Could not stop the camera: ${error.message}`; }
        finally {
          scannerStarted = false;
          $('#start-camera').classList.remove('hidden');
          scanInProgress = false;
        }
      },
      () => {}
    );
    scannerStarted = true;
    $('#start-camera').classList.add('hidden');
    $('#scan-message').textContent = 'Camera ready. Point it at the user QR code.';
  } catch (error) {
    $('#scan-message').textContent = 'Camera could not open. Allow camera access in the browser, then try again.';
  } finally {
    scannerStarting = false;
  }
}
$('#start-camera').addEventListener('click', startCamera);
setInterval(() => {
  if (!$('#dashboard').classList.contains('hidden')) {
    loadActiveUsers().catch(() => {});
    loadCollectorDevices();
  }
}, 10000);
api('/api/admin/me').then((result) => { if (result.authenticated) showDashboard(); });
