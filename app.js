/**
 * MedLedger Pro — static, browser-first customer due manager.
 * GitHub Contents API syncs records; Google Drive is an optional backup destination.
 */
const STORAGE_KEY = 'bs_manager_config_v1';
const LOCAL_CACHE_KEY = 'bs_manager_records_cache_v1';
const THEME_KEY = 'medledger_theme_v1';
const SYNC_HISTORY_KEY = 'bs_manager_sync_history_v1';
const DEFAULT_DATA_REPOSITORY = 'balance-sheet-data';
const DEFAULT_DATA_PATH = 'data.json';

const state = {
  config: {
    owner: '',
    repo: DEFAULT_DATA_REPOSITORY,
    path: DEFAULT_DATA_PATH,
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
  customerSort: 'due',
  villageFilter: '',
  activeView: 'dashboard',
  chart: null,
  profileCharts: [],
  insightCharts: [],
  activeInsightKind: null,
  activeInsightTrigger: null,
  insightRenderFrame: null,
  entryModalReturnInsight: null,
  syncStatus: 'idle',
  syncHistory: [],
  lastSyncAt: '',
  settingsTab: 'general',
  selectedMedicalNotes: [],
  selectedPhoto: '',
  photoPreviewUrl: '',
  lastAddedCustomerId: null
};
const metricAnimationFrames = new WeakMap();
const defaultVillages = [
  'Belsanda', 'Brahmanigram', 'Buzrug Debagram', 'Chak Sihara',
  'Dakshin Debagram', 'Dhamua', 'Dhumar Pahar', 'Dohali Dangapara',
  'Ganeshbati Chak', 'Jogpur', 'Jotkamal', 'Megha', 'Rasbeluria',
  'Ratanpur', 'Seora', 'Telangal'
];

document.addEventListener('DOMContentLoaded', initialize);

function initialize() {
  registerAppServiceWorker();
  loadConfigFromStorage();
  loadLocalCache();
  loadSyncHistory();
  bindEvents();
  applySavedTheme();
  updateDashboardDate();
  renderAll();
  renderSettingsAccess();
  if (state.config.token) {
    fetchFromGitHub();
  } else {
    setSyncBadge('Local only', 'idle');
  }
  if (window.lucide) window.lucide.createIcons();
}

function registerAppServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext || location.protocol === 'file:') return;

  let hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      window.location.reload();
      return;
    }
    showAppUpdateNotice();
  });

  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then(registration => {
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed' && hadController) showAppUpdateNotice();
        });
      });
      return registration.update();
    })
    .catch(error => console.warn('Could not check for app updates:', error));
}

function showAppUpdateNotice() {
  const notice = byId('appUpdateNotice');
  if (!notice) return;
  notice.classList.remove('hidden');
  refreshIcons();
}

function loadConfigFromStorage() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && typeof saved === 'object') state.config = { ...state.config, ...saved };
    if (!state.config.repo) state.config.repo = DEFAULT_DATA_REPOSITORY;
    if (!state.config.path) state.config.path = DEFAULT_DATA_PATH;
  } catch (error) {
    console.warn('Could not parse saved settings:', error);
    showToast('Saved settings could not be read. You can enter them again in Settings.', 'error');
  }
}

function saveConfigToStorage() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.config));
}

function loadSyncHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(SYNC_HISTORY_KEY) || '[]');
    state.syncHistory = Array.isArray(saved)
      ? saved.filter(item => item && typeof item.at === 'string' && typeof item.message === 'string').slice(0, 8)
      : [];
    state.lastSyncAt = state.syncHistory.find(item => item.status === 'success')?.at || '';
  } catch (error) {
    console.warn('Could not read sync history:', error);
    state.syncHistory = [];
    state.lastSyncAt = '';
  }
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
  const medicalVisits = Array.isArray(record.medicalVisits)
    ? record.medicalVisits.filter(isValidMedicalVisit).map(visit => {
      const amount = Number(visit.amount);
      const concerns = normalizeMedicalConcerns(visit.concerns);
      const normalizedConcerns = concerns.length ? concerns : normalizeMedicalConcerns(visit.reason);
      return {
        id: String(visit.id || generateId()),
        visitedAt: new Date(visit.visitedAt).toISOString(),
        recordedAt: visit.recordedAt || visit.visitedAt,
        reason: String(visit.reason || normalizedConcerns.join(', ')).trim(),
        concerns: normalizedConcerns,
        medicine: String(visit.medicine || '').trim(),
        note: String(visit.note || '').trim(),
        amount: Number.isFinite(amount) ? Math.max(0, amount) : 0,
        amountHandling: ['due', 'paid', 'record_only'].includes(visit.amountHandling)
          ? visit.amountHandling
          : 'record_only'
      };
    })
    : [];
  return {
    ...record,
    id: String(record.id || generateId()),
    name: String(record.name || 'Unnamed customer'),
    village: String(record.village || ''),
    mobile: String(record.mobile || ''),
    note: String(record.note || ''),
    medicalNotes: normalizeMedicalConcerns(record.medicalNotes),
    photo: typeof record.photo === 'string' ? record.photo : '',
    total,
    paid,
    remaining,
    status,
    createdAt: record.createdAt || record.updatedAt || new Date().toISOString(),
    updatedAt: record.updatedAt || record.createdAt || new Date().toISOString(),
    dueSince: record.dueSince || (remaining > 0 ? record.createdAt || record.updatedAt || new Date().toISOString() : null),
    transactions: Array.isArray(record.transactions) ? record.transactions.filter(isValidTransaction) : [],
    medicalVisits
  };
}

function isValidTransaction(transaction) {
  return transaction && (transaction.type === 'due' || transaction.type === 'payment') &&
    Number.isFinite(Number(transaction.amount)) && Number(transaction.amount) > 0;
}

function isValidMedicalVisit(visit) {
  return visit && typeof visit === 'object' &&
    Number.isFinite(new Date(visit.visitedAt).getTime()) &&
    (normalizeMedicalConcerns(visit.concerns).length > 0 || String(visit.reason || '').trim().length > 0);
}

function normalizeMedicalConcerns(value) {
  const entries = Array.isArray(value) ? value : String(value || '').split(/[,;\n|]/);
  const unique = new Map();
  entries.forEach(entry => {
    const concern = String(entry || '').trim();
    const key = concern.toLocaleLowerCase();
    if (concern && !unique.has(key)) unique.set(key, concern);
  });
  return Array.from(unique.values());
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
  const days = Math.max(0, calendarDaysBetween(value));
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return formatDate(value, { day: 'numeric', month: 'short' });
}

function calendarDaysBetween(value, laterDate) {
  const earlierDate = new Date(value);
  const later = laterDate || new Date();
  if (!Number.isFinite(earlierDate.getTime())) return 0;
  const earlierDay = Date.UTC(earlierDate.getFullYear(), earlierDate.getMonth(), earlierDate.getDate());
  const laterDay = Date.UTC(later.getFullYear(), later.getMonth(), later.getDate());
  return Math.floor((laterDay - earlierDay) / 86400000);
}

function daysPending(record) {
  if (record.remaining <= 0 || !record.dueSince) return 0;
  return Math.max(0, calendarDaysBetween(record.dueSince));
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
  state.syncStatus = status;
  updateSettingsDashboard();
  updateCustomerSuccessStatus();
}

function updateSettingsDashboard() {
  const dashboard = byId('settingsDashboard');
  if (!dashboard) return;
  const connected = Boolean(state.config.token && state.config.owner && state.config.repo);
  const syncLabel = byId('syncLabel').textContent;
  const cachedBytes = new Blob([JSON.stringify(state.records)]).size;
  const syncedText = state.lastSyncAt
    ? `${formatDate(state.lastSyncAt)} · ${new Date(state.lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : 'Not synced yet';

  byId('settingsRepoName').textContent = `${state.config.owner}/${state.config.repo}`;
  byId('settingsCustomerCount').textContent = String(state.records.length);
  byId('settingsLocalCustomerCount').textContent = String(state.records.length);
  byId('settingsStorageSize').textContent = cachedBytes < 1024
    ? `${cachedBytes} B`
    : `${(cachedBytes / 1024).toFixed(1)} KB`;
  byId('settingsAccountLastSync').textContent = state.lastSyncAt ? relativeDate(state.lastSyncAt) : 'Not synced yet';
  byId('settingsLastSync').textContent = syncedText;
  byId('settingsLastSyncDate').textContent = state.lastSyncAt
    ? `Completed ${relativeDate(state.lastSyncAt).toLowerCase()}`
    : 'Your sync time will appear here.';
  byId('settingsAutoSyncStatus').textContent = connected ? 'On' : 'Off';
  byId('settingsSyncState').textContent = state.syncStatus === 'busy'
    ? (syncLabel || 'Syncing…')
    : state.syncStatus === 'error'
      ? 'Connection needs attention'
      : state.hasUnsaved
        ? 'Changes waiting to sync'
        : state.lastSyncAt
          ? 'Everything is up to date'
          : 'Ready to sync';
  byId('settingsSyncDescription').textContent = state.syncStatus === 'busy'
    ? 'Securely updating your private customer records.'
    : state.syncStatus === 'error'
      ? 'Check your connection or credentials, then try again.'
      : state.hasUnsaved
        ? 'Your latest changes are saved on this device and waiting to sync.'
        : 'Customer changes automatically sync after you save them.';

  const progress = byId('settingsSyncProgressBar');
  progress.classList.toggle('is-active', state.syncStatus === 'busy');
  progress.classList.toggle('is-complete', state.syncStatus === 'ok');
  const health = byId('settingsHealth');
  health.classList.toggle('is-working', state.syncStatus === 'busy');
  health.classList.toggle('is-attention', state.syncStatus === 'error');
  health.classList.toggle('is-healthy', state.syncStatus !== 'busy' && state.syncStatus !== 'error');
  byId('settingsHealthLabel').textContent = state.syncStatus === 'busy'
    ? 'Syncing securely'
    : state.syncStatus === 'error'
      ? 'Check connection'
      : 'Healthy';

  const avatar = byId('settingsAvatar');
  const avatarUrl = `https://github.com/${encodeURIComponent(state.config.owner)}.png?size=96`;
  if (connected && avatar.dataset.avatarUrl !== avatarUrl) {
    avatar.dataset.avatarUrl = avatarUrl;
    avatar.hidden = false;
    avatar.src = avatarUrl;
  } else if (!connected) {
    avatar.hidden = true;
    avatar.removeAttribute('src');
    delete avatar.dataset.avatarUrl;
  }
  avatar.onerror = () => { avatar.hidden = true; };

  const history = byId('settingsSyncHistory');
  history.innerHTML = state.syncHistory.length
    ? state.syncHistory.slice(0, 5).map(item => `
      <li class="settings-history-item ${escapeHtml(item.status)}">
        <span class="settings-history-icon"><i data-lucide="${item.status === 'success' ? 'circle-check' : item.status === 'error' ? 'circle-alert' : 'plug-zap'}"></i></span>
        <span class="settings-history-copy"><strong>${escapeHtml(item.message)}</strong><small>${escapeHtml(formatDate(item.at, { day: 'numeric', month: 'short' }))} · ${escapeHtml(new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</small></span>
      </li>`).join('')
    : '<li class="settings-history-empty">Your recent syncs will appear here.</li>';
  refreshIcons();
}

function renderSettingsAccess() {
  const connected = Boolean(state.config.token && state.config.owner && state.config.repo);
  byId('settingsLogin').classList.toggle('hidden', connected);
  byId('settingsDashboard').classList.toggle('hidden', !connected);
  byId('storageTargetNotice').classList.toggle('hidden', !connected || state.config.repo === DEFAULT_DATA_REPOSITORY);
  populateSettingsForm();
  byId('connectToken').value = '';
  if (!connected) {
    byId('connectUser').value = state.config.owner || '';
  }
  updateSettingsDashboard();
  showSettingsTab(state.settingsTab);
}

function recordSyncEvent(status, message) {
  const event = { status, message, at: new Date().toISOString() };
  state.syncHistory.unshift(event);
  state.syncHistory = state.syncHistory.slice(0, 8);
  if (status === 'success') state.lastSyncAt = event.at;
  try {
    localStorage.setItem(SYNC_HISTORY_KEY, JSON.stringify(state.syncHistory));
  } catch (error) {
    console.warn('Could not save sync history:', error);
  }
  updateSettingsDashboard();
  if (state.activeView === 'dashboard') {
    renderShopHealth(state.records.filter(record => record.remaining > 0), state.records.reduce((sum, record) => sum + record.remaining, 0));
    refreshIcons();
  }
}

function setUnsaved(value) {
  state.hasUnsaved = value;
  byId('unsavedBanner').classList.toggle('hidden', !value);
  updateCustomerSuccessStatus();
  refreshIcons();
}

function setRecordsAndSave() {
  saveLocalCache();
  state.revision += 1;
  setUnsaved(true);
  renderAll();
  scheduleAutoSync();
}

function getGitHubApiUrl(config) {
  const { owner, repo, path } = config || state.config;
  const cleanPath = path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanPath}`;
}

function parseRepositoryInput(value) {
  const parts = value.trim().split('/');
  if ((parts.length !== 1 && parts.length !== 2)
    || !/^[A-Za-z0-9-]+$/.test(parts[0])
    || (parts.length === 2 && !/^[A-Za-z0-9._-]+$/.test(parts[1]))) {
    throw new Error('Check the User details and try again.');
  }
  return { owner: parts[0], repo: parts[1] || DEFAULT_DATA_REPOSITORY };
}

async function verifyPrivateGitHubRepository(owner, repo, token) {
  const response = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
    headers: githubHeaders(token)
  });
  const repository = await readGitHubResponse(response, 'Could not connect to your account.');
  if (repository.private !== true) {
    throw new Error('This account is not private. Please choose a private account to protect your customer records.');
  }
  return repository;
}

async function connectToGitHub(event) {
  event.preventDefault();
  const form = byId('connectForm');
  if (!form.reportValidity()) return;
  const feedback = byId('connectFeedback');
  const button = byId('connectSubmitBtn');
  const token = byId('connectToken').value.trim();
  const previous = state.config;
  const previousFileSha = state.fileSha;
  button.disabled = true;
  feedback.classList.add('hidden');
  feedback.textContent = '';
  setSyncBadge('Connecting…', 'busy');
  try {
    const repository = parseRepositoryInput(byId('connectUser').value);
    await verifyPrivateGitHubRepository(repository.owner, repository.repo, token);
    state.config = {
      ...state.config,
      ...repository,
      path: state.config.path || DEFAULT_DATA_PATH,
      token
    };
    state.fileSha = null;
    saveConfigToStorage();
    state.settingsTab = 'general';
    renderSettingsAccess();
    setSyncBadge('Connected', 'ok');
    showToast('Your secure account is connected.', 'success');
    await fetchFromGitHub();
  } catch (error) {
    console.error(error);
    state.config = previous;
    state.fileSha = previousFileSha;
    feedback.textContent = error.message;
    feedback.classList.remove('hidden');
    setSyncBadge('Connection failed', 'error');
  } finally {
    button.disabled = false;
  }
}

async function fetchFromGitHub() {
  if (!state.config.token) {
    setSyncBadge('Local only', 'idle');
    showToast('Connect your account in Settings to sync across devices.', 'info');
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
        recordSyncEvent('error', 'Your secure data file is missing; on-device records are safe.');
        showToast('No data file exists at this path. Your on-device records are safe; sync to create it.', 'error');
      } else {
        setUnsaved(false);
        renderAll();
        setSyncBadge('Ready to sync', 'idle');
        recordSyncEvent('connected', 'Secure storage is ready; the data file has not been created yet.');
        showToast('Your secure account is connected. Sync once to save your customer data.');
      }
      return;
    }

    const data = await readGitHubResponse(response, 'Could not load customer data.');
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
    recordSyncEvent('success', 'Customer data loaded from secure storage.');
    renderAll();
    showToast('Your customer list is up to date.');
  } catch (error) {
    console.error(error);
    setSyncBadge('Sync issue', 'error');
    recordSyncEvent('error', `Could not load customer data: ${error.message}`);
    showToast(`Could not load customer data: ${error.message}`, 'error');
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
    showToast('Connect your account in Settings before syncing.', 'error');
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
    const result = await readGitHubResponse(response, 'Could not save customer data.');
    state.fileSha = result.content && result.content.sha ? result.content.sha : state.fileSha;
    const syncedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (revision === state.revision) {
      setUnsaved(false);
      setSyncBadge(`${automatic ? 'Auto-synced' : 'Synced'} ${syncedAt}`, 'ok');
      recordSyncEvent('success', automatic ? 'Customer changes saved automatically.' : 'Customer data saved to secure storage.');
      if (!automatic) showToast('Your customer data has been saved to secure storage.', 'success');
    } else {
      setUnsaved(true);
      setSyncBadge('Syncing latest…', 'busy');
      state.syncRequested = true;
    }
  } catch (error) {
    console.error(error);
    setSyncBadge('Sync failed', 'error');
    recordSyncEvent('error', `Sync failed: ${error.message}`);
    showToast(`Could not sync: ${error.message}`, 'error');
    state.syncRequested = false;
  }
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token || state.config.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}

async function readGitHubResponse(response, fallback) {
  let body = {};
  try {
    body = await response.json();
  } catch (error) {
    if (response.ok) throw new Error('Could not read the response. Please try again.');
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 404) {
      throw new Error('Could not verify those details. Check your User and Access token.');
    }
    if (response.status === 403) {
      throw new Error('Access was denied. Check your Access token and try again.');
    }
    throw new Error(`${fallback} Please try again.`);
  }
  return body;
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
    medicalNotes: normalizeMedicalConcerns(details.medicalNotes),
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
  return customer;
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
  record.medicalNotes = normalizeMedicalConcerns(details.medicalNotes);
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
  state.entryModalReturnInsight = null;
  const insightModal = byId('statInsightModal');
  if (!insightModal.classList.contains('hidden')) {
    const customerSelect = byId('insightCustomerSelect');
    state.entryModalReturnInsight = {
      kind: state.activeInsightKind,
      trigger: state.activeInsightTrigger,
      selectedCustomerId: customerSelect ? customerSelect.value : null
    };
    closeStatInsight();
  }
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
  const returnInsight = state.entryModalReturnInsight;
  state.entryModalReturnInsight = null;
  if (returnInsight && returnInsight.kind) {
    openStatInsight(returnInsight.kind, returnInsight.trigger, returnInsight.selectedCustomerId);
  }
}

function localDateInputValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function updateVisitHandlingPicker(value) {
  const states = {
    '': ['Choose one', 'Choose how this visit was handled'],
    due: ['Customer due', 'Add amount to the outstanding balance'],
    paid: ['Customer paid', 'Payment received at this visit'],
    record_only: ['No charge / history only', 'Save visit without changing balance']
  };
  const [title, description] = states[value] || states[''];
  const trigger = byId('visitAmountHandlingButton');
  byId('visitAmountHandling').value = states[value] ? value : '';
  byId('visitAmountHandlingValue').textContent = title;
  trigger.querySelector('.visit-handling-copy small').textContent = description;
  trigger.dataset.state = value || 'empty';
  byId('visitAmountHandlingOptions').querySelectorAll('[data-amount-option]').forEach(option => {
    option.setAttribute('aria-selected', String(option.dataset.amountOption === value));
  });
}

function positionVisitHandlingOptions() {
  const trigger = byId('visitAmountHandlingButton');
  const options = byId('visitAmountHandlingOptions');
  const bounds = trigger.getBoundingClientRect();
  const margin = 12;
  const gap = 8;
  const spaceAbove = bounds.top - margin - gap;
  const spaceBelow = window.innerHeight - bounds.bottom - margin - gap;
  const openAbove = spaceBelow < Math.min(options.scrollHeight, 210) && spaceAbove > spaceBelow;
  const availableSpace = openAbove ? spaceAbove : spaceBelow;
  const maxHeight = Math.max(120, Math.min(260, availableSpace));
  const height = Math.min(options.scrollHeight, maxHeight);
  const width = Math.min(bounds.width, window.innerWidth - margin * 2);
  const left = Math.max(margin, Math.min(bounds.left, window.innerWidth - width - margin));
  const top = openAbove ? bounds.top - height - gap : bounds.bottom + gap;

  options.style.left = `${left}px`;
  options.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin))}px`;
  options.style.width = `${width}px`;
  options.style.maxHeight = `${maxHeight}px`;
}

function closeVisitHandlingPicker(restoreFocus) {
  const options = byId('visitAmountHandlingOptions');
  const trigger = byId('visitAmountHandlingButton');
  options.classList.add('hidden');
  trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus) trigger.focus();
}

function openVisitHandlingPicker() {
  const trigger = byId('visitAmountHandlingButton');
  const options = byId('visitAmountHandlingOptions');
  document.body.appendChild(options);
  options.classList.remove('hidden');
  trigger.setAttribute('aria-expanded', 'true');
  positionVisitHandlingOptions();
  const activeOption = options.querySelector('[aria-selected="true"]') || options.querySelector('[data-amount-option]');
  activeOption.focus();
}

function chooseVisitHandling(value) {
  if (!byId('visitAmountHandlingOptions').querySelector(`[data-amount-option="${value}"]`)) return;
  updateVisitHandlingPicker(value);
  closeVisitHandlingPicker(true);
}

function openVisitModal(id) {
  const record = state.records.find(item => item.id === id);
  if (!record) return;
  const today = localDateInputValue(new Date());
  byId('visitForm').reset();
  updateVisitHandlingPicker('');
  byId('visitForm').querySelectorAll('[data-visit-concern]').forEach(button => button.setAttribute('aria-pressed', 'false'));
  byId('visitRecordId').value = record.id;
  byId('visitDate').value = today;
  byId('visitDate').max = today;
  byId('visitCustomerName').textContent = `${record.name}${record.village ? ` · ${record.village}` : ''}`;
  byId('visitModal').classList.remove('hidden');
  refreshIcons();
  byId('visitForm').querySelector('[data-visit-concern]').focus();
}

function closeVisitModal() {
  closeVisitHandlingPicker(false);
  byId('visitModal').classList.add('hidden');
}

function recordMedicalVisit(id, fields) {
  const record = state.records.find(item => item.id === id);
  if (!record) throw new Error('Customer not found.');
  const concerns = normalizeMedicalConcerns([
    ...normalizeMedicalConcerns(fields.concerns),
    ...normalizeMedicalConcerns(fields.reason)
  ]);
  const reason = concerns.join(', ');
  const medicine = String(fields.medicine || '').trim();
  const note = String(fields.note || '').trim();
  const amount = fields.amount === '' ? 0 : Number(fields.amount);
  const amountHandling = fields.amountHandling;
  const visitDateParts = String(fields.date || '').split('-').map(Number);
  const visitDate = visitDateParts.length === 3
    ? new Date(visitDateParts[0], visitDateParts[1] - 1, visitDateParts[2], 12)
    : null;
  const validVisitDate = visitDate && Number.isFinite(visitDate.getTime()) &&
    visitDate.getFullYear() === visitDateParts[0] &&
    visitDate.getMonth() === visitDateParts[1] - 1 &&
    visitDate.getDate() === visitDateParts[2];
  const visitedAt = validVisitDate ? visitDate.toISOString() : '';
  if (!concerns.length) throw new Error('Select at least one health concern or add another concern.');
  if (!visitedAt || !Number.isFinite(new Date(visitedAt).getTime())) throw new Error('Choose a valid visit date.');
  if (fields.date > localDateInputValue(new Date())) throw new Error('Visit date cannot be in the future.');
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Enter a valid visit amount.');
  if (!['due', 'paid', 'record_only'].includes(amountHandling)) throw new Error('Choose how the visit amount was handled.');
  if (amount === 0 && amountHandling !== 'record_only') {
    throw new Error('Enter an amount or choose “No charge / history only”.');
  }

  const now = new Date().toISOString();
  const visit = {
    id: generateId(),
    visitedAt,
    recordedAt: now,
    reason,
    concerns,
    medicine,
    note,
    amount,
    amountHandling
  };
  if (!Array.isArray(record.medicalVisits)) record.medicalVisits = [];
  record.medicalVisits.unshift(visit);

  if (amount > 0 && amountHandling !== 'record_only') {
    const transactionNote = `Visit: ${reason}${medicine ? ` · ${medicine}` : ''}`;
    const dueTransaction = { id: generateId(), type: 'due', amount, note: transactionNote, createdAt: visitedAt };
    record.total = Number((record.total + amount).toFixed(2));
    if (amountHandling === 'due') {
      if (record.remaining === 0) record.dueSince = visitedAt;
      record.transactions.unshift(dueTransaction);
    } else {
      const paymentTransaction = { id: generateId(), type: 'payment', amount, note: `Paid at visit · ${reason}`, createdAt: visitedAt };
      record.paid = Number((record.paid + amount).toFixed(2));
      record.transactions.unshift(dueTransaction, paymentTransaction);
    }
    const totals = computeRecordFields(record.total, record.paid);
    record.remaining = totals.remaining;
    record.status = totals.status;
    if (record.remaining === 0) record.dueSince = null;
  }

  record.updatedAt = now;
  setRecordsAndSave();
  showToast(`Visit saved for ${record.name}.`, 'success');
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
  byId('recordModalTitle').textContent = 'New Customer Profile';
  byId('saveCustomerBtn').innerHTML = '<i data-lucide="check"></i><span>Save customer</span>';
  byId('editRecordId').value = '';
  byId('fieldName').value = '';
  byId('fieldVillage').value = '';
  byId('fieldVillage').dataset.selectedVillage = '';
  byId('fieldMobile').value = '';
  byId('fieldMobile').setCustomValidity('');
  byId('fieldNote').value = '';
  byId('fieldNote').dataset.manualText = '';
  byId('fieldTotal').value = '0';
  byId('fieldPaid').value = '0';
  byId('fieldPhoto').value = '';
  byId('fieldCameraPhoto').value = '';
  if (state.photoPreviewUrl) URL.revokeObjectURL(state.photoPreviewUrl);
  state.photoPreviewUrl = '';
  byId('newVillage').value = '';
  byId('newVillage').required = false;
  byId('newVillageWrap').classList.add('hidden');
  byId('fieldMobile').setCustomValidity('');
  state.selectedMedicalNotes = [];
  state.selectedPhoto = '';
  clearPhotoPreview();
  renderVillageOptions();
  updateMedicalNoteChips();
  updateVillageValidity();
  updateRecordPreview();
  byId('recordModal').classList.remove('hidden');
  document.body.classList.add('customer-form-open');
  refreshIcons();
  byId('fieldName').focus();
}

function openEditCustomer(id) {
  const record = state.records.find(item => item.id === id);
  if (!record) return;
  byId('recordModalTitle').textContent = 'Edit customer';
  byId('saveCustomerBtn').innerHTML = '<i data-lucide="check"></i><span>Save changes</span>';
  byId('editRecordId').value = record.id;
  byId('fieldName').value = record.name;
  byId('fieldVillage').value = record.village;
  byId('fieldVillage').dataset.selectedVillage = record.village;
  byId('fieldMobile').value = record.mobile;
  byId('fieldNote').value = record.note;
  byId('fieldNote').dataset.manualText = record.note;
  byId('fieldTotal').value = record.remaining;
  byId('fieldPaid').value = record.paid;
  byId('fieldPhoto').value = '';
  byId('fieldCameraPhoto').value = '';
  byId('newVillage').value = '';
  byId('newVillage').required = false;
  byId('newVillageWrap').classList.add('hidden');
  state.selectedMedicalNotes = normalizeMedicalConcerns(record.medicalNotes);
  state.selectedPhoto = record.photo || '';
  setPhotoPreview(state.selectedPhoto, state.selectedPhoto ? 'Current profile photo' : '');
  renderVillageOptions();
  updateMedicalNotes();
  updateMedicalNoteChips();
  updateVillageValidity();
  updateRecordPreview();
  byId('recordModal').classList.remove('hidden');
  document.body.classList.add('customer-form-open');
  refreshIcons();
}

function closeRecordModal() {
  byId('recordModal').classList.add('hidden');
  document.body.classList.remove('customer-form-open');
  if (state.photoPreviewUrl) URL.revokeObjectURL(state.photoPreviewUrl);
  state.photoPreviewUrl = '';
}

function closeCustomerSuccess() {
  byId('customerSuccessModal').classList.add('hidden');
  document.body.classList.remove('customer-form-open');
}

function renderVillageOptions(query) {
  const input = byId('fieldVillage');
  const list = byId('villageOptions');
  const search = String(query == null ? '' : query).trim().toLocaleLowerCase();
  const current = input.dataset.selectedVillage || '';
  const villages = [...defaultVillages];
  if (current && current !== 'Other' && !villages.some(village => village.toLocaleLowerCase() === current.toLocaleLowerCase())) {
    villages.push(current);
  }
  const options = villages.filter(village => village.toLocaleLowerCase().includes(search));
  const otherOption = 'other'.includes(search)
    ? `<button class="village-option village-option-other" type="button" role="option" aria-label="Other — add a village or city" aria-selected="${current === 'Other'}" data-village-option="Other">
        <span class="village-option-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12Z" stroke="currentColor" stroke-width="1.8"/><path d="M12 6.5v5M9.5 9h5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span>
        <span class="village-option-copy"><strong>Other</strong><small>Add a village or city not listed</small></span>
        <svg class="village-option-arrow" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m9 18 6-6-6-6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>`
    : '';
  const villageOptions = options.map(village =>
    `<button class="village-option" type="button" role="option" aria-selected="${village === current}" data-village-option="${escapeHtml(village)}"><span class="village-option-pin" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="10" r="2.2" stroke="currentColor" stroke-width="1.7"/></svg></span><span>${escapeHtml(village)}</span></button>`
  ).join('');
  list.innerHTML = `${otherOption}${villageOptions}` || '<span class="village-no-results">No matching village. Choose Other to add a new one.</span>';
  list.scrollTop = 0;
}

function updateVillageValidity() {
  const input = byId('fieldVillage');
  const selected = input.dataset.selectedVillage || '';
  const isOther = selected === 'Other';
  byId('newVillageWrap').classList.toggle('hidden', !isOther);
  byId('newVillage').required = isOther;
  input.setCustomValidity(selected && input.value === selected ? '' : 'Choose a village from the list, or select Other.');
  byId('newVillage').setCustomValidity(!isOther || byId('newVillage').value.trim() ? '' : 'Enter the new village name.');
}

function selectVillage(value) {
  const input = byId('fieldVillage');
  input.value = value;
  input.dataset.selectedVillage = value;
  input.setAttribute('aria-expanded', 'false');
  byId('villageOptions').classList.add('hidden');
  if (value === 'Other') {
    byId('newVillage').value = '';
    byId('newVillage').setCustomValidity('Enter the new village name.');
    window.setTimeout(() => byId('newVillage').focus(), 0);
  }
  updateVillageValidity();
}

function updateMedicalNoteChips() {
  document.querySelectorAll('[data-note-chip]').forEach(button => {
    const selected = state.selectedMedicalNotes.includes(button.dataset.noteChip);
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

function updateMedicalNotes() {
  const field = byId('fieldNote');
  const manual = field.dataset.manualText || '';
  const selected = state.selectedMedicalNotes.join(' · ');
  field.value = [manual, selected].filter(Boolean).join(manual && selected ? ' · ' : '');
}

function clearPhotoPreview() {
  if (state.photoPreviewUrl) URL.revokeObjectURL(state.photoPreviewUrl);
  state.photoPreviewUrl = '';
  setPhotoPreview('', '');
}

function setPhotoPreview(source, label) {
  const image = byId('customerPhotoPreview');
  const placeholder = byId('customerPhotoPlaceholder');
  const hasPhoto = Boolean(source);
  image.hidden = !hasPhoto;
  image.src = hasPhoto ? source : '';
  placeholder.classList.toggle('hidden', hasPhoto);
  byId('customerPhotoName').textContent = label || (hasPhoto ? 'Photo selected' : 'No photo selected');
}

function selectCustomerPhoto(file, sourceInput) {
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    showToast('Choose an image file for the customer photo.', 'error');
    sourceInput.value = '';
    return;
  }
  const otherInput = sourceInput.id === 'fieldPhoto' ? byId('fieldCameraPhoto') : byId('fieldPhoto');
  otherInput.value = '';
  if (state.photoPreviewUrl) URL.revokeObjectURL(state.photoPreviewUrl);
  state.photoPreviewUrl = URL.createObjectURL(file);
  state.selectedPhoto = '';
  setPhotoPreview(state.photoPreviewUrl, file.name);
}

function showCustomerSuccess(record) {
  state.lastAddedCustomerId = record.id;
  const avatar = byId('successCustomerAvatar');
  avatar.innerHTML = record.photo
    ? `<img src="${escapeHtml(record.photo)}" alt="">`
    : `<span>${escapeHtml(record.name.trim().charAt(0).toLocaleUpperCase() || '?')}</span>`;
  byId('successCustomerName').textContent = record.name;
  byId('successCustomerVillage').textContent = record.village;
  byId('successCustomerDue').textContent = formatCurrency(record.remaining);
  byId('customerSuccessModal').classList.remove('hidden');
  document.body.classList.add('customer-form-open');
  updateCustomerSuccessStatus();
  refreshIcons();
}

function updateCustomerSuccessStatus() {
  const status = byId('customerSaveStatus');
  if (!status) return;
  const connected = Boolean(state.config.owner && state.config.repo && state.config.token);
  let message;
  let stateClass;
  if (!connected) {
    message = 'Saved on this device only. Connect the private balance-sheet-data repository in Settings to use it elsewhere.';
    stateClass = 'is-local';
  } else if (state.syncStatus === 'error') {
    message = 'Not synced yet. Check GitHub access in Settings; this copy is safe on this device.';
    stateClass = 'is-error';
  } else if (state.hasUnsaved || state.syncStatus === 'busy') {
    message = 'Saved here. Syncing to your private GitHub repository…';
    stateClass = 'is-pending';
  } else if (state.syncStatus === 'ok') {
    message = 'Synced to private GitHub storage. Connect the same repository on other devices to see this customer.';
    stateClass = 'is-synced';
  } else {
    message = 'Saved on this device. Sync will start shortly.';
    stateClass = 'is-pending';
  }
  status.textContent = message;
  status.className = `customer-save-status ${stateClass}`;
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
  const phoneDigits = String(record.mobile || '').replace(/\D/g, '');
  const phoneInput = String(record.mobile || '').trim().replace(/[^\d+]/g, '');
  const callNumber = phoneInput.startsWith('+') ? `+${phoneDigits}` : phoneDigits;
  const customerName = escapeHtml(record.name);
  const mobile = phoneDigits
    ? `<div class="customer-contact"><span class="customer-contact-number"><i data-lucide="phone"></i><span>${escapeHtml(record.mobile)}</span></span><div class="customer-contact-actions" role="group" aria-label="Contact ${customerName}"><a class="customer-contact-button customer-contact-call" href="tel:${escapeHtml(callNumber)}" aria-label="Call ${customerName}"><i data-lucide="phone"></i><span>Call</span></a><button class="customer-contact-button customer-contact-whatsapp" type="button" data-action="reminder" data-id="${escapeHtml(record.id)}" aria-label="Open WhatsApp reminder for ${customerName}"><i data-lucide="message-circle"></i><span>WhatsApp</span></button></div></div>`
    : '<span class="customer-phone-missing"><i data-lucide="phone-off"></i>Phone not added</span>';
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
    (!state.villageFilter || record.village.trim() === state.villageFilter) &&
    matchesSearch(record, query)
  ).sort((a, b) => {
    if (state.customerSort === 'az') return a.name.localeCompare(b.name);
    if (state.customerSort === 'recent') {
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime() || a.name.localeCompare(b.name);
    }
    return b.remaining - a.remaining || a.name.localeCompare(b.name);
  });
}

function renderVillageFilter() {
  const select = byId('villageFilterSelect');
  const villages = Array.from(new Set(state.records.map(record => record.village.trim()).filter(Boolean)))
    .sort((a, b) => a.localeCompare(b));
  if (!villages.includes(state.villageFilter)) state.villageFilter = '';
  select.innerHTML = `<option value="all">All villages</option>${villages.map((village, index) =>
    `<option value="${index}" data-village="${escapeHtml(village)}">${escapeHtml(village)}</option>`
  ).join('')}`;
  select.value = state.villageFilter ? String(villages.indexOf(state.villageFilter)) : 'all';
}

function renderCustomers() {
  renderVillageFilter();
  byId('customerSortSelect').value = state.customerSort;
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
  ).filter(isValidTransaction).sort(compareTransactionsNewestFirst);
}

function transactionTimestamp(transaction) {
  const timestamp = new Date(transaction && transaction.createdAt).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function compareTransactionsNewestFirst(a, b) {
  const first = transactionTimestamp(a);
  const second = transactionTimestamp(b);
  if (first === second) return 0;
  if (first === null) return 1;
  if (second === null) return -1;
  return second - first;
}

function latestPayment(record) {
  return (record.transactions || [])
    .filter(transaction => isValidTransaction(transaction) && transaction.type === 'payment')
    .sort(compareTransactionsNewestFirst)[0] || null;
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
  renderShopHealth(owing, totalDue);

  const preview = owing.slice().sort((a, b) => b.remaining - a.remaining).slice(0, 4);
  byId('dashboardCustomers').innerHTML = preview.length
    ? preview.map(record => `<div class="mini-customer" data-action="profile" data-id="${escapeHtml(record.id)}">${avatarMarkup(record, true)}<div class="mini-info"><strong>${escapeHtml(record.name)}</strong><small>${escapeHtml(record.village || 'Village not added')} · ${escapeHtml(relativeDate(record.updatedAt))}</small></div><span class="mini-balance">₹${formatCurrency(record.remaining)}</span></div>`).join('')
    : `<div class="empty-state"><span class="empty-icon"><i data-lucide="sparkles"></i></span><h3>All caught up</h3><p>Customers with a balance will appear here.</p></div>`;

  renderSpotlight(owing);
  byId('activityFeed').innerHTML = activityFeedMarkup(5);
  byId('activityPageFeed').innerHTML = activityFeedMarkup();
  refreshIcons();
}

function renderShopHealth(owing, totalDue) {
  const totalCharged = state.records.reduce((sum, record) => sum + record.total, 0);
  const totalPaid = state.records.reduce((sum, record) => sum + record.paid, 0);
  const collectionRate = totalCharged > 0 ? Math.round(totalPaid / totalCharged * 100) : null;
  const needsFollowUp = owing.some(record => daysPending(record) >= 30);
  const status = needsFollowUp ? 'Needs attention' : owing.length ? 'On track' : 'Excellent';
  const statusIcon = needsFollowUp ? 'circle-alert' : owing.length ? 'clock-3' : 'circle-check';
  const message = needsFollowUp
    ? 'Some balances have been waiting for 30 days or more.'
    : owing.length
      ? `${owing.length} ${owing.length === 1 ? 'customer has' : 'customers have'} a balance to follow up.`
      : 'No outstanding customer balances.';

  byId('shopHealthMessage').textContent = totalDue > 0 ? message : 'Your customer balances are all up to date.';
  byId('shopHealthRate').textContent = collectionRate === null ? '—' : `${collectionRate}%`;
  byId('shopHealthFollowUps').textContent = String(owing.length);
  byId('shopHealthLastSync').textContent = dashboardSyncLabel();

  const statusPill = byId('shopHealthStatus');
  statusPill.classList.toggle('is-attention', needsFollowUp);
  statusPill.classList.toggle('is-on-track', !needsFollowUp && owing.length > 0);
  statusPill.innerHTML = `<i data-lucide="${statusIcon}"></i><span>${status}</span>`;
}

function dashboardSyncLabel() {
  if (!state.config.token) return 'On this device';
  if (!state.lastSyncAt) return 'Not synced yet';

  const syncedAt = new Date(state.lastSyncAt).getTime();
  if (!Number.isFinite(syncedAt)) return 'Not available';
  const elapsedMinutes = Math.floor(Math.max(0, Date.now() - syncedAt) / 60000);
  if (elapsedMinutes < 1) return 'Just now';
  if (elapsedMinutes < 60) return `${elapsedMinutes} min ago`;
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `${elapsedHours} hr ago`;
  return relativeDate(state.lastSyncAt);
}

function renderSpotlight(owing) {
  const panel = byId('spotlightPanel');
  if (!owing.length) {
    panel.classList.add('hidden');
    return;
  }

  const record = owing.slice().sort((a, b) =>
    daysPending(b) - daysPending(a) || b.remaining - a.remaining || a.name.localeCompare(b.name)
  )[0];
  const phone = String(record.mobile || '').replace(/[^\d+]/g, '');
  const pending = daysPending(record);
  byId('spotlightContent').innerHTML = `
    <div class="spotlight-customer">
      ${avatarMarkup(record, false)}
      <div class="spotlight-identity"><h3>${escapeHtml(record.name)}</h3><p>${escapeHtml(record.village || 'Village not added')}${phone ? ` · ${escapeHtml(record.mobile)}` : ''}</p></div>
      <div class="spotlight-balance"><small>Outstanding</small><strong>₹${formatCurrency(record.remaining)}</strong></div>
      <div class="spotlight-pending"><small>Days pending</small><strong>${pending ? `${pending} days` : 'New due'}</strong></div>
    </div>
    <div class="spotlight-actions">
      <button class="button button-primary" type="button" data-action="payment" data-id="${escapeHtml(record.id)}"><i data-lucide="badge-indian-rupee"></i> Receive payment</button>
      ${phone ? `<a class="button button-soft" href="tel:${escapeHtml(phone)}"><i data-lucide="phone"></i> Call customer</a>` : ''}
      <button class="button button-soft" type="button" data-action="profile" data-id="${escapeHtml(record.id)}"><i data-lucide="user-round"></i> View profile</button>
    </div>`;
  panel.classList.remove('hidden');
}

function sendReminder(id) {
  const record = state.records.find(item => item.id === id);
  if (!record) return;
  const digits = String(record.mobile || '').replace(/\D/g, '');
  if (!digits) {
    showToast(`${record.name} does not have a mobile number saved.`, 'error');
    return;
  }
  const whatsappNumber = digits.length === 10 ? `91${digits}` : digits;
  const message = `Hello ${record.name}, a friendly reminder that ₹${formatCurrency(record.remaining)} is outstanding at our medical shop. Please let us know if you have already paid.`;
  const url = `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(message)}`;
  window.open(url, '_blank', 'noopener,noreferrer');
  showToast('Review the reminder in WhatsApp before sending.', 'success');
}

function activateStatCard(card) {
  const insight = card.dataset.statInsight;
  if (insight === 'customers') {
    state.currentFilter = 'ALL';
    state.customerSort = 'due';
    state.villageFilter = '';
    byId('searchInput').value = '';
    byId('customerSortSelect').value = state.customerSort;
    renderCustomers();
    navigateTo('customers');
    return;
  }
  openStatInsight(insight, card);
}

function openStatInsight(kind, trigger, selectedCustomerId) {
  const content = byId('statInsightContent');
  const modal = byId('statInsightModal');
  const views = {
    outstanding: {
      eyebrow: 'DEBT DASHBOARD',
      title: 'Outstanding customers',
      subtitle: 'A clear view of balances that still need attention.',
      markup: outstandingInsightMarkup
    },
    activity: {
      eyebrow: 'ACTIVITY CENTER',
      title: "Today's activity",
      subtitle: 'Every due and payment, in one easy-to-follow timeline.',
      markup: activityInsightMarkup
    },
    financial: {
      eyebrow: 'FINANCIAL REPORT',
      title: 'Monthly collection',
      subtitle: 'Track collections, weekly momentum and your top payers.',
      markup: financialInsightMarkup
    }
  };
  const view = views[kind];
  if (!view) return;

  cancelInsightRender();
  destroyInsightCharts();
  state.activeInsightKind = kind;
  state.activeInsightTrigger = trigger;
  byId('statInsightEyebrow').textContent = view.eyebrow;
  byId('statInsightTitle').textContent = view.title;
  byId('statInsightSubtitle').textContent = view.subtitle;
  content.innerHTML = '<div class="insight-loading" role="status"><span class="insight-loading-spinner"></span><span>Opening your details…</span></div>';
  modal.classList.remove('hidden');
  document.body.classList.add('insight-open');
  refreshIcons();
  state.insightRenderFrame = window.requestAnimationFrame(() => {
    state.insightRenderFrame = window.requestAnimationFrame(() => {
      state.insightRenderFrame = null;
      if (modal.classList.contains('hidden')) return;
      content.innerHTML = view.markup();
      if (kind === 'outstanding' && selectedCustomerId) {
        const customerSelect = byId('insightCustomerSelect');
        const hasSelectedCustomer = customerSelect && Array.from(customerSelect.options)
          .some(option => option.value === selectedCustomerId);
        if (hasSelectedCustomer) {
          customerSelect.value = selectedCustomerId;
          updateOutstandingQuickActions(selectedCustomerId);
        }
      }
      refreshIcons();
      state.insightRenderFrame = window.requestAnimationFrame(() => {
        state.insightRenderFrame = null;
        if (!modal.classList.contains('hidden')) renderInsightCharts(kind);
      });
    });
  });
  byId('closeStatInsightBtn').focus({ preventScroll: true });
}

function cancelInsightRender() {
  if (state.insightRenderFrame !== null) {
    window.cancelAnimationFrame(state.insightRenderFrame);
    state.insightRenderFrame = null;
  }
}

function closeStatInsight() {
  const modal = byId('statInsightModal');
  if (modal.classList.contains('hidden')) return;
  cancelInsightRender();
  modal.classList.add('hidden');
  document.body.classList.remove('insight-open');
  destroyInsightCharts();
  state.activeInsightKind = null;
  const trigger = state.activeInsightTrigger;
  state.activeInsightTrigger = null;
  if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
}

function destroyInsightCharts() {
  state.insightCharts.forEach(chart => chart.destroy());
  state.insightCharts = [];
}

function outstandingQuickActionsMarkup(owing, selectedId) {
  const selected = owing.find(record => record.id === selectedId) || owing[0];
  const phoneDigits = String(selected.mobile || '').replace(/\D/g, '');
  const customerName = escapeHtml(selected.name);
  const options = owing.map(record => {
    const village = String(record.village || '').trim() || 'Village not added';
    return `<option value="${escapeHtml(record.id)}"${record.id === selected.id ? ' selected' : ''}>${escapeHtml(record.name)} · ${escapeHtml(village)} · ₹${formatCurrency(record.remaining)}</option>`;
  }).join('');
  const whatsappAction = phoneDigits
    ? `<button class="button button-soft insight-action-button" type="button" data-action="reminder" data-id="${escapeHtml(selected.id)}"><span class="insight-action-icon"><i data-lucide="message-circle"></i></span><span class="insight-action-copy"><strong>WhatsApp reminder</strong><small>Review and send a message to ${customerName}</small></span><i class="insight-action-arrow" data-lucide="arrow-up-right" aria-hidden="true"></i></button>`
    : `<button class="button button-soft insight-action-button" type="button" disabled><span class="insight-action-icon"><i data-lucide="message-circle"></i></span><span class="insight-action-copy"><strong>WhatsApp reminder</strong><small>Add a phone number to message ${customerName}</small></span></button>`;
  const phoneAction = phoneDigits
    ? `<a class="button button-soft insight-action-button" href="tel:${escapeHtml(phoneDigits)}" aria-label="Call ${customerName}"><span class="insight-action-icon"><i data-lucide="phone"></i></span><span class="insight-action-copy"><strong>Call customer</strong><small>Call ${customerName} now</small></span><i class="insight-action-arrow" data-lucide="arrow-up-right" aria-hidden="true"></i></a>`
    : `<button class="button button-soft insight-action-button" type="button" disabled><span class="insight-action-icon"><i data-lucide="phone"></i></span><span class="insight-action-copy"><strong>Call customer</strong><small>Add a phone number to call ${customerName}</small></span></button>`;
  return `
    <div id="insightPrimaryActions" class="insight-primary-actions" role="group" aria-label="Actions for ${customerName}">
      <div class="insight-actions-context">
        <span class="insight-actions-context-icon"><i data-lucide="user-round"></i></span>
        <label class="insight-customer-picker" for="insightCustomerSelect"><span>Choose a customer</span><select id="insightCustomerSelect" aria-label="Choose who these actions are for">${options}</select></label>
        <span class="insight-selected-balance"><small>Still owed</small><strong>₹${formatCurrency(selected.remaining)}</strong></span>
      </div>
      <div class="insight-action-grid">
        ${whatsappAction}
        ${phoneAction}
        <button class="button button-primary insight-action-button" type="button" data-action="payment" data-id="${escapeHtml(selected.id)}"><span class="insight-action-icon"><i data-lucide="badge-indian-rupee"></i></span><span class="insight-action-copy"><strong>Add a payment</strong><small>Enter how much ${customerName} paid</small></span><i class="insight-action-arrow" data-lucide="arrow-up-right" aria-hidden="true"></i></button>
      </div>
    </div>`;
}

function updateOutstandingQuickActions(selectedId) {
  const owing = state.records.filter(record => record.remaining > 0)
    .sort((a, b) => b.remaining - a.remaining || daysPending(b) - daysPending(a));
  const selected = owing.find(record => record.id === selectedId);
  const actions = byId('insightPrimaryActions');
  if (!selected || !actions) return;
  actions.outerHTML = outstandingQuickActionsMarkup(owing, selected.id);
  refreshIcons();
}

function outstandingInsightMarkup() {
  const owing = state.records.filter(record => record.remaining > 0)
    .sort((a, b) => b.remaining - a.remaining || daysPending(b) - daysPending(a));
  if (!owing.length) {
    return `<div class="insight-empty"><span class="empty-icon"><i data-lucide="circle-check"></i></span><h3>You're all caught up</h3><p>There are no outstanding balances to follow up right now.</p><button class="button button-primary" type="button" data-action="add-customer"><i data-lucide="user-round-plus"></i> Add customer</button></div>`;
  }

  const total = owing.reduce((sum, record) => sum + record.remaining, 0);
  const top = owing[0];
  const villageTotals = new Map();
  owing.forEach(record => {
    const village = record.village.trim() || 'Village not added';
    villageTotals.set(village, (villageTotals.get(village) || 0) + record.remaining);
  });
  const villages = Array.from(villageTotals.entries()).sort((a, b) => b[1] - a[1]);
  const maxVillageDue = Math.max(1, ...villages.map(([, amount]) => amount));
  const villageRows = villages.map(([village, amount]) => `
    <div class="insight-rank-row"><span class="insight-rank-name">${escapeHtml(village)}</span><strong>₹${formatCurrency(amount)}</strong><span class="insight-rank-track"><i style="width:${Math.round(amount / maxVillageDue * 100)}%"></i></span></div>`).join('');
  const defaulters = owing.slice(0, 5).map((record, index) => `
    <div class="insight-defaulter"><span class="insight-rank-index">${index + 1}</span><div><strong>${escapeHtml(record.name)}</strong><small>${escapeHtml(record.village || 'Village not added')} · ${daysPending(record)} days pending</small></div><strong>₹${formatCurrency(record.remaining)}</strong></div>`).join('');
  const customers = owing.map(record => `
    <article class="insight-customer-row">${avatarMarkup(record, true)}<div class="insight-customer-copy"><button type="button" data-action="profile" data-id="${escapeHtml(record.id)}">${escapeHtml(record.name)}</button><small>${escapeHtml(record.village || 'Village not added')} · ${daysPending(record)} days pending</small></div>${reminderMarkup(record)}<strong class="insight-customer-amount">₹${formatCurrency(record.remaining)}</strong><button class="insight-pay-button" type="button" data-action="payment" data-id="${escapeHtml(record.id)}"><i data-lucide="badge-indian-rupee"></i><span>Receive</span></button></article>`).join('');

  return `
    <div class="insight-summary-row">
      <div class="insight-total-card"><span>Outstanding balance</span><strong>₹${formatCurrency(total)}</strong><small>${owing.length} ${owing.length === 1 ? 'customer' : 'customers'} with a balance</small></div>
      ${outstandingQuickActionsMarkup(owing, top.id)}
    </div>
    <div class="insight-two-column">
      <section class="insight-panel"><div class="insight-panel-heading"><div><p class="eyebrow">WHERE IT'S OWED</p><h3>Due by village</h3></div><i data-lucide="map-pinned"></i></div><div class="insight-pie-wrap"><canvas id="insightPieChart" aria-label="Outstanding dues by village"></canvas></div><div class="insight-rank-list">${villageRows}</div></section>
      <section class="insight-panel"><div class="insight-panel-heading"><div><p class="eyebrow">FOLLOW UP FIRST</p><h3>Top defaulters</h3></div><i data-lucide="chart-no-axes-column-increasing"></i></div><div class="insight-defaulter-list">${defaulters}</div></section>
    </div>
    <section class="insight-panel insight-customer-panel"><div class="insight-panel-heading"><div><p class="eyebrow">CUSTOMER BALANCES</p><h3>Outstanding customers</h3></div><span class="insight-count">${owing.length}</span></div><div class="insight-customer-list">${customers}</div></section>`;
}

function activityInsightMarkup() {
  const transactions = getAllTransactions();
  if (!transactions.length) {
    return `<div class="insight-empty"><span class="empty-icon"><i data-lucide="history"></i></span><h3>No activity yet</h3><p>Customer dues and payments will appear here as you record them.</p><button class="button button-primary" type="button" data-action="add-customer"><i data-lucide="user-round-plus"></i> Add customer</button></div>`;
  }

  const groups = new Map();
  transactions.forEach(transaction => {
    const label = relativeDate(transaction.createdAt);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(transaction);
  });
  return `<div class="activity-insight-list">${Array.from(groups.entries()).map(([label, items]) => `
    <section class="activity-day-group"><h3>${escapeHtml(label)}</h3>${items.map(transaction => {
      const customer = state.records.find(record => record.id === transaction.customerId);
      const time = new Date(transaction.createdAt);
      const timeLabel = Number.isNaN(time.getTime()) ? 'Time unavailable' : time.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
      const actionLabel = transaction.type === 'payment' ? 'Payment received' : 'New due';
      const amountSign = transaction.type === 'payment' ? '−' : '+';
      return `<article class="activity-insight-item"><span class="activity-insight-marker ${transaction.type}"><i data-lucide="${transaction.type === 'payment' ? 'arrow-down-left' : 'plus'}"></i></span><time>${escapeHtml(timeLabel)}</time><div class="activity-insight-copy"><strong>${escapeHtml(transaction.customerName)}</strong><span>${actionLabel}${transaction.note ? ` · ${escapeHtml(transaction.note)}` : ''}${customer && customer.remaining > 0 ? ` · ${daysPending(customer)} days pending` : ''}</span></div><strong class="activity-insight-amount ${transaction.type}">${amountSign}₹${formatCurrency(transaction.amount)}</strong></article>`;
    }).join('')}</section>`).join('')}</div>`;
}

function financialInsightMarkup() {
  const now = new Date();
  const payments = getAllTransactions().filter(transaction => transaction.type === 'payment');
  const currentMonth = payments.filter(transaction => isSameMonth(transaction.createdAt, now));
  const previousMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const previousMonth = payments.filter(transaction => isSameMonth(transaction.createdAt, previousMonthDate))
    .reduce((sum, transaction) => sum + Number(transaction.amount), 0);
  const currentTotal = currentMonth.reduce((sum, transaction) => sum + Number(transaction.amount), 0);
  const weeklyDays = Array.from({ length: 7 }, (_, index) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + index)
  );
  const weeklyTotal = payments.filter(transaction => weeklyDays.some(day => isSameDay(transaction.createdAt, day)))
    .reduce((sum, transaction) => sum + Number(transaction.amount), 0);
  let trend = previousMonth === 0
    ? (currentTotal > 0 ? 'New collections this month' : 'No collections last month')
    : `${currentTotal >= previousMonth ? '+' : ''}${Math.round((currentTotal - previousMonth) / previousMonth * 100)}% vs last month`;

  const payingCustomers = state.records.map(record => ({
    record,
    total: currentMonth.filter(transaction => transaction.customerId === record.id)
      .reduce((sum, transaction) => sum + Number(transaction.amount), 0)
  })).filter(item => item.total > 0).sort((a, b) => b.total - a.total).slice(0, 5);
  const payerRows = payingCustomers.length ? payingCustomers.map((item, index) => `
    <div class="insight-defaulter"><span class="insight-rank-index">${index + 1}</span><div><strong>${escapeHtml(item.record.name)}</strong><small>${escapeHtml(item.record.village || 'Village not added')}</small></div><strong class="insight-positive">₹${formatCurrency(item.total)}</strong></div>`).join('')
    : '<p class="insight-muted">Payments recorded this month will appear here.</p>';

  return `
    <div class="finance-summary-grid">
      <article class="finance-summary-card"><span>Collected this month</span><strong>₹${formatCurrency(currentTotal)}</strong><small><i data-lucide="calendar-days"></i> ${escapeHtml(now.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }))}</small></article>
      <article class="finance-summary-card"><span>Collected this week</span><strong>₹${formatCurrency(weeklyTotal)}</strong><small><i data-lucide="calendar-range"></i> Last 7 days</small></article>
      <article class="finance-summary-card"><span>Collection trend</span><strong class="${currentTotal >= previousMonth ? 'insight-positive' : 'insight-negative'}">${escapeHtml(trend)}</strong><small><i data-lucide="chart-no-axes-combined"></i> Compared with previous month</small></article>
    </div>
    <div class="insight-two-column finance-charts">
      <section class="insight-panel"><div class="insight-panel-heading"><div><p class="eyebrow">LAST 7 DAYS</p><h3>Weekly collection</h3></div><i data-lucide="chart-spline"></i></div><div class="insight-line-chart"><canvas id="insightWeeklyChart" aria-label="Weekly collections"></canvas></div></section>
      <section class="insight-panel"><div class="insight-panel-heading"><div><p class="eyebrow">MONTH OVER MONTH</p><h3>Collection history</h3></div><i data-lucide="chart-no-axes-combined"></i></div><div class="insight-line-chart"><canvas id="insightMonthlyChart" aria-label="Monthly collection history"></canvas></div></section>
    </div>
    <section class="insight-panel"><div class="insight-panel-heading"><div><p class="eyebrow">THANK YOU FOR THEIR TRUST</p><h3>Top paying customers</h3></div><i data-lucide="users-round"></i></div><div class="insight-defaulter-list">${payerRows}</div></section>`;
}

function renderInsightCharts(kind) {
  const canvases = Array.from(byId('statInsightContent').querySelectorAll('canvas'));
  if (typeof Chart === 'undefined') {
    canvases.forEach(canvas => {
      const message = document.createElement('p');
      message.className = 'insight-muted chart-unavailable';
      message.textContent = 'Charts need an internet connection to load.';
      canvas.replaceWith(message);
    });
    return;
  }

  if (kind === 'outstanding') {
    const villageTotals = new Map();
    state.records.filter(record => record.remaining > 0).forEach(record => {
      const village = record.village.trim() || 'Village not added';
      villageTotals.set(village, (villageTotals.get(village) || 0) + record.remaining);
    });
    const entries = Array.from(villageTotals.entries()).sort((a, b) => b[1] - a[1]);
    const canvas = byId('insightPieChart');
    if (!canvas || !entries.length) return;
    state.insightCharts.push(new Chart(canvas, {
      type: 'doughnut',
      data: {
        labels: entries.map(([village]) => village),
        datasets: [{
          data: entries.map(([, amount]) => amount),
          backgroundColor: ['#347cf5', '#16b9a2', '#f4a340', '#8b72e8', '#e96579', '#53a7d4'],
          borderColor: document.body.classList.contains('dark') ? '#172a3b' : '#fff',
          borderWidth: 3,
          hoverOffset: 7
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '62%',
        animation: { duration: 650, easing: 'easeOutQuart' },
        plugins: {
          legend: { position: 'bottom', labels: { color: chartTextColor(), usePointStyle: true, padding: 17, font: { family: 'DM Sans', size: 10 } } },
          tooltip: { callbacks: { label: item => ` ${item.label} · ₹${formatCurrency(item.raw)}` } }
        }
      }
    }));
    return;
  }

  if (kind !== 'financial') return;
  const payments = getAllTransactions().filter(transaction => transaction.type === 'payment');
  const today = new Date();
  const weekDays = Array.from({ length: 7 }, (_, index) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + index)
  );
  const weeklyTotals = weekDays.map(day => payments
    .filter(transaction => isSameDay(transaction.createdAt, day))
    .reduce((sum, transaction) => sum + Number(transaction.amount), 0));
  const months = Array.from({ length: 6 }, (_, index) =>
    new Date(today.getFullYear(), today.getMonth() - 5 + index, 1)
  );
  const monthlyTotals = months.map(month => payments
    .filter(transaction => isSameMonth(transaction.createdAt, month))
    .reduce((sum, transaction) => sum + Number(transaction.amount), 0));

  createInsightLineChart(
    'insightWeeklyChart',
    weekDays.map(day => day.toLocaleDateString('en-IN', { weekday: 'short' })),
    weeklyTotals,
    '#10b981'
  );
  createInsightLineChart(
    'insightMonthlyChart',
    months.map(month => month.toLocaleDateString('en-IN', { month: 'short' })),
    monthlyTotals,
    '#347cf5'
  );
}

function createInsightLineChart(canvasId, labels, values, color) {
  const canvas = byId(canvasId);
  if (!canvas) return;
  const context = canvas.getContext('2d');
  const gradient = context.createLinearGradient(0, 0, 0, 230);
  gradient.addColorStop(0, document.body.classList.contains('dark') ? 'rgba(52,124,245,.3)' : 'rgba(52,124,245,.2)');
  gradient.addColorStop(1, 'rgba(52,124,245,0)');
  state.insightCharts.push(new Chart(context, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        data: values,
        fill: true,
        backgroundColor: gradient,
        borderColor: color,
        borderWidth: 3,
        pointRadius: 3,
        pointHoverRadius: 6,
        pointBackgroundColor: color,
        tension: .38
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 650, easing: 'easeOutQuart' },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: item => ` ₹${formatCurrency(item.raw)}` } }
      },
      scales: {
        x: { grid: { display: false }, border: { display: false }, ticks: { color: chartTextColor(), font: { family: 'DM Sans', size: 9 } } },
        y: { beginAtZero: true, border: { display: false }, grid: { color: document.body.classList.contains('dark') ? 'rgba(148,163,184,.1)' : 'rgba(148,163,184,.15)' }, ticks: { color: chartTextColor(), font: { family: 'DM Sans', size: 9 }, callback: value => `₹${formatCurrency(value)}` } }
      }
    }
  }));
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

function updateDashboardDate() {
  const now = new Date();
  const date = byId('dashboardDate');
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
  updateSettingsDashboard();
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
  if (view === 'settings') renderSettingsAccess();
  if (view === 'analytics') renderAnalytics();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  refreshIcons();
}

function countVisitTerms(visits, getTerms) {
  const counts = new Map();
  visits.forEach(visit => {
    const seenInVisit = new Set();
    getTerms(visit).forEach(term => {
      const label = String(term || '').trim();
      const key = label.toLocaleLowerCase();
      if (!label || seenInVisit.has(key)) return;
      seenInVisit.add(key);
      const current = counts.get(key) || { label, count: 0 };
      current.count += 1;
      counts.set(key, current);
    });
  });
  return Array.from(counts.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function buildProfileAnalytics(visits, now, savedMedicalNotes) {
  const issueCounts = new Map(countVisitTerms(visits, visit => normalizeMedicalConcerns(visit.concerns).length
    ? visit.concerns
    : [visit.reason]).map(issue => [issue.label.toLocaleLowerCase(), issue]));
  normalizeMedicalConcerns(savedMedicalNotes).forEach(label => {
    const key = label.toLocaleLowerCase();
    const current = issueCounts.get(key) || { label, count: 0 };
    current.count += 1;
    issueCounts.set(key, current);
  });
  const issues = Array.from(issueCounts.values()).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const medicines = countVisitTerms(visits, visit => String(visit.medicine || '').split(/[,;\n|]/));
  const monthSlots = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
    monthSlots.push({
      date,
      label: date.toLocaleDateString('en-IN', { month: 'short' }),
      count: visits.filter(visit => {
        const visitedAt = new Date(visit.visitedAt);
        return visitedAt.getFullYear() === date.getFullYear() && visitedAt.getMonth() === date.getMonth();
      }).length
    });
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekStart = new Date(today);
  weekStart.setDate(today.getDate() - 6);
  const weekSlots = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(weekStart);
    date.setDate(weekStart.getDate() + index);
    return {
      date,
      label: date.toLocaleDateString('en-IN', { weekday: 'short' }),
      count: visits.filter(visit => {
        const visitedAt = new Date(visit.visitedAt);
        return visitedAt.getFullYear() === date.getFullYear() &&
          visitedAt.getMonth() === date.getMonth() &&
          visitedAt.getDate() === date.getDate();
      }).length
    };
  });
  return { issues, medicines, monthSlots, weekSlots };
}

function destroyProfileCharts() {
  state.profileCharts.forEach(chart => chart.destroy());
  state.profileCharts = [];
}

function renderProfile(id) {
  const record = state.records.find(item => item.id === id);
  if (!record) return;
  destroyProfileCharts();
  const now = new Date();
  const visits = (record.medicalVisits || []).filter(isValidMedicalVisit)
    .slice().sort((a, b) => new Date(b.visitedAt) - new Date(a.visitedAt));
  const medicalNotes = normalizeMedicalConcerns(record.medicalNotes);
  const transactions = (record.transactions || []).filter(isValidTransaction)
    .slice().sort(compareTransactionsNewestFirst);
  const analytics = buildProfileAnalytics(visits, now, medicalNotes);
  const monthPayments = transactions.filter(transaction => transaction.type === 'payment' && isSameMonth(transaction.createdAt, now))
    .reduce((sum, transaction) => sum + Number(transaction.amount), 0);
  const currentMonthVisits = visits.filter(visit => isSameMonth(visit.visitedAt, now)).length;
  const lastVisit = visits.length ? new Date(visits[0].visitedAt) : null;
  const daysSinceVisit = lastVisit ? Math.max(0, calendarDaysBetween(lastVisit, now)) : null;
  const recentVisits = visits.filter(visit => {
    const ageDays = calendarDaysBetween(visit.visitedAt, now);
    return ageDays >= 0 && ageDays <= 90;
  }).length;
  const mostCommonIssue = analytics.issues.length ? analytics.issues[0] : null;
  const paymentProgress = record.total > 0 ? Math.round(record.paid / record.total * 100) : null;
  const statusPills = [
    statusMarkup(record.status),
    daysSinceVisit !== null && daysSinceVisit <= 30 ? '<span class="profile-status-pill active"><i data-lucide="heart-pulse"></i> Active customer</span>' : '',
    record.remaining > 0 ? '<span class="profile-status-pill due"><i data-lucide="wallet"></i> Outstanding due</span>' : '',
    record.remaining > 0 && daysPending(record) >= 30 ? '<span class="profile-status-pill follow-up"><i data-lucide="clock-3"></i> Follow up needed</span>' : ''
  ].filter(Boolean).join('');
  const medicalAnalyticsMarkup = visits.length || medicalNotes.length
    ? `<div class="profile-chart-grid">
        <article class="profile-chart-card"><div class="profile-section-heading"><div><h4>Visit trend</h4><p>Visits across the last 6 months</p></div><i data-lucide="chart-no-axes-column-increasing"></i></div><div class="profile-chart-wrap"><canvas id="profileVisitTrend" aria-label="Monthly visit trend"></canvas></div></article>
        <article class="profile-chart-card"><div class="profile-section-heading"><div><h4>Common health concerns</h4><p>From saved medical notes and visits</p></div><i data-lucide="stethoscope"></i></div><div class="profile-chart-wrap profile-donut-wrap"><canvas id="profileIssueChart" aria-label="Recorded health concerns"></canvas></div><div class="profile-chart-legend" id="profileIssueLegend"></div></article>
        <article class="profile-chart-card"><div class="profile-section-heading"><div><h4>Medicines recorded</h4><p>Names written in visit notes</p></div><i data-lucide="pill"></i></div>${analytics.medicines.length ? '<div class="profile-chart-wrap"><canvas id="profileMedicineChart" aria-label="Medicines recorded during visits"></canvas></div>' : '<p class="profile-chart-empty">No medicine names recorded yet.</p>'}</article>
        <article class="profile-chart-card"><div class="profile-section-heading"><div><h4>Recent visit activity</h4><p>Visits over the last 7 days</p></div><i data-lucide="activity"></i></div><div class="profile-chart-wrap"><canvas id="profileVisitFrequency" aria-label="Visit frequency over the last seven days"></canvas></div></article>
      </div>
      <div class="profile-medical-tags"><div class="profile-section-heading"><div><h4>Health history tags</h4><p>From saved medical notes and visits</p></div></div><div class="profile-tag-list">${analytics.issues.map(issue => `<span class="profile-medical-tag">${escapeHtml(issue.label)} <b>${issue.count}</b></span>`).join('')}</div></div>`
    : `<div class="profile-chart-empty profile-no-visits"><span class="profile-empty-icon"><i data-lucide="clipboard-plus"></i></span><strong>No medical visits recorded yet</strong><span>Record a visit to start building an accurate health and visit history.</span><button class="button button-primary" type="button" data-action="record-visit" data-id="${escapeHtml(record.id)}"><i data-lucide="plus"></i> Record first visit</button></div>`;
  const medicalTimelineMarkup = visits.length
    ? `<div class="profile-timeline">${visits.map((visit, index) => {
      const date = new Date(visit.visitedAt);
      const previousDate = index ? new Date(visits[index - 1].visitedAt) : null;
      const monthLabel = date.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
      const groupLabel = !previousDate || previousDate.getMonth() !== date.getMonth() || previousDate.getFullYear() !== date.getFullYear()
        ? `<h4 class="profile-timeline-group">${escapeHtml(monthLabel)}</h4>`
        : '';
      const handlingLabel = visit.amountHandling === 'due' ? 'Added to due' : visit.amountHandling === 'paid' ? 'Paid at visit' : 'History only';
      const concerns = normalizeMedicalConcerns(visit.concerns).length
        ? visit.concerns
        : normalizeMedicalConcerns(visit.reason);
      return `${groupLabel}<article class="profile-visit-item"><span class="profile-visit-marker"><i data-lucide="heart-pulse"></i></span><div class="profile-visit-content"><div class="profile-visit-top"><div><div class="profile-visit-concerns">${concerns.map(concern => `<strong>${escapeHtml(concern)}</strong>`).join('')}</div><small>${escapeHtml(formatDate(visit.visitedAt, { day: 'numeric', month: 'short', year: 'numeric' }))}</small></div><span class="profile-visit-amount ${visit.amountHandling}">${visit.amount ? `₹${formatCurrency(visit.amount)}` : 'No charge'}<small>${handlingLabel}</small></span></div>${visit.medicine ? `<p><i data-lucide="pill"></i><span>${escapeHtml(visit.medicine)}</span></p>` : ''}${visit.note ? `<p class="profile-visit-note">${escapeHtml(visit.note)}</p>` : ''}</div></article>`;
    }).join('')}</div>`
    : '<p class="profile-chart-empty">Visit history will appear here after you record the customer’s first visit.</p>';
  const transactionHistoryMarkup = transactions.length
    ? `<div class="profile-transaction-list">${transactions.map(transaction => {
      const date = transaction.createdAt && Number.isFinite(new Date(transaction.createdAt).getTime())
        ? formatDate(transaction.createdAt, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
        : 'Date not recorded';
      return `<article class="profile-transaction-item"><span class="timeline-dot ${transaction.type}"><i data-lucide="${transaction.type === 'payment' ? 'arrow-down-left' : 'plus'}"></i></span><div class="profile-transaction-copy"><strong>${transaction.type === 'payment' ? 'Payment received' : 'Due added'}</strong><small>${escapeHtml(transaction.note || date)}${transaction.note ? ` · ${escapeHtml(date)}` : ''}</small></div><span class="timeline-amount ${transaction.type}">${transaction.type === 'payment' ? '−' : '+'}₹${formatCurrency(transaction.amount)}</span></article>`;
    }).join('')}</div>`
    : '<p class="profile-chart-empty">No due or payment entries recorded yet.</p>';
  const paymentGraphMarkup = transactions.length
    ? `<div class="profile-chart-key"><span><i class="due"></i>Due added</span><span><i class="payment"></i>Payment received</span></div><p class="profile-chart-note">Upward bars add to the balance. Downward bars are payments received.</p><div class="profile-chart-wrap profile-finance-chart"><canvas id="profileAmountChart" aria-label="Customer due additions and payments received"></canvas></div>`
    : '<p class="profile-chart-empty">A balance graph will appear after recording dues or payments.</p>';
  const legacyNoteMarkup = record.note
    ? `<aside class="profile-general-note"><strong><i data-lucide="notebook-pen"></i> General customer note</strong><p>${escapeHtml(record.note)}</p><small>This note is kept separate from visit history.</small></aside>`
    : '';

  byId('profileContent').innerHTML = `
    <header class="profile-hero">
      <div class="profile-hero-main"><div class="profile-identity">${avatarMarkup(record, false)}<div class="profile-identity-copy"><p class="eyebrow">CUSTOMER HEALTH &amp; ACCOUNT OVERVIEW</p><h2 id="profileName">${escapeHtml(record.name)}</h2><p><i data-lucide="map-pin"></i>${escapeHtml(record.village || 'Village not added')}<span>·</span><i data-lucide="phone"></i>${record.mobile ? escapeHtml(record.mobile) : 'Phone not added'}</p><small>Member since ${escapeHtml(formatDate(record.createdAt, { day: 'numeric', month: 'short', year: 'numeric' }))} <span>·</span> Last visit ${lastVisit ? escapeHtml(daysSinceVisit === 0 ? 'Today' : `${daysSinceVisit} days ago`) : 'Not recorded'}</small></div></div>
      <div class="profile-status-pills">${statusPills}</div>
      </div>
      <div class="profile-monthly-overview"><div class="profile-overview-title"><span><i data-lucide="sparkles"></i> This month</span><small>Based on saved records</small></div><div class="profile-overview-grid"><div><small>Visits</small><strong>${currentMonthVisits}</strong></div><div><small>Payments</small><strong>₹${formatCurrency(monthPayments)}</strong></div><div><small>Outstanding</small><strong>₹${formatCurrency(record.remaining)}</strong></div><div><small>Common issue</small><strong>${mostCommonIssue ? escapeHtml(mostCommonIssue.label) : '—'}</strong></div></div></div>
    </header>
    <div class="profile-body">
      <div class="profile-actions"><button class="button button-primary" type="button" data-action="record-visit" data-id="${escapeHtml(record.id)}"><i data-lucide="clipboard-plus"></i> Record visit</button><button class="button button-soft" type="button" data-action="edit" data-id="${escapeHtml(record.id)}"><i data-lucide="square-pen"></i> Edit details</button><button class="button button-danger" type="button" data-action="delete" data-id="${escapeHtml(record.id)}"><i data-lucide="trash-2"></i> Delete</button></div>
      <section class="profile-stat-grid" aria-label="Customer account statistics">
        <article class="profile-metric-card metric-due"><span class="profile-metric-icon"><i data-lucide="wallet"></i></span><div><small>Outstanding due</small><strong>₹${formatCurrency(record.remaining)}</strong><span>${record.remaining ? `${daysPending(record)} days pending` : 'All balances settled'}</span></div></article>
        <article class="profile-metric-card metric-paid"><span class="profile-metric-icon"><i data-lucide="badge-indian-rupee"></i></span><div><small>Total paid</small><strong>₹${formatCurrency(record.paid)}</strong><span>Across recorded transactions</span></div></article>
        <article class="profile-metric-card metric-visits"><span class="profile-metric-icon"><i data-lucide="heart-pulse"></i></span><div><small>Total visits</small><strong>${visits.length}</strong><span>${currentMonthVisits} this month</span></div></article>
        <article class="profile-metric-card metric-last-visit"><span class="profile-metric-icon"><i data-lucide="calendar-clock"></i></span><div><small>Since last visit</small><strong>${daysSinceVisit === null ? '—' : `${daysSinceVisit}d`}</strong><span>${lastVisit ? escapeHtml(formatDate(lastVisit, { day: 'numeric', month: 'short', year: 'numeric' })) : 'No visit recorded'}</span></div></article>
      </section>
      <section class="profile-insight-grid" aria-label="Customer insights">
        <article><span class="profile-insight-icon insight-blue"><i data-lucide="chart-no-axes-combined"></i></span><div><small>Payment progress</small><strong>${paymentProgress === null ? 'No charges yet' : `${paymentProgress}% paid`}</strong><p>${paymentProgress === null ? 'No financial entries recorded.' : `₹${formatCurrency(record.paid)} paid from ₹${formatCurrency(record.total)} recorded.`}</p></div></article>
        <article><span class="profile-insight-icon insight-green"><i data-lucide="activity"></i></span><div><small>Recent activity</small><strong>${recentVisits} ${recentVisits === 1 ? 'visit' : 'visits'} in 90 days</strong><p>Counted from structured visit records.</p></div></article>
        <article><span class="profile-insight-icon insight-orange"><i data-lucide="stethoscope"></i></span><div><small>Most recorded concern</small><strong>${mostCommonIssue ? escapeHtml(mostCommonIssue.label) : 'Not enough history'}</strong><p>${mostCommonIssue ? `Mentioned ${mostCommonIssue.count} ${mostCommonIssue.count === 1 ? 'time' : 'times'}.` : 'Add medical notes or record visits to see patterns.'}</p></div></article>
      </section>
      <div class="profile-dashboard-grid">
        <div class="profile-column">
          <section class="profile-panel"><div class="profile-section-heading"><div><h3>Medical history analytics</h3><p>Patterns from saved notes and recorded visits</p></div><i data-lucide="chart-no-axes-combined"></i></div>${medicalAnalyticsMarkup}</section>
          <section class="profile-panel"><div class="profile-section-heading"><div><h3>Medical visit timeline</h3><p>Health concerns, medicines, and visit amounts</p></div><span class="profile-count-badge">${visits.length}</span></div>${medicalTimelineMarkup}${legacyNoteMarkup}</section>
        </div>
        <div class="profile-column">
          <section class="profile-panel"><div class="profile-section-heading"><div><h3>Due &amp; payment graph</h3><p>Understand how the balance changed</p></div><i data-lucide="chart-no-axes-column-increasing"></i></div>${paymentGraphMarkup}</section>
          <section class="profile-panel"><div class="profile-section-heading"><div><h3>Transaction history</h3><p>All recorded due additions and payments</p></div><span class="profile-count-badge">${transactions.length}</span></div>${transactionHistoryMarkup}</section>
        </div>
      </div>
    </div>`;
  byId('profileModal').classList.remove('hidden');
  refreshIcons();
  renderProfileCharts(visits, analytics, transactions);
}

function renderProfileCharts(visits, analytics, transactions) {
  const canvases = Array.from(byId('profileContent').querySelectorAll('canvas'));
  if (!canvases.length) return;
  if (typeof Chart === 'undefined') {
    canvases.forEach(canvas => {
      canvas.parentElement.innerHTML = '<p class="profile-chart-empty">Charts are unavailable right now. The recorded history is still shown below.</p>';
    });
    return;
  }
  const dark = document.body.classList.contains('dark');
  const gridColor = dark ? 'rgba(148,163,184,.12)' : 'rgba(113,133,151,.14)';
  const textColor = chartTextColor();
  const axis = {
    x: { grid: { display: false }, border: { display: false }, ticks: { color: textColor, font: { family: 'DM Sans', size: 9 } } },
    y: { beginAtZero: true, border: { display: false }, grid: { color: gridColor }, ticks: { color: textColor, precision: 0, font: { family: 'DM Sans', size: 9 } } }
  };
  const makeLineGradient = canvas => {
    const gradient = canvas.getContext('2d').createLinearGradient(0, 0, 0, 190);
    gradient.addColorStop(0, dark ? 'rgba(45,197,196,.34)' : 'rgba(37,99,235,.22)');
    gradient.addColorStop(1, 'rgba(37,99,235,0)');
    return gradient;
  };
  const makeChart = (id, type, data, options) => {
    const canvas = byId(id);
    if (!canvas) return null;
    const chart = new Chart(canvas.getContext('2d'), { type, data, options });
    state.profileCharts.push(chart);
    return chart;
  };
  const commonOptions = { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } };
  const monthLabels = analytics.monthSlots.map(slot => slot.label);
  const visitTrendCanvas = byId('profileVisitTrend');
  if (visitTrendCanvas) {
    makeChart('profileVisitTrend', 'line', {
      labels: monthLabels,
      datasets: [{ data: analytics.monthSlots.map(slot => slot.count), borderColor: dark ? '#36c6c4' : '#3478f6', backgroundColor: makeLineGradient(visitTrendCanvas), fill: true, tension: .38, pointRadius: 3, pointHoverRadius: 5, pointBackgroundColor: dark ? '#36c6c4' : '#3478f6' }]
    }, { ...commonOptions, scales: axis });
  }

  const issueColors = ['#3478f6', '#20b99a', '#f59e0b', '#a78bfa', '#f06b80', '#06b6d4', '#5bbd79'];
  makeChart('profileIssueChart', 'doughnut', {
    labels: analytics.issues.map(issue => issue.label),
    datasets: [{ data: analytics.issues.map(issue => issue.count), backgroundColor: analytics.issues.map((_, index) => issueColors[index % issueColors.length]), borderColor: dark ? '#1e293b' : '#ffffff', borderWidth: 3, hoverOffset: 4 }]
  }, { ...commonOptions, cutout: '68%', plugins: { legend: { display: false }, tooltip: { callbacks: { label: item => ` ${item.label}: ${item.raw} ${item.raw === 1 ? 'mention' : 'mentions'}` } } } });
  const legend = byId('profileIssueLegend');
  if (legend) legend.innerHTML = analytics.issues.slice(0, 4).map((issue, index) => `<span><i style="--tag-color:${issueColors[index % issueColors.length]}"></i>${escapeHtml(issue.label)} <b>${issue.count}</b></span>`).join('');

  makeChart('profileMedicineChart', 'bar', {
    labels: analytics.medicines.slice(0, 6).map(item => item.label),
    datasets: [{ data: analytics.medicines.slice(0, 6).map(item => item.count), backgroundColor: dark ? 'rgba(45,197,196,.76)' : 'rgba(37,99,235,.76)', borderRadius: 6, maxBarThickness: 20 }]
  }, { ...commonOptions, indexAxis: 'y', scales: { x: axis.y, y: { grid: { display: false }, border: { display: false }, ticks: { color: textColor, font: { family: 'DM Sans', size: 9 } } } } });

  makeChart('profileVisitFrequency', 'line', {
    labels: analytics.weekSlots.map(slot => slot.label),
    datasets: [{ data: analytics.weekSlots.map(slot => slot.count), borderColor: dark ? '#a78bfa' : '#8b69e8', backgroundColor: dark ? 'rgba(167,139,250,.22)' : 'rgba(139,105,232,.16)', fill: true, tension: .38, pointRadius: 3, pointBackgroundColor: dark ? '#a78bfa' : '#8b69e8' }]
  }, { ...commonOptions, scales: axis });

  const chartTransactions = transactions.slice().sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0)).slice(-10);
  const financeChart = byId('profileAmountChart');
  if (financeChart) {
    const financialData = {
      labels: chartTransactions.map(transaction => formatDate(transaction.createdAt, { day: 'numeric', month: 'short' })),
      datasets: [{ data: chartTransactions.map(transaction => transaction.type === 'payment' ? -Number(transaction.amount) : Number(transaction.amount)), backgroundColor: chartTransactions.map(transaction => transaction.type === 'payment' ? 'rgba(16,185,129,.78)' : 'rgba(239,68,68,.75)'), borderRadius: 5, maxBarThickness: 25 }]
    };
    const financialOptions = {
      ...commonOptions,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: item => `${chartTransactions[item.dataIndex].type === 'payment' ? 'Payment' : 'Due'} · ₹${formatCurrency(Math.abs(item.raw))}` } } },
      scales: {
        x: axis.x,
        y: { ...axis.y, ticks: { ...axis.y.ticks, callback: value => `${value < 0 ? '−' : ''}₹${formatCurrency(Math.abs(value))}` } }
      }
    };
    makeChart('profileAmountChart', 'bar', financialData, financialOptions);
  }
}

function closeProfile() {
  byId('profileModal').classList.add('hidden');
  destroyProfileCharts();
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
    showToast(`${record ? record.name : 'Customer'} removed from this device. Sync to update your secure storage.`);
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

function populateSettingsForm() {
  byId('cfgOwner').value = state.config.owner || '';
  byId('cfgRepo').value = state.config.repo || DEFAULT_DATA_REPOSITORY;
  byId('cfgPath').value = state.config.path || DEFAULT_DATA_PATH;
  byId('cfgToken').value = state.config.token || '';
  byId('cfgPassphrase').value = state.config.passphrase || '';
  byId('cfgGoogleClientId').value = state.config.googleClientId || '';
}

function showSettingsTab(name) {
  const selectedTab = document.querySelector(`[data-settings-tab="${name}"]`);
  if (!selectedTab) return;
  state.settingsTab = name;
  document.querySelectorAll('[data-settings-tab]').forEach(tab => {
    const active = tab === selectedTab;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll('[data-settings-panel]').forEach(panel => {
    const active = panel.dataset.settingsPanel === name;
    panel.hidden = !active;
    panel.classList.toggle('active', active);
  });
}

function toggleSecretInput(inputId, buttonId) {
  const input = byId(inputId);
  const button = byId(buttonId);
  const visible = input.type === 'password';
  input.type = visible ? 'text' : 'password';
  const fieldLabel = inputId === 'connectToken' ? 'token' : 'access token';
  button.setAttribute('aria-label', `${visible ? 'Hide' : 'Show'} ${fieldLabel}`);
  button.setAttribute('aria-pressed', String(visible));
  button.innerHTML = `<i data-lucide="${visible ? 'eye-off' : 'eye'}"></i>`;
  refreshIcons();
}

async function saveRepositorySettings(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  const owner = byId('cfgOwner').value.trim();
  const repo = byId('cfgRepo').value.trim();
  const path = byId('cfgPath').value.trim() || DEFAULT_DATA_PATH;
  if (!owner || !repo || !path) {
    showToast('Fill in all account details before saving.', 'error');
    return;
  }
  if (!state.config.token) {
    showToast('Connect your account before changing these settings.', 'error');
    renderSettingsAccess();
    return;
  }

  const previous = state.config;
  const candidate = { ...previous, owner, repo, path };
  const changed = owner !== previous.owner || repo !== previous.repo || path !== previous.path;
  button.disabled = true;
  try {
    if (changed) {
      setSyncBadge('Checking account…', 'busy');
      await verifyPrivateGitHubRepository(owner, repo, state.config.token);
    }
    state.config = candidate;
    if (changed) state.fileSha = null;
    saveConfigToStorage();
    populateSettingsForm();
    updateSettingsDashboard();
    showToast(changed ? 'Account updated. Loading your customer data…' : 'Account settings saved.', 'success');
    if (changed) await fetchFromGitHub();
  } catch (error) {
    console.error(error);
    state.config = previous;
    setSyncBadge('Connection failed', 'error');
    populateSettingsForm();
    showToast(`Could not update your account: ${error.message}`, 'error');
  } finally {
    button.disabled = false;
  }
}

async function saveSecuritySettings(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button[type="submit"]');
  const token = byId('cfgToken').value.trim();
  const passphrase = byId('cfgPassphrase').value;
  const previous = state.config;
  if (!token) {
    showToast('Enter an access token or use Sign out to disconnect.', 'error');
    return;
  }

  button.disabled = true;
  try {
    await verifyPrivateGitHubRepository(state.config.owner, state.config.repo, token);
    state.config = { ...state.config, token, passphrase };
    saveConfigToStorage();
    populateSettingsForm();
    setSyncBadge('Connected', 'ok');
    showToast('Security settings saved. Checking your account…', 'success');
    await fetchFromGitHub();
  } catch (error) {
    console.error(error);
    state.config = previous;
    populateSettingsForm();
    setSyncBadge('Connection failed', 'error');
    showToast(`Could not verify access: ${error.message}`, 'error');
  } finally {
    button.disabled = false;
  }
}

function saveBackupSettings(event) {
  event.preventDefault();
  const previous = state.config;
  state.config = { ...state.config, googleClientId: byId('cfgGoogleClientId').value.trim() };
  try {
    saveConfigToStorage();
    showToast('Google Drive setting saved on this device.', 'success');
  } catch (error) {
    console.error(error);
    state.config = previous;
    populateSettingsForm();
    showToast(`Could not save Drive settings: ${error.message}`, 'error');
  }
}

async function reconnectRepository() {
  try {
    setSyncBadge('Checking account…', 'busy');
    await verifyPrivateGitHubRepository(state.config.owner, state.config.repo, state.config.token);
    await fetchFromGitHub();
  } catch (error) {
    console.error(error);
    setSyncBadge('Connection failed', 'error');
    recordSyncEvent('error', `Reconnect failed: ${error.message}`);
    showToast(`Could not reconnect to your account: ${error.message}`, 'error');
  }
}

function signOutOfGitHub() {
  if (!window.confirm('Sign out on this device? Your customer records will stay here.')) return;
  const previous = state.config;
  const previousFileSha = state.fileSha;
  state.config = { ...state.config, token: '', passphrase: '', googleClientId: '' };
  try {
    saveConfigToStorage();
    state.fileSha = null;
    setSyncBadge('Local only', 'idle');
    renderSettingsAccess();
    showToast('Signed out. Your on-device customer records are safe.', 'success');
  } catch (error) {
    console.error(error);
    state.config = previous;
    state.fileSha = previousFileSha;
    showToast(`Could not sign out: ${error.message}`, 'error');
  }
}

function clearAllCredentials() {
  if (!window.confirm('Clear all account, encryption, and Drive settings from this browser? Your on-device customer records will remain.')) return;
  const previous = state.config;
  const previousFileSha = state.fileSha;
  state.config = { ...state.config, owner: '', repo: '', path: 'data.json', token: '', passphrase: '', googleClientId: '' };
  try {
    saveConfigToStorage();
  } catch (error) {
    console.error(error);
    state.config = previous;
    state.fileSha = previousFileSha;
    showToast(`Could not clear credentials: ${error.message}`, 'error');
    return;
  }
  state.fileSha = null;
  state.syncHistory = [];
  state.lastSyncAt = '';
  try {
    localStorage.removeItem(SYNC_HISTORY_KEY);
  } catch (error) {
    console.warn('Could not clear sync history:', error);
  }
  setSyncBadge('Local only', 'idle');
  renderSettingsAccess();
  showToast('Credentials cleared. Your customer records are unchanged.', 'success');
}

async function restoreBackupFromFile(event) {
  const input = event.currentTarget;
  const file = input.files && input.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const imported = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.records) ? parsed.records : null;
    if (!imported || imported.some(record => !record || typeof record !== 'object' || Array.isArray(record))) {
      throw new Error('Choose a MedLedger JSON backup containing a customer list.');
    }
    if (!window.confirm(`Restore ${imported.length} customers from this backup? This will replace the list on this device.`)) return;
    state.records = imported.map(normalizeRecord);
    setRecordsAndSave();
    showToast(`Restored ${state.records.length} customers from backup.`, 'success');
  } catch (error) {
    console.error(error);
    showToast(`Could not restore backup: ${error.message}`, 'error');
  } finally {
    input.value = '';
  }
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
  byId('applyAppUpdate').addEventListener('click', () => window.location.reload());
  byId('dismissAppUpdate').addEventListener('click', () => byId('appUpdateNotice').classList.add('hidden'));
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
  byId('connectForm').addEventListener('submit', connectToGitHub);
  byId('toggleConnectToken').addEventListener('click', () => toggleSecretInput('connectToken', 'toggleConnectToken'));
  byId('toggleSettingsToken').addEventListener('click', () => toggleSecretInput('cfgToken', 'toggleSettingsToken'));
  byId('settingsForm').addEventListener('submit', saveRepositorySettings);
  byId('securityForm').addEventListener('submit', saveSecuritySettings);
  byId('backupSettingsForm').addEventListener('submit', saveBackupSettings);
  byId('settingsSyncBtn').addEventListener('click', () => saveToGitHub());
  byId('reconnectRepositoryBtn').addEventListener('click', reconnectRepository);
  byId('settingsLogoutBtn').addEventListener('click', signOutOfGitHub);
  byId('clearSettingsBtn').addEventListener('click', clearAllCredentials);
  byId('restoreBackupBtn').addEventListener('click', () => byId('restoreBackupFile').click());
  byId('restoreBackupFile').addEventListener('change', restoreBackupFromFile);
  document.querySelectorAll('[data-settings-tab]').forEach(tab => {
    tab.addEventListener('click', () => showSettingsTab(tab.dataset.settingsTab));
    tab.addEventListener('keydown', event => {
      const tabs = Array.from(document.querySelectorAll('[data-settings-tab]'));
      const currentIndex = tabs.indexOf(tab);
      let nextIndex = currentIndex;
      if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
      if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
      if (event.key === 'Home') nextIndex = 0;
      if (event.key === 'End') nextIndex = tabs.length - 1;
      if (nextIndex === currentIndex) return;
      event.preventDefault();
      tabs[nextIndex].focus();
      showSettingsTab(tabs[nextIndex].dataset.settingsTab);
    });
  });

  byId('searchInput').addEventListener('input', renderCustomers);
  byId('voiceSearchBtn').addEventListener('click', startVoiceSearch);
  byId('customerSortSelect').addEventListener('change', event => {
    state.customerSort = event.currentTarget.value;
    renderCustomers();
  });
  byId('villageFilterSelect').addEventListener('change', event => {
    const option = event.currentTarget.selectedOptions[0];
    state.villageFilter = option.dataset.village || '';
    renderCustomers();
  });
  document.querySelectorAll('.filter-chip').forEach(button => {
    button.addEventListener('click', () => {
      state.currentFilter = button.dataset.filter;
      renderCustomers();
    });
  });
  byId('fieldTotal').addEventListener('input', updateRecordPreview);
  byId('fieldVillage').addEventListener('focus', () => {
    renderVillageOptions(byId('fieldVillage').value);
    byId('villageOptions').classList.remove('hidden');
    byId('fieldVillage').setAttribute('aria-expanded', 'true');
  });
  byId('fieldVillage').addEventListener('input', event => {
    const input = event.currentTarget;
    delete input.dataset.selectedVillage;
    renderVillageOptions(input.value);
    byId('villageOptions').classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
    updateVillageValidity();
  });
  byId('fieldVillage').addEventListener('keydown', event => {
    const options = Array.from(byId('villageOptions').querySelectorAll('[data-village-option]'));
    if (event.key === 'Escape') {
      byId('villageOptions').classList.add('hidden');
      byId('fieldVillage').setAttribute('aria-expanded', 'false');
    } else if (event.key === 'ArrowDown' && options.length) {
      event.preventDefault();
      options[0].focus();
    } else if (event.key === 'Enter' && options.length) {
      event.preventDefault();
      selectVillage(options[0].dataset.villageOption);
    }
  });
  byId('villageOptions').addEventListener('click', event => {
    const option = event.target.closest('[data-village-option]');
    if (option) selectVillage(option.dataset.villageOption);
  });
  byId('villageOptions').addEventListener('keydown', event => {
    const option = event.target.closest('[data-village-option]');
    if (!option) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      byId('villageOptions').classList.add('hidden');
      byId('fieldVillage').setAttribute('aria-expanded', 'false');
      byId('fieldVillage').focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectVillage(option.dataset.villageOption);
    } else if (event.key === 'ArrowDown' && option.nextElementSibling) {
      event.preventDefault();
      option.nextElementSibling.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (option.previousElementSibling) option.previousElementSibling.focus();
      else byId('fieldVillage').focus();
    }
  });
  byId('newVillage').addEventListener('input', event => {
    event.currentTarget.setCustomValidity(event.currentTarget.value.trim() ? '' : 'Enter the new village name.');
  });
  byId('fieldMobile').addEventListener('input', event => {
    const input = event.currentTarget;
    input.setCustomValidity(input.value && !/^[6-9]\d{9}$/.test(input.value)
      ? 'Enter a 10-digit Indian mobile number starting with 6, 7, 8, or 9.'
      : '');
  });
  byId('fieldNote').addEventListener('input', event => {
    const field = event.currentTarget;
    let manual = field.value;
    state.selectedMedicalNotes.forEach(note => {
      const escaped = note.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      manual = manual.replace(new RegExp(`(^|\\s*·\\s*)${escaped}(?=$|\\s*·\\s*)`, 'g'), ' ');
    });
    manual = manual.replace(/\s*·\s*/g, ' · ').replace(/^(?:·\s*)|(?:\s*·)$/g, '').trim();
    field.dataset.manualText = manual;
  });
  document.querySelectorAll('[data-due-amount]').forEach(button => {
    button.addEventListener('click', () => {
      byId('fieldTotal').value = button.dataset.dueAmount;
      updateRecordPreview();
    });
  });
  document.querySelectorAll('[data-note-chip]').forEach(button => {
    button.addEventListener('click', () => {
      const note = button.dataset.noteChip;
      if (note === 'Other') {
        byId('fieldNote').focus();
        return;
      }
      state.selectedMedicalNotes = state.selectedMedicalNotes.includes(note)
        ? state.selectedMedicalNotes.filter(selected => selected !== note)
        : [...state.selectedMedicalNotes, note];
      updateMedicalNotes();
      updateMedicalNoteChips();
    });
  });
  byId('takeCustomerPhoto').addEventListener('click', () => byId('fieldCameraPhoto').click());
  byId('uploadCustomerPhoto').addEventListener('click', () => byId('fieldPhoto').click());
  byId('fieldPhoto').addEventListener('change', event => selectCustomerPhoto(event.currentTarget.files[0], event.currentTarget));
  byId('fieldCameraPhoto').addEventListener('change', event => selectCustomerPhoto(event.currentTarget.files[0], event.currentTarget));
  byId('recordForm').addEventListener('submit', async event => {
    event.preventDefault();
    const photoFile = byId('fieldPhoto').files[0] || byId('fieldCameraPhoto').files[0];
    const editId = byId('editRecordId').value;
    const previous = editId ? state.records.find(record => record.id === editId) : null;
    const saveButton = byId('saveCustomerBtn');
    saveButton.disabled = true;
    try {
      const photo = photoFile ? await readPhoto(photoFile) : state.selectedPhoto;
      const selectedVillage = byId('fieldVillage').dataset.selectedVillage;
      const details = {
        name: byId('fieldName').value,
        village: selectedVillage === 'Other' ? byId('newVillage').value.trim() : byId('fieldVillage').value.trim(),
        mobile: byId('fieldMobile').value,
        note: String(byId('fieldNote').dataset.manualText || '').trim(),
        medicalNotes: state.selectedMedicalNotes.slice(),
        remaining: byId('fieldTotal').value,
        photo
      };
      const savedCustomer = previous ? (updateCustomer(editId, details), null) : addCustomer(details);
      closeRecordModal();
      if (savedCustomer) showCustomerSuccess(savedCustomer);
    } catch (error) {
      showToast(`Could not save customer: ${error.message}`, 'error');
    } finally {
      saveButton.disabled = false;
    }
  });
  byId('closeRecordModalBtn').addEventListener('click', closeRecordModal);
  byId('cancelRecordBtn').addEventListener('click', closeRecordModal);
  byId('closeCustomerSuccessBtn').addEventListener('click', closeCustomerSuccess);
  byId('customerSuccessModal').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeCustomerSuccess();
  });
  byId('viewNewCustomerBtn').addEventListener('click', () => {
    const id = state.lastAddedCustomerId;
    closeCustomerSuccess();
    if (id) renderProfile(id);
  });
  byId('addAnotherCustomerBtn').addEventListener('click', () => {
    closeCustomerSuccess();
    openAddCustomer();
  });
  byId('entryForm').addEventListener('submit', event => {
    event.preventDefault();
    try {
      recordTransaction(byId('entryRecordId').value, byId('entryType').value, byId('entryAmount').value, byId('entryNote').value);
      closeEntryModal();
    } catch (error) {
      showToast(error.message, 'error');
    }
  });
  byId('visitForm').addEventListener('submit', event => {
    event.preventDefault();
    const id = byId('visitRecordId').value;
    try {
      recordMedicalVisit(id, {
        date: byId('visitDate').value,
        concerns: Array.from(byId('visitForm').querySelectorAll('[data-visit-concern][aria-pressed="true"]'))
          .map(button => button.dataset.visitConcern),
        reason: byId('visitReason').value,
        medicine: byId('visitMedicine').value,
        note: byId('visitNote').value,
        amount: byId('visitAmount').value,
        amountHandling: byId('visitAmountHandling').value
      });
      closeVisitModal();
      renderProfile(id);
    } catch (error) {
      showToast(`Could not save visit: ${error.message}`, 'error');
    }
  });
  byId('closeEntryModalBtn').addEventListener('click', closeEntryModal);
  byId('cancelEntryBtn').addEventListener('click', closeEntryModal);
  byId('closeVisitModalBtn').addEventListener('click', closeVisitModal);
  byId('cancelVisitBtn').addEventListener('click', closeVisitModal);
  byId('visitModal').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeVisitModal();
  });
  byId('visitForm').addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    const concern = target && target.closest('[data-visit-concern]');
    if (concern) {
      concern.setAttribute('aria-pressed', concern.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
      return;
    }
    if (target && target.closest('[data-visit-concern-other]')) byId('visitReason').focus();
  });
  byId('visitAmountHandlingButton').addEventListener('click', () => {
    if (byId('visitAmountHandlingButton').getAttribute('aria-expanded') === 'true') {
      closeVisitHandlingPicker(true);
    } else {
      openVisitHandlingPicker();
    }
  });
  byId('visitAmountHandlingOptions').addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('[data-amount-option]') : null;
    if (target) chooseVisitHandling(target.dataset.amountOption);
  });
  byId('visitAmountHandlingOptions').addEventListener('keydown', event => {
    const options = Array.from(byId('visitAmountHandlingOptions').querySelectorAll('[data-amount-option]'));
    const current = options.indexOf(event.target.closest('[data-amount-option]'));
    let next = current;
    if (event.key === 'ArrowDown') next = (current + 1) % options.length;
    else if (event.key === 'ArrowUp') next = (current - 1 + options.length) % options.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = options.length - 1;
    else if (event.key === 'Enter' || event.key === ' ') {
      if (current >= 0) chooseVisitHandling(options[current].dataset.amountOption);
      event.preventDefault();
      return;
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeVisitHandlingPicker(true);
      return;
    } else if (event.key === 'Tab') {
      window.setTimeout(() => closeVisitHandlingPicker(false), 0);
      return;
    } else {
      return;
    }
    event.preventDefault();
    options[next].focus();
  });
  byId('visitModal').addEventListener('scroll', () => {
    if (byId('visitAmountHandlingButton').getAttribute('aria-expanded') === 'true') closeVisitHandlingPicker(false);
  }, true);
  window.addEventListener('resize', () => {
    if (byId('visitAmountHandlingButton').getAttribute('aria-expanded') === 'true') closeVisitHandlingPicker(true);
  });
  byId('closeProfileModalBtn').addEventListener('click', closeProfile);
  byId('closeStatInsightBtn').addEventListener('click', closeStatInsight);
  byId('statInsightModal').addEventListener('click', event => {
    if (event.target === event.currentTarget) closeStatInsight();
  });
  byId('cancelDeleteBtn').addEventListener('click', closeDeleteModal);
  byId('confirmDeleteBtn').addEventListener('click', executeDelete);

  document.addEventListener('change', event => {
    const target = event.target instanceof HTMLSelectElement ? event.target : null;
    if (target && target.id === 'insightCustomerSelect') {
      updateOutstandingQuickActions(target.value);
    }
  });

  document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (!target.closest('.visit-handling-picker') && !target.closest('#visitAmountHandlingOptions')) {
      closeVisitHandlingPicker(false);
    }
    if (!target.closest('.village-field')) {
      byId('villageOptions').classList.add('hidden');
      byId('fieldVillage').setAttribute('aria-expanded', 'false');
    }
    if (!target.closest('.menu-wrap')) byId('exportDropdown').classList.add('hidden');
    const statCard = target.closest('[data-stat-insight]');
    if (statCard) {
      activateStatCard(statCard);
      return;
    }
    const navigation = target.closest('[data-navigate]');
    if (navigation) {
      event.preventDefault();
      navigateTo(navigation.dataset.navigate);
    }
    const action = target.closest('[data-action]');
    if (!action) return;
    const id = action.dataset.id;
    switch (action.dataset.action) {
      case 'add-customer':
        closeStatInsight();
        openAddCustomer();
        break;
      case 'quick-payment': {
        closeStatInsight();
        const owing = state.records.filter(record => record.remaining > 0)
          .sort((a, b) => b.remaining - a.remaining || a.name.localeCompare(b.name));
        if (owing.length === 1) {
          openEntryModal(owing[0].id, 'payment');
          break;
        }
        state.currentFilter = 'ALL';
        state.customerSort = 'due';
        state.villageFilter = '';
        byId('searchInput').value = '';
        navigateTo('customers');
        renderCustomers();
        showToast(owing.length
          ? 'Choose a customer to record their payment.'
          : 'No customers have a balance to collect yet.', 'info');
        break;
      }
      case 'due': openEntryModal(id, 'due'); break;
      case 'payment':
        openEntryModal(id, 'payment');
        break;
      case 'profile':
        closeStatInsight();
        renderProfile(id);
        break;
      case 'record-visit': openVisitModal(id); break;
      case 'reminder': sendReminder(id); break;
      case 'edit':
        closeProfile();
        openEditCustomer(id);
        break;
      case 'delete': requestDelete(id); break;
      default: break;
    }
  });

  document.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const target = event.target instanceof Element ? event.target : null;
    const card = target && target.closest('.stat-card[data-stat-insight]');
    if (!card) return;
    const bounds = card.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'card-ripple';
    ripple.style.left = `${event.clientX - bounds.left}px`;
    ripple.style.top = `${event.clientY - bounds.top}px`;
    card.appendChild(ripple);
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
  }, { passive: true });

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
    const target = event.target instanceof Element ? event.target : null;
    const statCard = target && target.closest('[data-stat-insight]');
    if (statCard && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      activateStatCard(statCard);
      return;
    }
    if (event.key === 'Escape') {
      if (byId('visitAmountHandlingButton').getAttribute('aria-expanded') === 'true') {
        closeVisitHandlingPicker(true);
        return;
      }
      if (!byId('visitModal').classList.contains('hidden')) {
        closeVisitModal();
        return;
      }
      if (!byId('entryModal').classList.contains('hidden')) {
        closeEntryModal();
        return;
      }
      closeRecordModal();
      closeEntryModal();
      closeProfile();
      closeDeleteModal();
      closeStatInsight();
      closeCustomerSuccess();
      byId('exportDropdown').classList.add('hidden');
    }
  });
}
