/**
 * MedLedger Pro — static, browser-first customer due manager.
 * GitHub Contents API and Google Drive are optional storage/backup destinations.
 */
const STORAGE_KEY = 'bs_manager_config_v1';
const LOCAL_CACHE_KEY = 'bs_manager_records_cache_v1';
const THEME_KEY = 'medledger_theme_v1';

const state = {
  config: {
    owner: '09ece09',
    repo: 'balance-sheet-data',
    path: 'data.json',
    token: '',
    passphrase: '',
    googleClientId: ''
  },
  records: [],
  fileSha: null,
  hasUnsaved: false,
  revision: 0,
  autoSyncTimer: null,
  syncPromise: null,
  syncRequested: false,
  pendingDeleteId: null,
  currentFilter: 'ALL',
  activeView: 'dashboard',
  chart: null,
  profileChart: null
};
const metricAnimationFrames = new WeakMap();

document.addEventListener('DOMContentLoaded', initialize);

function initialize() {
  loadConfigFromStorage();
  loadLocalCache();
  bindEvents();
  applySavedTheme();
  updateDashboardGreeting();
  renderAll();
  if (state.config.token) {
    fetchFromGitHub();
  } else {
    setSyncBadge('Local only', 'idle');
  }
  if (window.lucide) window.lucide.createIcons();
}

function loadConfigFromStorage() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && typeof saved === 'object') state.config = { ...state.config, ...saved };
  } catch (error) {
    console.warn('Could not parse saved settings:', error);
    showToast('Saved settings could not be read. You can enter them again in Settings.', 'error');
  }
}

function saveConfigToStorage() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.config));
}

function loadLocalCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(LOCAL_CACHE_KEY));
    if (Array.isArray(cached)) state.records = cached.map(normalizeRecord);
  } catch (error) {
    console.warn('Could not parse saved customer records:', error);
    showToast('Saved customer data could not be read. Use a recent backup to restore it.', 'error');
  }
}

function saveLocalCache() {
  try {
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(state.records));
  } catch (error) {
    console.error('Could not save customer records locally:', error);
    showToast('Could not save on this device. Storage may be full; export a backup and remove large photos.', 'error');
    throw error;
  }
}

function normalizeRecord(record) {
  const total = Math.max(0, Number(record.total) || 0);
  const paid = Math.min(total, Math.max(0, Number(record.paid) || 0));
  const remaining = Math.max(0, Number((total - paid).toFixed(2)));
  const status = remaining === 0 ? 'Paid' : paid > 0 ? 'Partial' : 'Unpaid';
  return {
    ...record,
    id: String(record.id || generateId()),
    name: String(record.name || 'Unnamed customer'),
    village: String(record.village || ''),
    mobile: String(record.mobile || ''),
    note: String(record.note || ''),
    photo: typeof record.photo === 'string' ? record.photo : '',
    total,
    paid,
    remaining,
    status,
    createdAt: record.createdAt || record.updatedAt || new Date().toISOString(),
    updatedAt: record.updatedAt || record.createdAt || new Date().toISOString(),
    dueSince: record.dueSince || (remaining > 0 ? record.createdAt || record.updatedAt || new Date().toISOString() : null),
    transactions: Array.isArray(record.transactions) ? record.transactions.filter(isValidTransaction) : []
  };
}

function isValidTransaction(transaction) {
  return transaction && (transaction.type === 'due' || transaction.type === 'payment') &&
    Number.isFinite(Number(transaction.amount)) && Number(transaction.amount) > 0;
}

function applySavedTheme() {
  let theme = 'light';
  try {
    theme = localStorage.getItem(THEME_KEY) || 'light';
  } catch (error) {
    console.warn('Could not read the saved theme:', error);
  }
  document.body.classList.toggle('dark', theme === 'dark');
  updateThemeButton();
}

function toggleTheme() {
  const isDark = !document.body.classList.contains('dark');
  document.body.classList.toggle('dark', isDark);
  try {
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  } catch (error) {
    console.warn('Could not save the selected theme:', error);
  }
  updateThemeButton();
  if (state.activeView === 'analytics') renderChart();
}

function updateThemeButton() {
  const button = byId('themeToggle');
  if (!button) return;
  const dark = document.body.classList.contains('dark');
  button.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  button.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  button.innerHTML = `<i data-lucide="${dark ? 'sun' : 'moon'}"></i>`;
  refreshIcons();
}

function byId(id) {
  return document.getElementById(id);
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCurrency(value) {
  return Number(value || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  });
}

function formatDate(value, options) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-IN', options || { day: 'numeric', month: 'short', year: 'numeric' });
}

function relativeDate(value) {
  if (!value) return 'No activity yet';
  const elapsed = Math.max(0, Date.now() - new Date(value).getTime());
  const days = Math.floor(elapsed / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return formatDate(value, { day: 'numeric', month: 'short' });
}

function daysPending(record) {
  if (record.remaining <= 0 || !record.dueSince) return 0;
  return Math.max(0, Math.floor((Date.now() - new Date(record.dueSince).getTime()) / 86400000));
}

function getStatus(total, paid) {
  const remaining = Math.max(0, Number((Number(total) - Number(paid)).toFixed(2)));
  return remaining === 0 ? 'Paid' : Number(paid) > 0 ? 'Partial' : 'Unpaid';
}

function generateId() {
  return `ML-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function setSyncBadge(label, status) {
  const badge = byId('syncStatusBadge');
  byId('syncLabel').textContent = label;
  badge.classList.remove('is-ok', 'is-busy', 'is-error');
  if (status === 'ok') badge.classList.add('is-ok');
  if (status === 'busy') badge.classList.add('is-busy');
  if (status === 'error') badge.classList.add('is-error');
}

function setUnsaved(value) {
  state.hasUnsaved = value;
  byId('unsavedBanner').classList.toggle('hidden', !value);
  refreshIcons();
}

function setRecordsAndSave() {
  saveLocalCache();
  state.revision += 1;
  setUnsaved(true);
  renderAll();
  scheduleAutoSync();
}

function getGitHubApiUrl() {
  const { owner, repo, path } = state.config;
  const cleanPath = path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanPath}`;
}

async function fetchFromGitHub() {
  if (!state.config.token) {
    setSyncBadge('Local only', 'idle');
    showToast('Add your GitHub details in Settings to sync across devices.', 'info');
    navigateTo('settings');
    return;
  }

  const startingRevision = state.revision;
  setSyncBadge('Connecting…', 'busy');
  try {
    const response = await fetch(`${getGitHubApiUrl()}?t=${Date.now()}`, {
      headers: githubHeaders()
    });

    if (response.status === 404) {
      state.fileSha = null;
      if (state.revision !== startingRevision) {
        setUnsaved(true);
        renderAll();
        scheduleAutoSync();
        return;
      }
      if (state.records.length) {
        setUnsaved(true);
        renderAll();
        setSyncBadge('File not found', 'error');
        showToast('No data file exists at this path. Your on-device records are safe; sync to create it.', 'error');
      } else {
        setUnsaved(false);
        renderAll();
        setSyncBadge('Ready to sync', 'idle');
        showToast('Private repository connected. Sync once to create your data file.');
      }
      return;
    }

    const data = await readGitHubResponse(response, 'Could not load data from GitHub');
    if (typeof data.content !== 'string') throw new Error('The configured file has no readable content.');
    const decoded = base64ToUtf8(data.content.replace(/\s/g, ''));
    const plainText = await decryptPayload(decoded, state.config.passphrase);
    const parsed = JSON.parse(plainText);
    const records = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.records) ? parsed.records : null;
    if (!records) throw new Error('The data file must contain a customer array or an object with a records array.');

    state.fileSha = data.sha;
    if (state.revision !== startingRevision) {
      setUnsaved(true);
      renderAll();
      scheduleAutoSync();
      return;
    }
    state.records = records.map(normalizeRecord);
    saveLocalCache();
    setUnsaved(false);
    setSyncBadge(`Synced ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`, 'ok');
    renderAll();
    showToast('Your customer list is up to date.');
  } catch (error) {
    console.error(error);
    setSyncBadge('Sync issue', 'error');
    showToast(`Could not load from GitHub: ${error.message}`, 'error');
  }
}

function scheduleAutoSync() {
  if (!state.config.token) return;
  window.clearTimeout(state.autoSyncTimer);
  setSyncBadge('Auto-sync queued', 'busy');
  state.autoSyncTimer = window.setTimeout(() => {
    state.autoSyncTimer = null;
    saveToGitHub({ automatic: true });
  }, 1000);
}

function saveToGitHub(options) {
  const automatic = Boolean(options && options.automatic);
  if (!state.config.token) {
    if (automatic) return Promise.resolve();
    showToast('Connect a private GitHub repository in Settings before syncing.', 'error');
    navigateTo('settings');
    return Promise.resolve();
  }

  window.clearTimeout(state.autoSyncTimer);
  state.autoSyncTimer = null;
  if (state.syncPromise) {
    state.syncRequested = true;
    return state.syncPromise;
  }

  const syncButton = byId('syncBtn');
  syncButton.disabled = true;
  const operation = performGitHubSync(automatic).finally(() => {
    state.syncPromise = null;
    syncButton.disabled = false;
    if (state.syncRequested && state.config.token) {
      state.syncRequested = false;
      saveToGitHub({ automatic: true });
    }
  });
  state.syncPromise = operation;
  return operation;
}

async function performGitHubSync(automatic) {
  const revision = state.revision;
  setSyncBadge(automatic ? 'Auto-syncing…' : 'Syncing…', 'busy');
  try {
    const plainPayload = JSON.stringify(state.records, null, 2);
    const content = state.config.passphrase
      ? await encryptPayload(plainPayload, state.config.passphrase)
      : plainPayload;
    const payload = {
      message: `MedLedger Pro data sync ${new Date().toISOString()}`,
      content: utf8ToBase64(content)
    };
    if (state.fileSha) payload.sha = state.fileSha;

    const response = await fetch(getGitHubApiUrl(), {
      method: 'PUT',
      headers: { ...githubHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const result = await readGitHubResponse(response, 'Could not save data to GitHub');
    state.fileSha = result.content && result.content.sha ? result.content.sha : state.fileSha;
    const syncedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (revision === state.revision) {
      setUnsaved(false);
      setSyncBadge(`${automatic ? 'Auto-synced' : 'Synced'} ${syncedAt}`, 'ok');
      if (!automatic) showToast('Your customer data has been synced to your private repository.', 'success');
    } else {
      setUnsaved(true);
      setSyncBadge('Syncing latest…', 'busy');
      state.syncRequested = true;
    }
  } catch (error) {
    console.error(error);
    setSyncBadge('Sync failed', 'error');
    showToast(`Could not sync: ${error.message}`, 'error');
    state.syncRequested = false;
  }
}

function githubHeaders() {
  return {
    Authorization: `Bearer ${state.config.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}

async function readGitHubResponse(response, fallback) {
  let body = {};
  try {
    body = await response.json();
  } catch (error) {
    if (response.ok) throw new Error('GitHub returned an unreadable response.');
  }
  if (!response.ok) {
    const detail = body && body.message ? body.message : `${fallback} (HTTP ${response.status})`;
    throw new Error(detail);
  }
  return body;
}

async function testGitHubConnection() {
  const form = byId('settingsForm');
  if (!form.reportValidity()) return;
  const previous = state.config;
  const candidate = configFromForm();
  if (!candidate.token) {
    showToast('Enter a GitHub token before testing the connection.', 'error');
    return;
  }
  state.config = candidate;
  setSyncBadge('Testing…', 'busy');
  byId('testConnectionBtn').disabled = true;
  try {
    const response = await fetch(`${getGitHubApiUrl()}?t=${Date.now()}`, { headers: githubHeaders() });
    if (response.status === 404) {
      setSyncBadge('Connected', 'ok');
      showToast('Connection works. The data file will be created on your first sync.', 'success');
    } else {
      await readGitHubResponse(response, 'Connection test failed');
      setSyncBadge('Connected', 'ok');
      showToast('GitHub connection is working.', 'success');
    }
  } catch (error) {
    state.config = previous;
    setSyncBadge('Connection failed', 'error');
    showToast(`Connection test failed: ${error.message}`, 'error');
  } finally {
    byId('testConnectionBtn').disabled = false;
  }
}

async function deriveKey(passphrase, salt) {
  const keyMaterial = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), { name: 'PBKDF2' }, false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptPayload(plainText, passphrase) {
  if (!window.crypto || !crypto.subtle) throw new Error('This browser does not support secure encryption. Use HTTPS or leave encryption off.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plainText));
  return JSON.stringify({
    encrypted: true,
    alg: 'AES-256-GCM',
    salt: bufferToBase64(salt),
    iv: bufferToBase64(iv),
    ciphertext: bufferToBase64(new Uint8Array(ciphertext))
  }, null, 2);
}

async function decryptPayload(rawText, passphrase) {
  const parsed = JSON.parse(rawText);
  if (!parsed || !parsed.encrypted) return rawText;
  if (!passphrase) throw new Error('This file is encrypted. Enter its passphrase in Settings.');
  try {
    const key = await deriveKey(passphrase, base64ToBuffer(parsed.salt));
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBuffer(parsed.iv) },
      key,
      base64ToBuffer(parsed.ciphertext)
    );
    return new TextDecoder().decode(plain);
  } catch (error) {
    throw new Error('Could not decrypt the file. Check your passphrase.');
  }
}

function utf8ToBase64(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function base64ToUtf8(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder().decode(bytes);
}

function bufferToBase64(value) {
  let binary = '';
  value.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary);
}

function base64ToBuffer(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function addCustomer(details) {
  const now = new Date().toISOString();
  const amount = Math.max(0, Number(details.remaining) || 0);
  const customer = normalizeRecord({
    id: generateId(),
    name: details.name.trim(),
    village: details.village.trim(),
    mobile: details.mobile.trim(),
    note: details.note.trim(),
    photo: details.photo || '',
    total: amount,
    paid: 0,
    remaining: amount,
    status: amount ? 'Unpaid' : 'Paid',
    createdAt: now,
    updatedAt: now,
    dueSince: amount > 0 ? now : null,
    transactions: amount > 0 ? [{ id: generateId(), type: 'due', amount, note: details.note.trim(), createdAt: now }] : []
  });
  state.records.unshift(customer);
  setRecordsAndSave();
  showToast(`${customer.name} added to your customer book.`, 'success');
}

function updateCustomer(id, details) {
  const record = state.records.find(item => item.id === id);
  if (!record) return;
  const requestedDue = Math.max(0, Number(details.remaining) || 0);
  const dueDifference = Number((requestedDue - record.remaining).toFixed(2));
  record.name = details.name.trim();
  record.village = details.village.trim();
  record.mobile = details.mobile.trim();
  record.note = details.note.trim();
  if (details.photo) record.photo = details.photo;
  if (dueDifference !== 0) {
    if (dueDifference > 0) {
      record.total = Number((record.total + dueDifference).toFixed(2));
      record.transactions.unshift({ id: generateId(), type: 'due', amount: dueDifference, note: 'Balance adjustment', createdAt: new Date().toISOString() });
      if (record.remaining === 0) record.dueSince = new Date().toISOString();
    } else {
      record.paid = Math.min(record.total, Number((record.paid + Math.abs(dueDifference)).toFixed(2)));
      record.transactions.unshift({ id: generateId(), type: 'payment', amount: Math.abs(dueDifference), note: 'Balance adjustment', createdAt: new Date().toISOString() });
    }
  }
  const calc = computeRecordFields(record.total, record.paid);
  record.remaining = calc.remaining;
  record.status = calc.status;
  if (!record.remaining) record.dueSince = null;
  record.updatedAt = new Date().toISOString();
  setRecordsAndSave();
  showToast('Customer details updated.', 'success');
}

function computeRecordFields(total, paid) {
  const safeTotal = Math.max(0, Number(total) || 0);
  const safePaid = Math.min(safeTotal, Math.max(0, Number(paid) || 0));
  const remaining = Math.max(0, Number((safeTotal - safePaid).toFixed(2)));
  return { total: safeTotal, paid: safePaid, remaining, status: getStatus(safeTotal, safePaid) };
}

function openEntryModal(id, type) {
  const record = state.records.find(item => item.id === id);
  if (!record) return;
  byId('entryRecordId').value = record.id;
  byId('entryType').value = type;
  byId('entryCustomerName').textContent = `${record.name}${record.village ? ` · ${record.village}` : ''}`;
  byId('entryModalTitle').textContent = type === 'due' ? 'Add due' : 'Receive payment';
  byId('entryAmountLabel').textContent = type === 'due' ? 'Due amount' : `Payment amount · Balance ₹${formatCurrency(record.remaining)}`;
  byId('entryAmount').max = type === 'payment' ? String(record.remaining) : '';
  byId('entryAmount').value = '';
  byId('entryNote').value = '';
  byId('saveEntryBtn').innerHTML = `<i data-lucide="${type === 'due' ? 'plus' : 'badge-indian-rupee'}"></i> ${type === 'due' ? 'Add due' : 'Record payment'}`;
  byId('entryModal').classList.remove('hidden');
  refreshIcons();
  byId('entryAmount').focus();
}

function closeEntryModal() {
  byId('entryModal').classList.add('hidden');
}

function recordTransaction(id, type, rawAmount, note) {
  const record = state.records.find(item => item.id === id);
  if (!record) throw new Error('Customer not found.');
  const amount = Number(rawAmount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Enter an amount greater than zero.');
  if (type === 'payment' && amount > record.remaining) {
    throw new Error(`Payment cannot be more than the current balance of ₹${formatCurrency(record.remaining)}.`);
  }
  const now = new Date().toISOString();
  if (type === 'due') {
    if (record.remaining === 0) record.dueSince = now;
    record.total = Number((record.total + amount).toFixed(2));
  } else {
    record.paid = Number((record.paid + amount).toFixed(2));
  }
  record.transactions.unshift({ id: generateId(), type, amount, note: String(note || '').trim(), createdAt: now });
  const calc = computeRecordFields(record.total, record.paid);
  record.remaining = calc.remaining;
  record.status = calc.status;
  if (record.remaining === 0) record.dueSince = null;
  record.updatedAt = now;
  setRecordsAndSave();
  if (type === 'payment' && record.status === 'Paid') celebratePayment();
  showToast(type === 'due'
    ? `₹${formatCurrency(amount)} added to ${record.name}’s due.`
    : `₹${formatCurrency(amount)} payment recorded for ${record.name}.`, 'success');
  if (!byId('profileModal').classList.contains('hidden')) renderProfile(record.id);
}

function openAddCustomer() {
  byId('recordModalTitle').textContent = 'Add customer';
  byId('editRecordId').value = '';
  byId('fieldName').value = '';
  byId('fieldVillage').value = '';
  byId('fieldMobile').value = '';
  byId('fieldNote').value = '';
  byId('fieldTotal').value = '';
  byId('fieldPaid').value = '0';
  byId('fieldPhoto').value = '';
  updateRecordPreview();
  byId('recordModal').classList.remove('hidden');
  byId('fieldName').focus();
}

function openEditCustomer(id) {
  const record = state.records.find(item => item.id === id);
  if (!record) return;
  byId('recordModalTitle').textContent = 'Edit customer';
  byId('editRecordId').value = record.id;
  byId('fieldName').value = record.name;
  byId('fieldVillage').value = record.village;
  byId('fieldMobile').value = record.mobile;
  byId('fieldNote').value = record.note;
  byId('fieldTotal').value = record.remaining;
  byId('fieldPaid').value = record.paid;
  byId('fieldPhoto').value = '';
  updateRecordPreview();
  byId('recordModal').classList.remove('hidden');
}

function closeRecordModal() {
  byId('recordModal').classList.add('hidden');
}

function updateRecordPreview() {
  const amount = Number(byId('fieldTotal').value) || 0;
  const paid = Number(byId('fieldPaid').value) || 0;
  const remaining = Math.max(0, Number((amount).toFixed(2)));
  byId('previewRemaining').textContent = formatCurrency(remaining);
  const badge = byId('previewStatus');
  const status = remaining > 0 ? (paid > 0 ? 'Partial' : 'Unpaid') : 'Paid';
  badge.textContent = status;
  badge.className = `status-badge ${status.toLowerCase()}`;
}

function readPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file) return resolve('');
    if (!file.type.startsWith('image/')) return reject(new Error('Choose an image file for the customer photo.'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected photo.'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('Could not open the selected photo.'));
      image.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 320 / Math.max(image.width, image.height));
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.78));
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function avatarMarkup(record, small) {
  const content = record.photo
    ? `<img src="${escapeHtml(record.photo)}" alt="">`
    : escapeHtml((record.name || '?').trim().charAt(0).toUpperCase());
  return `<span class="avatar${small ? ' avatar-sm' : ''}">${content}</span>`;
}

function statusMarkup(status) {
  return `<span class="status-badge ${status.toLowerCase()}">${escapeHtml(status)}</span>`;
}

function reminderMarkup(record) {
  const days = daysPending(record);
  if (days < 30) return '';
  const level = days >= 90 ? 'pending-90' : days >= 60 ? 'pending-60' : '';
  return `<span class="pending-badge ${level}">${days}+ days</span>`;
}

function customerCardMarkup(record) {
  const days = daysPending(record);
  const village = record.village || 'Village not added';
  const mobile = record.mobile ? `<span><i data-lucide="phone"></i>${escapeHtml(record.mobile)}</span>` : '';
  const payment = latestPayment(record);
  return `<article class="customer-card">
    <div class="customer-card-head">${avatarMarkup(record, false)}<div class="customer-main"><h3>${escapeHtml(record.name)}</h3><p>${escapeHtml(village)}</p></div>${statusMarkup(record.status)}</div>
    <div class="customer-balance"><div><small>Outstanding due</small><strong>₹${formatCurrency(record.remaining)}</strong><span>${payment ? `Last payment ${escapeHtml(formatDate(payment.createdAt, { day: 'numeric', month: 'short' }))}` : 'No payment yet'}</span></div>${reminderMarkup(record)}</div>
    <div class="customer-meta"><span><i data-lucide="calendar-days"></i>${days ? `${days} day${days === 1 ? '' : 's'} pending` : (record.remaining ? 'Due today' : 'No pending due')}</span>${mobile}</div>
    <div class="customer-actions">
      <button class="action-due" type="button" data-action="due" data-id="${escapeHtml(record.id)}"><i data-lucide="plus"></i> Add due</button>
      <button class="action-payment" type="button" data-action="payment" data-id="${escapeHtml(record.id)}" ${record.remaining <= 0 ? 'disabled' : ''}><i data-lucide="badge-indian-rupee"></i> Receive</button>
      <button class="action-profile" type="button" data-action="profile" data-id="${escapeHtml(record.id)}"><i data-lucide="user-round"></i> View profile</button>
    </div>
  </article>`;
}

function matchesSearch(record, query) {
  if (!query) return true;
  return [record.name, record.village, record.mobile, record.note]
    .some(value => String(value || '').toLocaleLowerCase().includes(query));
}

function filteredRecords() {
  const query = byId('searchInput').value.trim().toLocaleLowerCase();
  return state.records.filter(record =>
    (state.currentFilter === 'ALL' || record.status === state.currentFilter) &&
    matchesSearch(record, query)
  ).sort((a, b) => {
    if (a.remaining > 0 && b.remaining === 0) return -1;
    if (b.remaining > 0 && a.remaining === 0) return 1;
    return b.remaining - a.remaining || a.name.localeCompare(b.name);
  });
}

function renderCustomers() {
  const records = filteredRecords();
  byId('customerGrid').innerHTML = records.map(customerCardMarkup).join('');
  byId('customerGrid').classList.toggle('hidden', records.length === 0);
  byId('emptyState').classList.toggle('hidden', records.length !== 0);
  byId('resultsLabel').textContent = `${records.length} ${records.length === 1 ? 'customer' : 'customers'}`;
  byId('filterAllCount').textContent = state.records.length;
  byId('filterUnpaidCount').textContent = state.records.filter(record => record.status === 'Unpaid').length;
  byId('filterPartialCount').textContent = state.records.filter(record => record.status === 'Partial').length;
  byId('filterPaidCount').textContent = state.records.filter(record => record.status === 'Paid').length;
  document.querySelectorAll('.filter-chip').forEach(button => {
    button.classList.toggle('active', button.dataset.filter === state.currentFilter);
  });
  refreshIcons();
}

function getAllTransactions() {
  return state.records.flatMap(record =>
    (record.transactions || []).map(transaction => ({ ...transaction, customerId: record.id, customerName: record.name }))
  ).filter(isValidTransaction).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function latestPayment(record) {
  return (record.transactions || [])
    .filter(transaction => isValidTransaction(transaction) && transaction.type === 'payment')
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] || null;
}

function renderDashboard() {
  const totalDue = state.records.reduce((sum, record) => sum + record.remaining, 0);
  const owing = state.records.filter(record => record.remaining > 0);
  const now = new Date();
  const dueTodayIds = new Set(getAllTransactions()
    .filter(transaction => transaction.type === 'due' && isSameDay(transaction.createdAt, now))
    .map(transaction => transaction.customerId)
    .filter(id => state.records.some(record => record.id === id && record.remaining > 0)));
  const collectedMonth = getAllTransactions()
    .filter(transaction => transaction.type === 'payment' && isSameMonth(transaction.createdAt, now))
    .reduce((sum, transaction) => sum + Number(transaction.amount), 0);

  const hasOutstanding = totalDue > 0;
  const outstandingCard = byId('cardTotalRemaining').closest('.stat-due');
  outstandingCard.classList.toggle('has-due', hasOutstanding);
  outstandingCard.classList.toggle('is-zero', !hasOutstanding);
  byId('outstandingTrend').classList.toggle('trend-warn', hasOutstanding);
  byId('outstandingTrend').classList.toggle('trend-clear', !hasOutstanding);
  byId('outstandingTrendIcon').setAttribute('data-lucide', hasOutstanding ? 'trending-up' : 'circle-check');
  byId('outstandingTrendLabel').textContent = hasOutstanding ? 'To collect' : 'All clear';

  animateMetric(byId('cardTotalRemaining'), totalDue, formatCurrency);
  animateMetric(byId('cardCustomerCount'), state.records.length, value => String(Math.round(value)));
  animateMetric(byId('cardDueToday'), dueTodayIds.size, value => String(Math.round(value)));
  animateMetric(byId('cardCollectedMonth'), collectedMonth, formatCurrency);
  byId('cardUnpaidCount').textContent = `${owing.length} ${owing.length === 1 ? 'customer' : 'customers'} with a balance`;

  const preview = owing.slice().sort((a, b) => b.remaining - a.remaining).slice(0, 4);
  byId('dashboardCustomers').innerHTML = preview.length
    ? preview.map(record => `<div class="mini-customer" data-action="profile" data-id="${escapeHtml(record.id)}">${avatarMarkup(record, true)}<div class="mini-info"><strong>${escapeHtml(record.name)}</strong><small>${escapeHtml(record.village || 'Village not added')} · ${escapeHtml(relativeDate(record.updatedAt))}</small></div><span class="mini-balance">₹${formatCurrency(record.remaining)}</span></div>`).join('')
    : `<div class="empty-state"><span class="empty-icon"><i data-lucide="sparkles"></i></span><h3>All caught up</h3><p>Customers with a balance will appear here.</p></div>`;

  byId('activityFeed').innerHTML = activityFeedMarkup(5);
  byId('activityPageFeed').innerHTML = activityFeedMarkup();
  refreshIcons();
}

function activityFeedMarkup(limit) {
  const activity = getAllTransactions();
  const visible = Number.isInteger(limit) ? activity.slice(0, limit) : activity;
  return visible.length
    ? visible.map(transaction => `<div class="activity-item"><span class="activity-icon ${transaction.type}"><i data-lucide="${transaction.type === 'payment' ? 'arrow-down-left' : 'plus'}"></i></span><div class="activity-copy"><strong>${escapeHtml(transaction.customerName)}</strong><span>${transaction.type === 'payment' ? 'Payment received' : 'Due added'}${transaction.note ? ` · ${escapeHtml(transaction.note)}` : ''} · ${escapeHtml(relativeDate(transaction.createdAt))}</span></div><span class="activity-amount">${transaction.type === 'payment' ? '−' : '+'}₹${formatCurrency(transaction.amount)}</span></div>`).join('')
    : `<div class="empty-state"><span class="empty-icon"><i data-lucide="history"></i></span><h3>No activity yet</h3><p>Customer dues and payments will show up here.</p></div>`;
}

function isSameDay(value, date) {
  const candidate = new Date(value);
  return candidate.getFullYear() === date.getFullYear() && candidate.getMonth() === date.getMonth() && candidate.getDate() === date.getDate();
}

function isSameMonth(value, date) {
  const candidate = new Date(value);
  return candidate.getFullYear() === date.getFullYear() && candidate.getMonth() === date.getMonth();
}

function updateDashboardGreeting() {
  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const heading = byId('dashboardGreeting');
  const date = byId('dashboardDate');
  heading.firstChild.textContent = greeting;
  date.textContent = new Intl.DateTimeFormat('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short'
  }).format(now);
  date.dateTime = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ].join('-');
}

function animateMetric(element, target, format) {
  const next = Number(target);
  if (!element || !Number.isFinite(next)) return;

  const current = Number(element.dataset.metricCurrent);
  const start = Number.isFinite(current) ? current : 0;
  const previousFrame = metricAnimationFrames.get(element);
  if (previousFrame) cancelAnimationFrame(previousFrame);

  if (start === next || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    element.dataset.metricCurrent = String(next);
    element.textContent = format(next);
    return;
  }

  const startedAt = performance.now();
  const update = timestamp => {
    const progress = Math.min((timestamp - startedAt) / 560, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    const value = start + (next - start) * eased;
    element.dataset.metricCurrent = String(value);
    element.textContent = progress === 1 ? format(next) : format(Math.round(value));
    if (progress < 1) {
      metricAnimationFrames.set(element, requestAnimationFrame(update));
    } else {
      metricAnimationFrames.delete(element);
    }
  };
  metricAnimationFrames.set(element, requestAnimationFrame(update));
}

function renderAnalytics() {
  renderChart();
  const top = state.records.filter(record => record.remaining > 0).sort((a, b) => b.remaining - a.remaining).slice(0, 5);
  byId('topDueList').innerHTML = top.length
    ? top.map((record, index) => `<div class="rank-item" data-action="profile" data-id="${escapeHtml(record.id)}"><span class="rank-number">${index + 1}</span><div class="rank-details"><strong>${escapeHtml(record.name)}</strong><small>${escapeHtml(record.village || 'Village not added')} · ${daysPending(record)} days</small></div><span class="rank-value">₹${formatCurrency(record.remaining)}</span></div>`).join('')
    : '<p class="settings-intro">No outstanding balances to rank.</p>';

  const villages = new Map();
  state.records.forEach(record => {
    const name = record.village.trim() || 'Not specified';
    const entry = villages.get(name) || { name, customers: 0, due: 0 };
    entry.customers += 1;
    entry.due += record.remaining;
    villages.set(name, entry);
  });
  const rankedVillages = Array.from(villages.values()).sort((a, b) => b.customers - a.customers || b.due - a.due).slice(0, 5);
  const maxCustomers = Math.max(1, ...rankedVillages.map(village => village.customers));
  byId('villageList').innerHTML = rankedVillages.length
    ? rankedVillages.map((village, index) => `<div class="rank-item"><span class="rank-number">${index + 1}</span><div class="rank-details"><strong>${escapeHtml(village.name)}</strong><small>${village.customers} ${village.customers === 1 ? 'customer' : 'customers'} · ₹${formatCurrency(village.due)} due</small><div class="rank-bar"><i style="width:${Math.round(village.customers / maxCustomers * 100)}%"></i></div></div></div>`).join('')
    : '<p class="settings-intro">Add village names to see your most active areas.</p>';
  refreshIcons();
}

function renderChart() {
  if (typeof Chart === 'undefined') return;
  const canvas = byId('monthlyChart');
  if (!canvas) return;
  if (state.chart) state.chart.destroy();
  const months = [];
  const now = new Date();
  for (let index = 5; index >= 0; index -= 1) {
    months.push(new Date(now.getFullYear(), now.getMonth() - index, 1));
  }
  const totals = months.map(month => getAllTransactions()
    .filter(transaction => transaction.type === 'payment' &&
      new Date(transaction.createdAt).getFullYear() === month.getFullYear() &&
      new Date(transaction.createdAt).getMonth() === month.getMonth())
    .reduce((sum, transaction) => sum + Number(transaction.amount), 0));
  const context = canvas.getContext('2d');
  const gradient = context.createLinearGradient(0, 0, 0, 280);
  gradient.addColorStop(0, document.body.classList.contains('dark') ? 'rgba(6,182,212,.35)' : 'rgba(37,99,235,.24)');
  gradient.addColorStop(1, 'rgba(37,99,235,0)');
  state.chart = new Chart(context, {
    type: 'line',
    data: {
      labels: months.map(month => month.toLocaleDateString('en-IN', { month: 'short' })),
      datasets: [{
        label: 'Payments received',
        data: totals,
        fill: true,
        backgroundColor: gradient,
        borderColor: document.body.classList.contains('dark') ? '#29c4d7' : '#3478f6',
        borderWidth: 3,
        pointRadius: 4,
        pointHoverRadius: 6,
        pointBackgroundColor: document.body.classList.contains('dark') ? '#29c4d7' : '#3478f6',
        tension: .38
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: item => ` ₹${formatCurrency(item.raw)}` } } },
      scales: {
        x: { grid: { display: false }, border: { display: false }, ticks: { color: chartTextColor(), font: { family: 'DM Sans', size: 10 } } },
        y: { beginAtZero: true, border: { display: false }, grid: { color: document.body.classList.contains('dark') ? 'rgba(148,163,184,.1)' : 'rgba(148,163,184,.15)' }, ticks: { color: chartTextColor(), font: { family: 'DM Sans', size: 9 }, callback: value => `₹${value}` } }
      }
    }
  });
}

function chartTextColor() {
  return document.body.classList.contains('dark') ? '#9aa9be' : '#8794a9';
}

function renderAll() {
  renderDashboard();
  renderCustomers();
  if (state.activeView === 'analytics') renderAnalytics();
  setUnsaved(state.hasUnsaved);
}

function navigateTo(view) {
  if (!document.querySelector(`[data-view="${view}"]`)) return;
  state.activeView = view;
  document.querySelectorAll('.view').forEach(section => section.classList.toggle('active', section.dataset.view === view));
  document.querySelectorAll('[data-navigate]').forEach(button => {
    const active = button.dataset.navigate === view;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  if (view === 'settings') populateSettingsForm();
  if (view === 'analytics') renderAnalytics();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  refreshIcons();
}

function renderProfile(id) {
  const record = state.records.find(item => item.id === id);
  if (!record) return;
  const timeline = (record.transactions || []).slice().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const activityMarkup = timeline.length
    ? timeline.map(transaction => `<div class="timeline-item"><span class="timeline-dot ${transaction.type}"><i data-lucide="${transaction.type === 'payment' ? 'arrow-down-left' : 'plus'}"></i></span><div class="timeline-copy"><strong>${transaction.type === 'payment' ? 'Payment received' : 'Due added'}${transaction.note ? ` · ${escapeHtml(transaction.note)}` : ''}</strong><small>${escapeHtml(formatDate(transaction.createdAt, { day: 'numeric', month: 'short', year: 'numeric' }))} · ${escapeHtml(relativeDate(transaction.createdAt))}</small></div><span class="timeline-amount ${transaction.type}">${transaction.type === 'payment' ? '−' : '+'}₹${formatCurrency(transaction.amount)}</span></div>`).join('')
    : '<p class="settings-intro">No transactions recorded yet.</p>';
  byId('profileContent').innerHTML = `
    <div class="profile-hero"><div class="profile-identity">${avatarMarkup(record, false)}<div><h2 id="profileName">${escapeHtml(record.name)}</h2><p>${escapeHtml(record.village || 'Village not added')}${record.mobile ? ` · ${escapeHtml(record.mobile)}` : ''}</p></div></div>
      <div class="profile-stats"><div class="profile-stat"><small>Outstanding due</small><strong>₹${formatCurrency(record.remaining)}</strong></div><div class="profile-stat"><small>Account status</small><strong>${statusMarkup(record.status)}</strong></div><div class="profile-stat"><small>Days pending</small><strong>${record.remaining ? `${daysPending(record)} days` : 'All settled'}</strong></div><div class="profile-stat"><small>Total paid</small><strong>₹${formatCurrency(record.paid)}</strong></div></div>
    </div>
    <div class="profile-body"><div class="profile-actions"><button class="button button-soft" type="button" data-action="edit" data-id="${escapeHtml(record.id)}"><i data-lucide="square-pen"></i> Edit</button><button class="button button-danger" type="button" data-action="delete" data-id="${escapeHtml(record.id)}"><i data-lucide="trash-2"></i> Delete</button></div>
      <div class="timeline-heading">Amount history <span>${timeline.length} ${timeline.length === 1 ? 'entry' : 'entries'}</span></div><div class="profile-chart-slot"></div>
      <div class="timeline-heading">Transaction history <span>${timeline.length} ${timeline.length === 1 ? 'entry' : 'entries'}</span></div><div class="timeline">${activityMarkup}</div>
    </div>`;
  byId('profileContent').querySelector('.profile-chart-slot')
    .appendChild(byId('profileChartTemplate').content.cloneNode(true));
  byId('profileModal').classList.remove('hidden');
  refreshIcons();
  renderProfileChart(record);
}

function renderProfileChart(record) {
  if (state.profileChart) state.profileChart.destroy();
  state.profileChart = null;
  if (typeof Chart === 'undefined') return;
  const transactions = (record.transactions || []).filter(isValidTransaction)
    .slice().sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)).slice(-10);
  const chart = byId('profileAmountChart');
  if (!chart) return;
  state.profileChart = new Chart(chart.getContext('2d'), {
    type: 'bar',
    data: {
      labels: transactions.map(transaction => formatDate(transaction.createdAt, { day: 'numeric', month: 'short' })),
      datasets: [{
        data: transactions.map(transaction => transaction.type === 'payment' ? -Number(transaction.amount) : Number(transaction.amount)),
        backgroundColor: transactions.map(transaction => transaction.type === 'payment' ? 'rgba(16,185,129,.72)' : 'rgba(239,68,68,.72)'),
        borderRadius: 5,
        maxBarThickness: 26
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: item => `${transactions[item.dataIndex].type === 'payment' ? 'Payment' : 'Due'} · ₹${formatCurrency(Math.abs(item.raw))}` } }
      },
      scales: {
        x: { grid: { display: false }, border: { display: false }, ticks: { color: chartTextColor(), font: { family: 'DM Sans', size: 9 } } },
        y: { border: { display: false }, grid: { color: document.body.classList.contains('dark') ? 'rgba(148,163,184,.1)' : 'rgba(148,163,184,.15)' }, ticks: { color: chartTextColor(), font: { family: 'DM Sans', size: 9 }, callback: value => `₹${formatCurrency(Math.abs(value))}` } }
      }
    }
  });
}

function closeProfile() {
  byId('profileModal').classList.add('hidden');
  if (state.profileChart) state.profileChart.destroy();
  state.profileChart = null;
}

function requestDelete(id) {
  const record = state.records.find(item => item.id === id);
  if (!record) return;
  state.pendingDeleteId = id;
  byId('deleteTargetName').textContent = `${record.name} · ₹${formatCurrency(record.remaining)} outstanding`;
  byId('deleteConfirmModal').classList.remove('hidden');
  refreshIcons();
}

function closeDeleteModal() {
  state.pendingDeleteId = null;
  byId('deleteConfirmModal').classList.add('hidden');
}

async function executeDelete() {
  if (!state.pendingDeleteId) return;
  const id = state.pendingDeleteId;
  const record = state.records.find(item => item.id === id);
  state.records = state.records.filter(item => item.id !== id);
  closeDeleteModal();
  closeProfile();
  try {
    setRecordsAndSave();
    showToast(`${record ? record.name : 'Customer'} removed from this device. Sync to update your private repository.`);
  } catch (error) {
    state.records.push(record);
    renderAll();
  }
}

function celebratePayment() {
  const colors = ['#10b981', '#2563eb', '#06b6d4', '#f59e0b', '#f472b6'];
  const celebration = document.createElement('div');
  celebration.className = 'confetti-layer';
  celebration.setAttribute('aria-hidden', 'true');
  for (let index = 0; index < 26; index += 1) {
    const piece = document.createElement('i');
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.background = colors[index % colors.length];
    piece.style.animationDelay = `${Math.random() * .28}s`;
    piece.style.transform = `rotate(${Math.random() * 180}deg)`;
    celebration.appendChild(piece);
  }
  document.body.appendChild(celebration);
  window.setTimeout(() => celebration.remove(), 1500);
}

function showToast(message, type) {
  const toast = byId('toast');
  toast.textContent = message;
  toast.className = `toast${type === 'error' ? ' error' : type === 'success' ? ' success' : ''}`;
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.add('hidden'), 4200);
}

function configFromForm() {
  return {
    owner: byId('cfgOwner').value.trim(),
    repo: byId('cfgRepo').value.trim(),
    path: byId('cfgPath').value.trim() || 'data.json',
    token: byId('cfgToken').value.trim(),
    passphrase: byId('cfgPassphrase').value,
    googleClientId: byId('cfgGoogleClientId').value.trim()
  };
}

function populateSettingsForm() {
  byId('cfgOwner').value = state.config.owner || '';
  byId('cfgRepo').value = state.config.repo || '';
  byId('cfgPath').value = state.config.path || 'data.json';
  byId('cfgToken').value = state.config.token || '';
  byId('cfgPassphrase').value = state.config.passphrase || '';
  byId('cfgGoogleClientId').value = state.config.googleClientId || '';
}

function openExportMenu() {
  byId('exportDropdown').classList.toggle('hidden');
}

function downloadJson() {
  const date = new Date().toISOString().slice(0, 10);
  const backup = {
    exportedAt: new Date().toISOString(),
    source: 'MedLedger Pro',
    records: state.records
  };
  triggerDownload(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }), `medledger-backup-${date}.json`);
  showToast('JSON backup downloaded.', 'success');
}

function downloadCsv() {
  const date = new Date().toISOString().slice(0, 10);
  const headers = ['Name', 'Village', 'Mobile', 'Note', 'Total Due Added', 'Total Paid', 'Outstanding', 'Status', 'Days Pending', 'Last Updated'];
  const rows = state.records.map(record => [
    record.name, record.village, record.mobile, record.note,
    record.total, record.paid, record.remaining, record.status,
    daysPending(record), record.updatedAt
  ].map(csvCell).join(','));
  const csv = `\uFEFF${[headers.join(','), ...rows].join('\r\n')}`;
  triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), `medledger-customers-${date}.csv`);
  showToast('Customer list downloaded as CSV.', 'success');
}

function csvCell(value) {
  let safe = String(value == null ? '' : value);
  if (/^[\s]*[=+\-@]/.test(safe)) safe = `'${safe}`;
  return `"${safe.replace(/"/g, '""')}"`;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function backupToGoogleDrive() {
  const clientId = state.config.googleClientId.trim();
  if (!clientId) {
    showToast('Add your Google Drive client ID in Settings first.', 'error');
    navigateTo('settings');
    return;
  }
  if (!window.google || !google.accounts || !google.accounts.oauth2) {
    showToast('Google sign-in is still loading. Check your connection and try again.', 'error');
    return;
  }
  const tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: 'https://www.googleapis.com/auth/drive.file',
    callback: async response => {
      if (response.error || !response.access_token) {
        showToast('Google authorization was not completed.', 'error');
        return;
      }
      await uploadBackupFileToDrive(response.access_token);
    }
  });
  tokenClient.requestAccessToken({ prompt: 'consent' });
}

async function uploadBackupFileToDrive(accessToken) {
  const fileName = `medledger-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const backup = JSON.stringify({ exportedAt: new Date().toISOString(), source: 'MedLedger Pro', records: state.records }, null, 2);
  const boundary = `medledger_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify({ name: fileName, mimeType: 'application/json' }),
    `--${boundary}`,
    'Content-Type: application/json',
    '',
    backup,
    `--${boundary}--`,
    ''
  ].join('\r\n');
  try {
    const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': `multipart/related; boundary="${boundary}"` },
      body
    });
    let result = {};
    try { result = await response.json(); } catch (error) {
      if (response.ok) throw new Error('Google Drive returned an unreadable response.');
    }
    if (!response.ok) throw new Error(result.error && result.error.message ? result.error.message : `Upload failed (HTTP ${response.status})`);
    showToast(`Backup saved to Google Drive as ${fileName}.`, 'success');
  } catch (error) {
    console.error(error);
    showToast(`Google Drive backup failed: ${error.message}`, 'error');
  }
}

function startVoiceSearch() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    showToast('Voice search is not supported in this browser. You can type a name, village or mobile number.', 'error');
    return;
  }
  const recognition = new SpeechRecognition();
  recognition.lang = navigator.language || 'en-IN';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  recognition.onresult = event => {
    byId('searchInput').value = event.results[0][0].transcript;
    renderCustomers();
  };
  recognition.onerror = event => showToast(`Voice search could not start: ${event.error}.`, 'error');
  recognition.start();
}

function refreshIcons() {
  if (window.lucide) window.lucide.createIcons();
}

function bindEvents() {
  byId('syncBtn').addEventListener('click', saveToGitHub);
  byId('loadBtn').addEventListener('click', fetchFromGitHub);
  byId('bannerSyncBtn').addEventListener('click', saveToGitHub);
  byId('themeToggle').addEventListener('click', toggleTheme);
  byId('exportMenuBtn').addEventListener('click', event => {
    event.stopPropagation();
    openExportMenu();
  });
  byId('exportJsonBtn').addEventListener('click', () => {
    byId('exportDropdown').classList.add('hidden');
    downloadJson();
  });
  byId('exportCsvBtn').addEventListener('click', () => {
    byId('exportDropdown').classList.add('hidden');
    downloadCsv();
  });
  byId('driveBackupBtn').addEventListener('click', backupToGoogleDrive);
  byId('driveBackupAction').addEventListener('click', backupToGoogleDrive);
  byId('backupJsonAction').addEventListener('click', downloadJson);
  byId('backupCsvAction').addEventListener('click', downloadCsv);
  byId('testConnectionBtn').addEventListener('click', testGitHubConnection);
  byId('clearSettingsBtn').addEventListener('click', () => {
    if (!window.confirm('Remove GitHub and Google credentials from this browser? Your customer list will stay on this device.')) return;
    state.config.token = '';
    state.config.passphrase = '';
    state.config.googleClientId = '';
    try {
      saveConfigToStorage();
      populateSettingsForm();
      setSyncBadge('Local only', 'idle');
      showToast('Saved credentials cleared. Your customer list is unchanged.');
    } catch (error) {
      showToast(`Could not clear saved credentials: ${error.message}`, 'error');
    }
  });
  byId('settingsForm').addEventListener('submit', event => {
    event.preventDefault();
    state.config = configFromForm();
    try {
      saveConfigToStorage();
      showToast('Settings saved on this device.', 'success');
      if (state.config.token) fetchFromGitHub();
      else setSyncBadge('Local only', 'idle');
    } catch (error) {
      showToast(`Could not save settings: ${error.message}`, 'error');
    }
  });

  byId('searchInput').addEventListener('input', renderCustomers);
  byId('voiceSearchBtn').addEventListener('click', startVoiceSearch);
  document.querySelectorAll('.filter-chip').forEach(button => {
    button.addEventListener('click', () => {
      state.currentFilter = button.dataset.filter;
      renderCustomers();
    });
  });
  byId('fieldTotal').addEventListener('input', updateRecordPreview);
  byId('recordForm').addEventListener('submit', async event => {
    event.preventDefault();
    const photoFile = byId('fieldPhoto').files[0];
    const editId = byId('editRecordId').value;
    const previous = editId ? state.records.find(record => record.id === editId) : null;
    try {
      const photo = photoFile ? await readPhoto(photoFile) : '';
      const details = {
        name: byId('fieldName').value,
        village: byId('fieldVillage').value,
        mobile: byId('fieldMobile').value,
        note: byId('fieldNote').value,
        remaining: byId('fieldTotal').value,
        photo
      };
      if (previous) updateCustomer(editId, details);
      else addCustomer(details);
      closeRecordModal();
    } catch (error) {
      showToast(`Could not save customer: ${error.message}`, 'error');
    }
  });
  byId('closeRecordModalBtn').addEventListener('click', closeRecordModal);
  byId('cancelRecordBtn').addEventListener('click', closeRecordModal);
  byId('entryForm').addEventListener('submit', event => {
    event.preventDefault();
    try {
      recordTransaction(byId('entryRecordId').value, byId('entryType').value, byId('entryAmount').value, byId('entryNote').value);
      closeEntryModal();
    } catch (error) {
      showToast(error.message, 'error');
    }
  });
  byId('closeEntryModalBtn').addEventListener('click', closeEntryModal);
  byId('cancelEntryBtn').addEventListener('click', closeEntryModal);
  byId('closeProfileModalBtn').addEventListener('click', closeProfile);
  byId('cancelDeleteBtn').addEventListener('click', closeDeleteModal);
  byId('confirmDeleteBtn').addEventListener('click', executeDelete);

  document.addEventListener('click', event => {
    if (!event.target.closest('.menu-wrap')) byId('exportDropdown').classList.add('hidden');
    const navigation = event.target.closest('[data-navigate]');
    if (navigation) {
      event.preventDefault();
      navigateTo(navigation.dataset.navigate);
    }
    const action = event.target.closest('[data-action]');
    if (!action) return;
    const id = action.dataset.id;
    switch (action.dataset.action) {
      case 'add-customer': openAddCustomer(); break;
      case 'due': openEntryModal(id, 'due'); break;
      case 'payment': openEntryModal(id, 'payment'); break;
      case 'profile': renderProfile(id); break;
      case 'edit':
        closeProfile();
        openEditCustomer(id);
        break;
      case 'delete': requestDelete(id); break;
      default: break;
    }
  });

  const depthCardSelector = '.stat-card, .customer-card, .panel';
  let activeDepthCard = null;
  const resetDepthCard = card => {
    if (!card) return;
    card.style.setProperty('--tilt-x', '0deg');
    card.style.setProperty('--tilt-y', '0deg');
  };

  document.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    const target = event.target instanceof Element ? event.target : null;
    let card = target && target.closest(depthCardSelector);
    if (!card && activeDepthCard) {
      const bounds = activeDepthCard.getBoundingClientRect();
      const margin = 12;
      if (event.clientX >= bounds.left - margin && event.clientX <= bounds.right + margin &&
          event.clientY >= bounds.top - margin && event.clientY <= bounds.bottom + margin) {
        card = activeDepthCard;
      }
    }
    if (activeDepthCard && activeDepthCard !== card) resetDepthCard(activeDepthCard);
    activeDepthCard = card;
    if (!card) return;

    const bounds = card.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    const y = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height));
    const tilt = card.matches('.stat-card') ? 12 : card.matches('.customer-card') ? 7 : 3;
    card.style.setProperty('--tilt-x', `${((0.5 - y) * tilt).toFixed(2)}deg`);
    card.style.setProperty('--tilt-y', `${((x - 0.5) * tilt).toFixed(2)}deg`);
    card.style.setProperty('--glow-x', `${(x * 100).toFixed(1)}%`);
    card.style.setProperty('--glow-y', `${(y * 100).toFixed(1)}%`);
  }, { passive: true });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    closeRecordModal();
    closeEntryModal();
    closeProfile();
    closeDeleteModal();
    byId('exportDropdown').classList.add('hidden');
  });
}
