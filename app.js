/**
 * Due / Unpaid / Balance Sheet Manager
 * Architecture:
 *  - Hosted publicly on GitHub Pages (https://09ece09.github.io/balance-sheet-ui/)
 *  - Reads/Writes `data.json` to a separate PRIVATE GitHub repo (`balance-sheet-data`)
 *  - Optional client-side AES-256-GCM encryption via Web Crypto API
 *  - Direct backup to Google Drive via Google Identity Services (drive.file scope)
 */

const STORAGE_KEY = 'bs_manager_config_v1';
const LOCAL_CACHE_KEY = 'bs_manager_records_cache_v1';

// Application State
let state = {
  config: {
    owner: '09ece09',
    repo: 'balance-sheet-data',
    path: 'data.json',
    token: '',
    passphrase: '',
    googleClientId: ''
  },
  records: [],
  fileSha: null,      // Required by GitHub Contents API when updating existing files
  hasUnsaved: false,
  pendingDeleteId: null
};

// ============================================================================
// 1. INITIALIZATION & SETTINGS MANAGEMENT
// ============================================================================

document.addEventListener('DOMContentLoaded', () => {
  loadConfigFromStorage();
  bindEvents();
  updateHeaderRepoLabel();

  if (state.config.token) {
    fetchFromGitHub();
  } else {
    loadLocalCache();
    renderAll();
    openSettingsModal();
  }
});

function loadConfigFromStorage() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved) {
      state.config = { ...state.config, ...saved };
    }
  } catch (e) {
    console.warn('Could not parse saved settings:', e);
  }
}

function saveConfigToStorage() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.config));
  updateHeaderRepoLabel();
}

function loadLocalCache() {
  try {
    const cached = JSON.parse(localStorage.getItem(LOCAL_CACHE_KEY));
    if (Array.isArray(cached)) state.records = cached;
  } catch (_) {}
}

function saveLocalCache() {
  localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(state.records));
}

function updateHeaderRepoLabel() {
  const label = document.getElementById('headerRepoLabel');
  if (label) {
    label.textContent = `${state.config.owner}/${state.config.repo}`;
  }
}

// ============================================================================
// 2. WEB CRYPTO API (OPTIONAL CLIENT-SIDE AES-256-GCM ENCRYPTION)
// ============================================================================

async function deriveKey(passphrase, salt) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptPayload(plainText, passphrase) {
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);

  const cipherBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    enc.encode(plainText)
  );

  return JSON.stringify({
    encrypted: true,
    alg: 'AES-256-GCM',
    salt: bufferToBase64(salt),
    iv: bufferToBase64(iv),
    ciphertext: bufferToBase64(new Uint8Array(cipherBuffer))
  }, null, 2);
}

async function decryptPayload(rawText, passphrase) {
  const parsed = JSON.parse(rawText);
  if (!parsed || !parsed.encrypted) {
    return rawText; // Plain JSON
  }
  if (!passphrase) {
    throw new Error('File is encrypted. Enter your Master Passphrase in Settings.');
  }
  const salt = base64ToBuffer(parsed.salt);
  const iv = base64ToBuffer(parsed.iv);
  const ciphertext = base64ToBuffer(parsed.ciphertext);
  const key = await deriveKey(passphrase, salt);

  const plainBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    ciphertext
  );
  return new TextDecoder().decode(plainBuffer);
}

// UTF-8 safe Base64 helpers
function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach(b => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

function base64ToUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function bufferToBase64(buf) {
  let bin = '';
  buf.forEach(b => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

function base64ToBuffer(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// ============================================================================
// 3. GITHUB REST API (PRIVATE DATA REPO SYNC)
// ============================================================================

function getGitHubApiUrl() {
  const { owner, repo, path } = state.config;
  const cleanPath = path.replace(/^\/+/, '');
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${cleanPath}`;
}

async function fetchFromGitHub() {
  const { token } = state.config;
  if (!token) {
    showToast('Please set your GitHub Personal Access Token in Settings.', 'error');
    openSettingsModal();
    return;
  }

  setSyncBadge('Loading...', 'bg-indigo-100 text-indigo-700');

  try {
    const res = await fetch(`${getGitHubApiUrl()}?t=${Date.now()}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });

    if (res.status === 404) {
      state.fileSha = null;
      state.records = [];
      setUnsaved(false);
      setSyncBadge('New file ready', 'bg-amber-100 text-amber-800');
      renderAll();
      showToast('data.json not found in private repo yet. Add a record and click Save & Sync to create it.');
      return;
    }

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.message || `GitHub API Error (${res.status})`);
    }

    const data = await res.json();
    state.fileSha = data.sha;

    const decodedText = base64ToUtf8(data.content);
    const plainJsonText = await decryptPayload(decodedText, state.config.passphrase);
    const parsedRecords = JSON.parse(plainJsonText);

    state.records = Array.isArray(parsedRecords) ? parsedRecords : (parsedRecords.records || []);
    saveLocalCache();
    setUnsaved(false);
    setSyncBadge('Synced ✓', 'bg-emerald-100 text-emerald-800');
    renderAll();
    showToast('Loaded latest data from private repository.');
  } catch (err) {
    console.error(err);
    setSyncBadge('Sync Error', 'bg-rose-100 text-rose-800');
    showToast(`GitHub Load Failed: ${err.message}`, 'error');
  }
}

async function saveToGitHub() {
  const { token, passphrase } = state.config;
  if (!token) {
    showToast('Missing GitHub Token. Configure Settings first.', 'error');
    openSettingsModal();
    return;
  }

  const syncBtn = document.getElementById('syncBtn');
  syncBtn.disabled = true;
  syncBtn.classList.add('opacity-60');
  setSyncBadge('Syncing...', 'bg-indigo-100 text-indigo-700');

  try {
    const plainPayload = JSON.stringify(state.records, null, 2);
    const finalContent = passphrase
      ? await encryptPayload(plainPayload, passphrase)
      : plainPayload;

    const body = {
      message: `Update balance sheet (${new Date().toISOString()})`,
      content: utf8ToBase64(finalContent)
    };

    if (state.fileSha) {
      body.sha = state.fileSha;
    }

    const res = await fetch(getGitHubApiUrl(), {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body: JSON.stringify(body)
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.message || `GitHub Commit Failed (${res.status})`);
    }

    const result = await res.json();
    state.fileSha = result.content.sha;
    saveLocalCache();
    setUnsaved(false);
    setSyncBadge(`Synced ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`, 'bg-emerald-100 text-emerald-800');
    showToast('Committed to private GitHub repository!');
  } catch (err) {
    console.error(err);
    setSyncBadge('Sync Failed', 'bg-rose-100 text-rose-800');
    showToast(`GitHub Sync Failed: ${err.message}`, 'error');
  } finally {
    syncBtn.disabled = false;
    syncBtn.classList.remove('opacity-60');
  }
}

// ============================================================================
// 4. BALANCE SHEET CALCULATIONS & CRUD OPERATIONS
// ============================================================================

function computeRecordFields(total, paid) {
  const t = Math.max(0, Number(total) || 0);
  const p = Math.max(0, Number(paid) || 0);
  const remaining = Math.max(0, Number((t - p).toFixed(2)));

  let status = 'Unpaid';
  if (remaining === 0 && t > 0) {
    status = 'Paid';
  } else if (p > 0 && remaining > 0) {
    status = 'Partial';
  } else if (t === 0 && p === 0) {
    status = 'Paid';
  }

  return { total: t, paid: p, remaining, status };
}

function generateId() {
  return 'REC-' + Math.random().toString(36).substring(2, 7).toUpperCase();
}

function upsertRecord({ id, name, note, total, paid }) {
  const calc = computeRecordFields(total, paid);
  const now = new Date().toISOString();

  if (id) {
    const idx = state.records.findIndex(r => r.id === id);
    if (idx !== -1) {
      state.records[idx] = {
        ...state.records[idx],
        name: name.trim(),
        note: note.trim(),
        total: calc.total,
        paid: calc.paid,
        remaining: calc.remaining,
        status: calc.status,
        updatedAt: now
      };
    }
  } else {
    state.records.unshift({
      id: generateId(),
      name: name.trim(),
      note: note.trim(),
      total: calc.total,
      paid: calc.paid,
      remaining: calc.remaining,
      status: calc.status,
      updatedAt: now
    });
  }

  saveLocalCache();
  setUnsaved(true);
  renderAll();
}

// Opens the custom Warning Popup Modal
window.deleteRecord = function(id) {
  const rec = state.records.find(r => r.id === id);
  if (!rec) return;

  state.pendingDeleteId = id;
  document.getElementById('deleteTargetName').textContent =
    `${rec.name} (${rec.id}) — Total: ${formatCurrency(rec.total)} | Remaining: ${formatCurrency(rec.remaining)}`;
  document.getElementById('deleteConfirmModal').classList.remove('hidden');
};

function closeDeleteModal() {
  state.pendingDeleteId = null;
  document.getElementById('deleteConfirmModal').classList.add('hidden');
}

// Permanently deletes the record and immediately commits to GitHub
async function executePermanentDelete() {
  const id = state.pendingDeleteId;
  if (!id) return;

  const confirmBtn = document.getElementById('confirmDeleteBtn');
  confirmBtn.disabled = true;
  confirmBtn.textContent = 'Deleting...';

  state.records = state.records.filter(r => r.id !== id);
  saveLocalCache();
  renderAll();
  closeDeleteModal();

  if (state.config.token) {
    await saveToGitHub();
    showToast('Record permanently deleted and synced to GitHub.');
  } else {
    setUnsaved(true);
    showToast('Record permanently deleted locally.');
  }

  confirmBtn.disabled = false;
  confirmBtn.textContent = 'Yes, Delete Permanently';
}

window.quickMarkPaid = function(id) {
  const rec = state.records.find(r => r.id === id);
  if (!rec) return;
  upsertRecord({
    id: rec.id,
    name: rec.name,
    note: rec.note,
    total: rec.total,
    paid: rec.total
  });
  showToast(`Marked "${rec.name}" as fully Paid.`);
};

// ============================================================================
// 5. GOOGLE DRIVE BACKUP (GOOGLE IDENTITY SERVICES + MULTIPART UPLOAD)
// ============================================================================

function backupToGoogleDrive() {
  const clientId = state.config.googleClientId?.trim();
  if (!clientId) {
    showToast('Enter your Google Cloud OAuth Client ID in Settings first.', 'error');
    openSettingsModal();
    return;
  }

  if (typeof google === 'undefined' || !google.accounts || !google.accounts.oauth2) {
    showToast('Google Identity script still loading. Try again in a moment.', 'error');
    return;
  }

  const tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: 'https://www.googleapis.com/auth/drive.file',
    callback: async (tokenResponse) => {
      if (tokenResponse.error || !tokenResponse.access_token) {
        showToast('Google authorization failed or was cancelled.', 'error');
        return;
      }
      await uploadBackupFileToDrive(tokenResponse.access_token);
    }
  });

  tokenClient.requestAccessToken({ prompt: 'consent' });
}

async function uploadBackupFileToDrive(accessToken) {
  const dateStr = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
  const fileName = `balance-backup-${dateStr}.json`;

  const backupPayload = JSON.stringify({
    exportedAt: new Date().toISOString(),
    sourceRepo: `${state.config.owner}/${state.config.repo}`,
    summary: calculateSummary(),
    records: state.records
  }, null, 2);

  const metadata = {
    name: fileName,
    mimeType: 'application/json'
  };

  const boundary = '-------314159265358979323846';
  const delimiter = `\r\n--${boundary}\r\n`;
  const closeDelim = `\r\n--${boundary}--`;

  const multipartBody =
    delimiter +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) +
    delimiter +
    'Content-Type: application/json\r\n\r\n' +
    backupPayload +
    closeDelim;

  try {
    showToast('Uploading backup to Google Drive...');
    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary="${boundary}"`
        },
        body: multipartBody
      }
    );

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Drive upload failed (${res.status})`);
    }

    showToast(`Saved "${fileName}" to your Google Drive!`);
  } catch (err) {
    console.error(err);
    showToast(`Google Drive Backup Error: ${err.message}`, 'error');
  }
}

// ============================================================================
// 6. LOCAL EXPORT FALLBACKS (JSON & CSV)
// ============================================================================

function downloadLocalJson() {
  const dateStr = new Date().toISOString().split('T')[0];
  const blob = new Blob([JSON.stringify(state.records, null, 2)], { type: 'application/json' });
  triggerDownload(blob, `balance-backup-${dateStr}.json`);
}

function downloadLocalCsv() {
  const dateStr = new Date().toISOString().split('T')[0];
  const headers = ['ID', 'Name', 'Description/Note', 'Total Amount', 'Paid Amount', 'Remaining Balance', 'Status', 'Last Updated'];
  const rows = state.records.map(r => [
    r.id,
    `"${(r.name || '').replace(/"/g, '""')}"`,
    `"${(r.note || '').replace(/"/g, '""')}"`,
    r.total.toFixed(2),
    r.paid.toFixed(2),
    r.remaining.toFixed(2),
    r.status,
    r.updatedAt
  ].join(','));

  const csv = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, `balance-backup-${dateStr}.csv`);
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ============================================================================
// 7. UI RENDERING & EVENT HANDLERS
// ============================================================================

function calculateSummary() {
  let totalAmount = 0;
  let totalPaid = 0;
  let totalRemaining = 0;
  let pendingCount = 0;

  state.records.forEach(r => {
    totalAmount += Number(r.total) || 0;
    totalPaid += Number(r.paid) || 0;
    totalRemaining += Number(r.remaining) || 0;
    if ((Number(r.remaining) || 0) > 0) pendingCount++;
  });

  return { totalAmount, totalPaid, totalRemaining, pendingCount };
}

function formatCurrency(num) {
  return Number(num || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function renderAll() {
  // 1. Summary Cards
  const { totalAmount, totalPaid, totalRemaining, pendingCount } = calculateSummary();
  document.getElementById('cardTotalAmount').textContent = formatCurrency(totalAmount);
  document.getElementById('cardRecordCount').textContent = `${state.records.length} total record(s)`;

  document.getElementById('cardTotalPaid').textContent = formatCurrency(totalPaid);
  const pct = totalAmount > 0 ? Math.round((totalPaid / totalAmount) * 100) : 0;
  document.getElementById('cardPaidPercent').textContent = `${pct}% collected`;

  document.getElementById('cardTotalRemaining').textContent = formatCurrency(totalRemaining);
  document.getElementById('cardUnpaidCount').textContent = `${pendingCount} pending account(s)`;

  // 2. Filtered Table Rows
  const query = document.getElementById('searchInput').value.trim().toLowerCase();
  const statusFilter = document.getElementById('statusFilter').value;

  const filtered = state.records.filter(r => {
    const matchesStatus = statusFilter === 'ALL' || r.status === statusFilter;
    const matchesQuery =
      !query ||
      r.name.toLowerCase().includes(query) ||
      (r.note && r.note.toLowerCase().includes(query)) ||
      r.id.toLowerCase().includes(query);
    return matchesStatus && matchesQuery;
  });

  const tbody = document.getElementById('recordsTableBody');
  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" class="py-10 text-center text-slate-400">
          No matching records found.
        </td>
      </tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(r => {
    const badgeClass =
      r.status === 'Paid'
        ? 'bg-emerald-100 text-emerald-800'
        : r.status === 'Partial'
        ? 'bg-amber-100 text-amber-800'
        : 'bg-rose-100 text-rose-800';

    const formattedDate = r.updatedAt
      ? new Date(r.updatedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
      : '-';

    return `
      <tr class="hover:bg-slate-50 transition">
        <td class="py-3.5 px-4 font-mono text-xs text-slate-500">${escapeHtml(r.id)}</td>
        <td class="py-3.5 px-4 font-semibold text-slate-900">${escapeHtml(r.name)}</td>
        <td class="py-3.5 px-4 text-slate-600 max-w-xs truncate">${escapeHtml(r.note || '—')}</td>
        <td class="py-3.5 px-4 text-right font-medium">${formatCurrency(r.total)}</td>
        <td class="py-3.5 px-4 text-right text-emerald-700 font-medium">${formatCurrency(r.paid)}</td>
        <td class="py-3.5 px-4 text-right font-bold ${r.remaining > 0 ? 'text-rose-600' : 'text-slate-500'}">
          ${formatCurrency(r.remaining)}
        </td>
        <td class="py-3.5 px-4 text-center">
          <span class="px-2.5 py-1 rounded-full text-xs font-semibold ${badgeClass}">
            ${r.status}
          </span>
        </td>
        <td class="py-3.5 px-4 text-xs text-slate-500">${formattedDate}</td>
        <td class="py-3.5 px-4 text-right whitespace-nowrap space-x-2">
          ${r.remaining > 0 ? `
            <button onclick="quickMarkPaid('${r.id}')" title="Mark Full Paid"
              class="text-xs font-medium text-emerald-600 hover:underline">
              Settle
            </button>` : ''}
          <button onclick="openEditRecordModal('${r.id}')"
            class="text-xs font-medium text-indigo-600 hover:underline">
            Edit
          </button>
          <button onclick="deleteRecord('${r.id}')"
            class="text-xs font-medium text-rose-600 hover:underline">
            Delete
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setUnsaved(flag) {
  state.hasUnsaved = flag;
  const banner = document.getElementById('unsavedBanner');
  if (flag) {
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }
}

function setSyncBadge(text, classes) {
  const badge = document.getElementById('syncStatusBadge');
  badge.textContent = text;
  badge.className = `text-xs font-medium px-2.5 py-1 rounded-full ${classes}`;
}

function showToast(msg, type = 'info') {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.className = `fixed bottom-5 right-5 z-50 max-w-sm text-sm px-4 py-3 rounded-xl shadow-lg text-white ${
    type === 'error' ? 'bg-rose-600' : 'bg-slate-900'
  }`;
  toast.classList.remove('hidden');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => toast.classList.add('hidden'), 4000);
}

// ============================================================================
// 8. MODAL & FORM BINDINGS
// ============================================================================

function openAddRecordModal() {
  document.getElementById('recordModalTitle').textContent = 'Add New Record';
  document.getElementById('editRecordId').value = '';
  document.getElementById('fieldName').value = '';
  document.getElementById('fieldNote').value = '';
  document.getElementById('fieldTotal').value = '';
  document.getElementById('fieldPaid').value = '0';
  updateRecordPreview();
  document.getElementById('recordModal').classList.remove('hidden');
}

window.openEditRecordModal = function(id) {
  const rec = state.records.find(r => r.id === id);
  if (!rec) return;
  document.getElementById('recordModalTitle').textContent = `Edit Record (${rec.id})`;
  document.getElementById('editRecordId').value = rec.id;
  document.getElementById('fieldName').value = rec.name;
  document.getElementById('fieldNote').value = rec.note || '';
  document.getElementById('fieldTotal').value = rec.total;
  document.getElementById('fieldPaid').value = rec.paid;
  updateRecordPreview();
  document.getElementById('recordModal').classList.remove('hidden');
};

function closeRecordModal() {
  document.getElementById('recordModal').classList.add('hidden');
}

function updateRecordPreview() {
  const total = document.getElementById('fieldTotal').value;
  const paid = document.getElementById('fieldPaid').value;
  const { remaining, status } = computeRecordFields(total, paid);

  document.getElementById('previewRemaining').textContent = formatCurrency(remaining);
  const badge = document.getElementById('previewStatus');
  badge.textContent = status;
  badge.className = 'px-2.5 py-0.5 rounded-full text-xs font-semibold ' + (
    status === 'Paid'
      ? 'bg-emerald-100 text-emerald-700'
      : status === 'Partial'
      ? 'bg-amber-100 text-amber-700'
      : 'bg-rose-100 text-rose-700'
  );
}

function openSettingsModal() {
  document.getElementById('cfgOwner').value = state.config.owner || '09ece09';
  document.getElementById('cfgRepo').value = state.config.repo || 'balance-sheet-data';
  document.getElementById('cfgPath').value = state.config.path || 'data.json';
  document.getElementById('cfgToken').value = state.config.token || '';
  document.getElementById('cfgPassphrase').value = state.config.passphrase || '';
  document.getElementById('cfgGoogleClientId').value = state.config.googleClientId || '';
  document.getElementById('settingsModal').classList.remove('hidden');
}

function closeSettingsModal() {
  document.getElementById('settingsModal').classList.add('hidden');
}

function bindEvents() {
  // Header Buttons
  document.getElementById('loadBtn').addEventListener('click', fetchFromGitHub);
  document.getElementById('syncBtn').addEventListener('click', saveToGitHub);
  document.getElementById('bannerSyncBtn').addEventListener('click', saveToGitHub);
  document.getElementById('driveBackupBtn').addEventListener('click', backupToGoogleDrive);
  document.getElementById('openSettingsBtn').addEventListener('click', openSettingsModal);

  // Export Dropdown
  const exportMenuBtn = document.getElementById('exportMenuBtn');
  const exportDropdown = document.getElementById('exportDropdown');
  exportMenuBtn.addEventListener('click', () => exportDropdown.classList.toggle('hidden'));
  document.addEventListener('click', (e) => {
    if (!exportMenuBtn.contains(e.target) && !exportDropdown.contains(e.target)) {
      exportDropdown.classList.add('hidden');
    }
  });
  document.getElementById('exportJsonBtn').addEventListener('click', () => {
    exportDropdown.classList.add('hidden');
    downloadLocalJson();
  });
  document.getElementById('exportCsvBtn').addEventListener('click', () => {
    exportDropdown.classList.add('hidden');
    downloadLocalCsv();
  });

  // Search & Filter
  document.getElementById('searchInput').addEventListener('input', renderAll);
  document.getElementById('statusFilter').addEventListener('change', renderAll);

  // Record Modal
  document.getElementById('openAddModalBtn').addEventListener('click', openAddRecordModal);
  document.getElementById('closeRecordModalBtn').addEventListener('click', closeRecordModal);
  document.getElementById('cancelRecordBtn').addEventListener('click', closeRecordModal);
  document.getElementById('fieldTotal').addEventListener('input', updateRecordPreview);
  document.getElementById('fieldPaid').addEventListener('input', updateRecordPreview);

  document.getElementById('recordForm').addEventListener('submit', (e) => {
    e.preventDefault();
    upsertRecord({
      id: document.getElementById('editRecordId').value || null,
      name: document.getElementById('fieldName').value,
      note: document.getElementById('fieldNote').value,
      total: document.getElementById('fieldTotal').value,
      paid: document.getElementById('fieldPaid').value
    });
    closeRecordModal();
    showToast('Record saved locally. Click "Save & Sync to GitHub" to commit.');
  });

  // Delete Confirmation Modal
  document.getElementById('cancelDeleteBtn').addEventListener('click', closeDeleteModal);
  document.getElementById('confirmDeleteBtn').addEventListener('click', executePermanentDelete);

  // Settings Modal
  document.getElementById('closeSettingsBtn').addEventListener('click', closeSettingsModal);
  document.getElementById('cancelSettingsBtn').addEventListener('click', closeSettingsModal);

  document.getElementById('settingsForm').addEventListener('submit', (e) => {
    e.preventDefault();
    state.config = {
      owner: document.getElementById('cfgOwner').value.trim(),
      repo: document.getElementById('cfgRepo').value.trim(),
      path: document.getElementById('cfgPath').value.trim() || 'data.json',
      token: document.getElementById('cfgToken').value.trim(),
      passphrase: document.getElementById('cfgPassphrase').value,
      googleClientId: document.getElementById('cfgGoogleClientId').value.trim()
    };
    saveConfigToStorage();
    closeSettingsModal();
    fetchFromGitHub();
  });

  document.getElementById('clearSettingsBtn').addEventListener('click', () => {
    if (!confirm('Remove saved GitHub token and settings from this browser?')) return;
    localStorage.removeItem(STORAGE_KEY);
    state.config.token = '';
    state.config.passphrase = '';
    state.config.googleClientId = '';
    closeSettingsModal();
    showToast('Saved credentials cleared from browser.');
  });
}