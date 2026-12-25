/* ==========================================================
   Absensi QR — Main Application Logic
   Vanilla JS, Mobile-First, Offline-Resilient
   ========================================================== */

(function () {
  'use strict';

  // ---------- CONSTANTS ----------
  const DEFAULT_API_URL =
    'https://script.google.com/macros/s/AKfycbySgAVYUaXJYu2UmwUSCOrKm9dPDl8TpIQKz7ENsnAw2YU7Eu3LpCU4SNgidSW-IAM5/exec';
  const DEFAULT_SHEET_URL =
    'https://docs.google.com/spreadsheets/d/17d1Q-evorYBJhFULGoehW6VfyiXxcSrOtksvmDh_h5A/edit';

  const TOTAL_GROUPS = 12;
  const STUDENTS_PER_GROUP = 30;
  const STATUS_OPTIONS = ['Hadir', 'Izin', 'Sakit', 'Alpa'];
  const SCAN_COOLDOWN_MS = 2500;
  const API_TIMEOUT_MS = 12000;

  const STORAGE_KEYS = {
    settings: 'absenmatika_qr_settings_v1',
    students: 'dataSiswa',
    studentsLegacy: 'absenmatika_qr_students_v1',
    lastSyncAt: 'absenmatika_qr_last_sync_v1',
    classLabels: 'absenmatika_qr_class_labels_v1',
    attendance: 'absenmatika_qr_attendance_v1',
    offlineQueue: 'absenmatika_qr_offline_queue_v1',
    prefs: 'absenmatika_qr_prefs_v1',
  };

  // A, B, C, ..., Z, Aa, Ab, Ac, Ad (30 placeholder names)
  const PLACEHOLDER_NAMES = [
    ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)),
    'Aa',
    'Ab',
    'Ac',
    'Ad',
  ];

  // ---------- STATE ----------
  const state = {
    settings: {
      apiUrl: DEFAULT_API_URL,
      sheetUrl: DEFAULT_SHEET_URL,
    },
    prefs: {
      soundEnabled: true,
      blankNameMode: false,
      activeTab: 'scan',
      activeGroup: 'Kelompok 1',
      scanFilterMode: 'active', // 'active' | 'all'
    },
    students: [],
    classLabels: {},
    attendance: {}, // { [YYYY-MM-DD]: { [studentId]: { id, kelas, nama, status, timestamp, synced } } }
    offlineQueue: [], // [{ uid, kind: 'absen'|'updateNama', date?, payload }]
    dirtyIds: new Set(),
    connectionStatus: 'checking', // 'online' | 'offline' | 'syncing'
    lastSyncAt: null, // ISO timestamp string
    isSyncing: false,
    lastTestMessage: '',
    html5QrCode: null,
    isCameraRunning: false,
    isCameraBusy: false,
    lastScannedMap: new Map(), // { [id]: timestampMs }
    audioCtx: null,
  };

  // ---------- DOM REFERENCES ----------
  const dom = {};

  function cacheDom() {
    const ids = [
      'headerSubtitle', 'statusBadgeBtn', 'statusBadgeText', 'lastSyncTimeText', 'headerSyncBtn', 'openSettingsBtn',
      'offlineQueueBanner', 'offlineQueueText', 'retryQueueBtn',
      // Scan tab
      'scanTodayDate', 'scanKelasSelect', 'scanProgressCount', 'scanProgressTotal',
      'scannerShell', 'qrReader', 'scannerPlaceholder', 'cameraErrorBox',
      'toggleCameraBtn', 'cameraBtnIcon', 'cameraBtnText',
      'soundToggleBtn', 'soundOnIcon', 'soundOffIcon',
      'manualScanForm', 'manualIdInput',
      'lastScanCard', 'lastScanBadge', 'lastScanId', 'lastScanTime', 'lastScanName', 'lastScanKelas',
      'scanFilterActiveBtn', 'scanFilterAllBtn',
      'scanStatHadir', 'scanStatIzin', 'scanStatSakit', 'scanStatAlpa',
      'recentScanList',
      // Data Siswa tab
      'syncSiswaBtn', 'saveAllSiswaBtn', 'saveAllBtnText',
      'siswaKelasSelect', 'kelasLabelInput', 'saveKelasLabelBtn', 'resetKelasLabelBtn',
      'toggleBulkBtn', 'bulkEditPanel', 'bulkFirstId', 'bulkLineCount', 'bulkTextarea', 'applyBulkBtn', 'clearBulkBtn',
      'dirtyStatusBar', 'dirtyStatusText', 'siswaTableBody',
      // Cetak ID Card tab
      'printCardsBtn', 'cetakKelasSelect', 'blankNameToggle', 'blankNameModeHint',
      'qrLibErrorBox', 'idCardPrintArea',
      // Rekap tab
      'exportCsvBtn', 'openSpreadsheetLink',
      'rekapKelasSelect', 'rekapDateInput', 'rekapSearchInput',
      'rekapTotalHadir', 'rekapTotalIzin', 'rekapTotalSakit', 'rekapTotalAlpa',
      'rekapPersentase', 'rekapPctBar', 'rekapSummaryText', 'rekapTableBody',
      // Settings modal
      'settingsModal', 'closeSettingsBtn', 'cancelSettingsBtn', 'saveSettingsBtn',
      'modalConnBox', 'modalConnTitle', 'modalConnDesc',
      'apiUrlInput', 'sheetUrlInput', 'testApiBtn', 'resetUrlsBtn',
      'modalQueueInfo', 'modalRetryQueueBtn',
      // Toast
      'toastContainer',
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });
  }

  // ---------- UTILITY HELPERS ----------
  function getTodayDateString() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function formatDisplayDate(dateStr) {
    try {
      const [y, m, d] = dateStr.split('-').map(Number);
      const date = new Date(y, m - 1, d);
      return date.toLocaleDateString('id-ID', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    } catch {
      return dateStr;
    }
  }

  function formatTime(isoOrDate) {
    try {
      const dt = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
      return dt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '--:--';
    }
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getGroupList() {
    const unique = [];
    const seen = new Set();
    for (const s of state.students) {
      const k = String(s.kelas || '').trim();
      if (k && !seen.has(k)) {
        seen.add(k);
        unique.push(k);
      }
    }
    return unique.length > 0
      ? unique
      : Array.from({ length: TOTAL_GROUPS }, (_, i) => `Kelompok ${i + 1}`);
  }

  function getGroupLabel(kelasKey) {
    const custom = (state.classLabels[kelasKey] || '').trim();
    return custom ? custom : kelasKey;
  }

  function getGroupOptionText(kelasKey) {
    const custom = (state.classLabels[kelasKey] || '').trim();
    return custom ? `${custom} (${kelasKey})` : kelasKey;
  }

  function makeStudentId(groupIndex1Based, seatIndex1Based) {
    const k = String(groupIndex1Based).padStart(2, '0');
    const n = String(seatIndex1Based).padStart(2, '0');
    return `K${k}-${n}`;
  }

  function generateDefaultStudents() {
    const list = [];
    for (let g = 1; g <= TOTAL_GROUPS; g++) {
      const kelas = `Kelompok ${g}`;
      for (let s = 1; s <= STUDENTS_PER_GROUP; s++) {
        list.push({
          id: makeStudentId(g, s),
          kelas,
          nama: PLACEHOLDER_NAMES[s - 1] || `Siswa ${s}`,
        });
      }
    }
    return list;
  }

  function normalizeStudentId(raw) {
    if (!raw) return '';
    const cleaned = String(raw).trim().toUpperCase().replace(/\s+/g, '');
    // Match K01-01 or K1-1 or K0101
    const m = cleaned.match(/^K(\d{1,2})[-_]?(\d{1,2})$/);
    if (!m) return cleaned;
    const g = Number(m[1]);
    const s = Number(m[2]);
    if (g >= 1 && g <= TOTAL_GROUPS && s >= 1 && s <= STUDENTS_PER_GROUP) {
      return makeStudentId(g, s);
    }
    return cleaned;
  }

  function normalizeKelasName(raw, idFallback) {
    const str = String(raw ?? '').trim();
    if (str) return str;
    const idMatch = String(idFallback || '').match(/^K(\d{2})-/);
    if (idMatch) {
      const num = Number(idMatch[1]);
      if (num >= 1 && num <= TOTAL_GROUPS) {
        return `Kelompok ${num}`;
      }
    }
    return 'Kelompok 1';
  }

  function findStudentById(id) {
    return state.students.find((s) => s.id === id) || null;
  }

  function getStudentsByGroup(kelasKey) {
    return state.students.filter((s) => s.kelas === kelasKey);
  }

  function getTodayRecords() {
    const today = getTodayDateString();
    if (!state.attendance[today]) state.attendance[today] = {};
    return state.attendance[today];
  }

  function readStorage(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      console.warn('localStorage write failed:', err);
    }
  }

  // ---------- STORAGE INIT ----------
  function loadState() {
    const savedSettings = readStorage(STORAGE_KEYS.settings, {});
    state.settings = {
      apiUrl: (savedSettings.apiUrl || DEFAULT_API_URL).trim(),
      sheetUrl: (savedSettings.sheetUrl || DEFAULT_SHEET_URL).trim(),
    };

    const savedPrefs = readStorage(STORAGE_KEYS.prefs, {});
    state.prefs = {
      ...state.prefs,
      ...savedPrefs,
    };

    const savedStudents =
      readStorage(STORAGE_KEYS.students, null) ||
      readStorage(STORAGE_KEYS.studentsLegacy, null);
    if (Array.isArray(savedStudents) && savedStudents.length > 0) {
      state.students = normalizeIncomingStudents(savedStudents, { preserveDirty: false });
      writeStorage(STORAGE_KEYS.students, state.students);
    } else {
      state.students = generateDefaultStudents();
      writeStorage(STORAGE_KEYS.students, state.students);
    }

    state.lastSyncAt = readStorage(STORAGE_KEYS.lastSyncAt, null);
    state.classLabels = readStorage(STORAGE_KEYS.classLabels, {});
    state.attendance = readStorage(STORAGE_KEYS.attendance, {});
    state.offlineQueue = readStorage(STORAGE_KEYS.offlineQueue, []);
  }

  function normalizeIncomingStudents(incomingList, opts = {}) {
    const preserveDirty = Boolean(opts.preserveDirty);
    const localMap = new Map(state.students.map((s) => [s.id, s]));
    const pendingNameIds = new Set(
      state.offlineQueue
        .filter((item) => item.kind === 'updateNama')
        .map((item) => item.payload.id)
    );

    const normalized = [];
    const seenIds = new Set();

    incomingList.forEach((item) => {
      if (!item) return;
      const id = normalizeStudentId(item.id ?? item.ID ?? item.Id);
      if (!id || seenIds.has(id)) return;
      seenIds.add(id);

      const localExisting = localMap.get(id);
      const rawName = item.nama ?? item.Nama_Siswa ?? item.nama_siswa ?? item.Nama ?? item.name;
      const incomingName =
        rawName !== undefined && String(rawName).trim() !== ''
          ? String(rawName).trim()
          : localExisting?.nama || id;

      // Preserve exact class/tab name returned by Google Sheets API (e.g., "7A", "7B")
      const kelas = normalizeKelasName(item.kelas ?? item.Kelas, id);

      // Keep unsaved local name edits intact during background auto-sync
      const shouldKeepLocalName =
        preserveDirty &&
        localExisting &&
        (state.dirtyIds.has(id) || pendingNameIds.has(id));

      normalized.push({
        id,
        kelas,
        nama: shouldKeepLocalName ? localExisting.nama : incomingName,
      });
    });

    if (normalized.length > 0) {
      return normalized;
    }
    return state.students.length > 0 ? state.students : generateDefaultStudents();
  }

  function persistLastSyncAt(isoStr) {
    state.lastSyncAt = isoStr;
    writeStorage(STORAGE_KEYS.lastSyncAt, isoStr);
    updateLastSyncUI();
  }

  function updateLastSyncUI() {
    if (!dom.lastSyncTimeText) return;
    if (!state.lastSyncAt) {
      dom.lastSyncTimeText.textContent = 'Belum sync';
      return;
    }
    const timeStr = formatTime(state.lastSyncAt);
    dom.lastSyncTimeText.textContent = `Terakhir sync: ${timeStr}`;
  }

  function updateHeaderSubtitle() {
    if (!dom.headerSubtitle) return;
    const groupCount = getGroupList().length;
    dom.headerSubtitle.textContent = `Absensi Matematika • ${groupCount} Kelas`;
  }

  function persistStudents() {
    writeStorage(STORAGE_KEYS.students, state.students);
  }

  function persistAttendance() {
    writeStorage(STORAGE_KEYS.attendance, state.attendance);
  }

  function persistQueue() {
    writeStorage(STORAGE_KEYS.offlineQueue, state.offlineQueue);
    updateQueueUI();
  }

  function persistSettings() {
    writeStorage(STORAGE_KEYS.settings, state.settings);
    if (dom.openSpreadsheetLink) {
      dom.openSpreadsheetLink.href = state.settings.sheetUrl || DEFAULT_SHEET_URL;
    }
  }

  function persistPrefs() {
    writeStorage(STORAGE_KEYS.prefs, state.prefs);
  }

  function persistClassLabels() {
    writeStorage(STORAGE_KEYS.classLabels, state.classLabels);
  }

  // ---------- TOAST & AUDIO FEEDBACK ----------
  function showToast(message, type = 'info', duration = 3000) {
    if (!dom.toastContainer) return;
    const el = document.createElement('div');
    el.className = `toast is-${type}`;
    el.textContent = message;
    dom.toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, duration);
  }

  function ensureAudioContext() {
    if (!state.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        state.audioCtx = new AudioCtx();
      }
    }
    if (state.audioCtx && state.audioCtx.state === 'suspended') {
      state.audioCtx.resume().catch(() => {});
    }
    return state.audioCtx;
  }

  function playBeep(kind = 'success') {
    if (!state.prefs.soundEnabled) return;
    try {
      const ctx = ensureAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      if (kind === 'success') {
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, now);
        osc.frequency.setValueAtTime(1180, now + 0.065);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.22, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
        osc.start(now);
        osc.stop(now + 0.17);
      } else {
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(240, now);
        gain.gain.setValueAtTime(0.14, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc.start(now);
        osc.stop(now + 0.23);
      }
    } catch {
      // Ignore audio errors on restricted devices
    }
  }

  function triggerVibrate(ms = 60) {
    if (navigator.vibrate) {
      try {
        navigator.vibrate(ms);
      } catch {
        // Ignore
      }
    }
  }

  // ---------- CONNECTION STATUS UI ----------
  function setConnectionStatus(status, desc = '') {
    state.connectionStatus = status;
    if (desc) state.lastTestMessage = desc;

    const pill = dom.statusBadgeBtn;
    const text = dom.statusBadgeText;
    if (pill && text) {
      pill.classList.remove('is-online', 'is-offline', 'is-syncing');
      if (status === 'online') {
        pill.classList.add('is-online');
        text.textContent = 'Terhubung';
      } else if (status === 'syncing') {
        pill.classList.add('is-syncing');
        text.textContent = 'Menyinkronkan...';
      } else {
        pill.classList.add('is-offline');
        text.textContent = 'Mode Offline Lokal';
      }
    }

    if (dom.modalConnBox && dom.modalConnTitle && dom.modalConnDesc) {
      dom.modalConnBox.classList.remove('is-online', 'is-offline');
      if (status === 'online') {
        dom.modalConnBox.classList.add('is-online');
        dom.modalConnTitle.textContent = 'Terhubung ke Google Apps Script';
      } else if (status === 'syncing') {
        dom.modalConnTitle.textContent = 'Sedang menghubungi server...';
      } else {
        dom.modalConnBox.classList.add('is-offline');
        dom.modalConnTitle.textContent = 'Mode Offline Lokal';
      }
      if (desc) dom.modalConnDesc.textContent = desc;
    }
  }

  function updateQueueUI() {
    const count = state.offlineQueue.length;
    if (dom.offlineQueueBanner && dom.offlineQueueText) {
      if (count > 0) {
        dom.offlineQueueBanner.classList.remove('hidden');
        dom.offlineQueueText.textContent = `${count} data belum terkirim ke Spreadsheet (tersimpan aman di perangkat).`;
      } else {
        dom.offlineQueueBanner.classList.add('hidden');
      }
    }
    if (dom.modalQueueInfo && dom.modalRetryQueueBtn) {
      dom.modalQueueInfo.textContent = `Antrean offline: ${count} data`;
      dom.modalRetryQueueBtn.classList.toggle('hidden', count === 0);
    }
  }

  // ---------- API LAYER ----------
  async function fetchWithTimeout(url, options = {}, timeoutMs = API_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  async function apiGetSiswa(customUrl = null) {
    const baseUrl = (customUrl ?? state.settings.apiUrl).trim();
    if (!baseUrl) {
      throw new Error('URL Web App Google Apps Script masih kosong.');
    }
    const separator = baseUrl.includes('?') ? '&' : '?';
    const url = `${baseUrl}${separator}action=getSiswa&t=${Date.now()}`;

    const started = performance.now();
    const res = await fetchWithTimeout(url, { method: 'GET', cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} dari server.`);
    }
    const json = await res.json();
    const elapsed = Math.round(performance.now() - started);

    if (!json || (json.status && String(json.status).toLowerCase() !== 'ok' && json.status !== 'success')) {
      throw new Error(json?.message || 'Format respons API tidak valid.');
    }
    if (!Array.isArray(json.data)) {
      throw new Error('Data siswa dari server bukan array.');
    }
    return { data: json.data, elapsed };
  }

  async function apiPost(payload) {
    const url = (state.settings.apiUrl || '').trim();
    if (!url) throw new Error('URL Web App kosong.');

    // Use text/plain to avoid CORS preflight failures on Google Apps Script Web App
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const text = await res.text();
    try {
      const json = JSON.parse(text);
      if (json && json.status && String(json.status).toLowerCase() === 'error') {
        throw new Error(json.message || 'Server mengembalikan error.');
      }
      return json;
    } catch (err) {
      // If Apps Script redirected and returned plain ok text, accept non-error text
      if (err.message && err.message.startsWith('Server')) throw err;
      return { status: 'ok', raw: text };
    }
  }

  function setSyncButtonsLoading(loading) {
    if (dom.syncSiswaBtn) dom.syncSiswaBtn.disabled = loading;
    if (dom.headerSyncBtn) {
      dom.headerSyncBtn.disabled = loading;
      dom.headerSyncBtn.classList.toggle('is-spinning', loading);
    }
  }

  async function syncSiswaFromServer(silent = false) {
    if (state.isSyncing) return false;
    state.isSyncing = true;

    const prevGroups = getGroupList();
    const prevActiveGroup = state.prefs.activeGroup;
    const prevGroupIndex = prevGroups.indexOf(prevActiveGroup);

    setConnectionStatus('syncing', 'Mengambil data terbaru dari Google Spreadsheet...');
    setSyncButtonsLoading(true);

    try {
      const { data, elapsed } = await apiGetSiswa();
      state.students = normalizeIncomingStudents(data, { preserveDirty: silent });
      if (!silent) {
        state.dirtyIds.clear();
      }
      persistStudents();

      // If a class/tab name changed in Google Sheets (e.g., "Kelompok 1" -> "7A"),
      // keep the user on the corresponding class automatically.
      const nextGroups = getGroupList();
      if (!nextGroups.includes(state.prefs.activeGroup)) {
        const replacement =
          (prevGroupIndex >= 0 && nextGroups[prevGroupIndex]) || nextGroups[0];
        if (replacement) {
          state.prefs.activeGroup = replacement;
          persistPrefs();
        }
      }

      persistLastSyncAt(new Date().toISOString());
      renderAllViews();
      setConnectionStatus('online', `Berhasil tersambung (${state.students.length} data siswa, ${elapsed} ms).`);
      if (!silent) {
        showToast(`Sinkronisasi berhasil (${state.students.length} siswa dari ${nextGroups.length} kelas).`, 'success');
      }
      return true;
    } catch (err) {
      console.warn('Sync siswa gagal:', err);
      setConnectionStatus(
        'offline',
        `Gagal terhubung ke API (${err.message}). Menggunakan cache data lokal.`
      );
      if (!silent) {
        showToast('Tidak dapat terhubung ke Spreadsheet. Data lokal tetap digunakan.', 'warning', 3800);
      }
      return false;
    } finally {
      state.isSyncing = false;
      setSyncButtonsLoading(false);
    }
  }

  function enqueueOffline(entry) {
    const uid = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    // Deduplicate same attendance student+date or same updateNama id
    if (entry.kind === 'absen') {
      state.offlineQueue = state.offlineQueue.filter(
        (item) => !(item.kind === 'absen' && item.date === entry.date && item.payload.id === entry.payload.id)
      );
    } else if (entry.kind === 'updateNama') {
      state.offlineQueue = state.offlineQueue.filter(
        (item) => !(item.kind === 'updateNama' && item.payload.id === entry.payload.id)
      );
    }
    state.offlineQueue.push({ uid, ...entry });
    persistQueue();
  }

  async function flushOfflineQueue() {
    if (state.offlineQueue.length === 0) return;
    const items = [...state.offlineQueue];
    const remaining = [];
    let sentCount = 0;

    setConnectionStatus('syncing', `Mengirim ${items.length} antrean offline...`);

    for (const item of items) {
      try {
        await apiPost(item.payload);
        sentCount++;
        if (item.kind === 'absen' && item.date && state.attendance[item.date]?.[item.payload.id]) {
          state.attendance[item.date][item.payload.id].synced = true;
        }
        if (item.kind === 'updateNama') {
          state.dirtyIds.delete(item.payload.id);
        }
      } catch {
        remaining.push(item);
      }
    }

    state.offlineQueue = remaining;
    persistAttendance();
    persistQueue();
    renderScanList();
    renderSiswaTable();
    renderRekap();

    if (remaining.length === 0) {
      setConnectionStatus('online', `Semua antrean offline (${sentCount} data) berhasil terkirim.`);
      showToast(`${sentCount} data antrean berhasil dikirim ke Spreadsheet!`, 'success');
    } else {
      setConnectionStatus('offline', `${sentCount} terkirim, ${remaining.length} masih menunggu koneksi.`);
      showToast(`${remaining.length} data masih tersimpan lokal (koneksi terputus).`, 'warning');
    }
  }

  // ---------- NAVIGATION ----------
  function switchTab(tabName) {
    state.prefs.activeTab = tabName;
    persistPrefs();

    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('is-active', panel.id === `tab-${tabName}`);
    });
    document.querySelectorAll('.nav-tab, .bottom-nav-btn').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tab === tabName);
    });

    // Release camera cleanly when leaving Scan tab
    if (tabName !== 'scan' && state.isCameraRunning) {
      stopCamera();
    }

    if (tabName === 'siswa') {
      renderSiswaTable();
    } else if (tabName === 'cetak') {
      renderIdCards();
    } else if (tabName === 'rekap') {
      renderRekap();
    } else if (tabName === 'scan') {
      renderScanList();
    }

    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // ---------- DROPDOWN POPULATION ----------
  function populateGroupSelects() {
    const groups = getGroupList();
    if (!groups.includes(state.prefs.activeGroup)) {
      state.prefs.activeGroup = groups[0] || 'Kelompok 1';
    }
    const active = state.prefs.activeGroup;
    updateHeaderSubtitle();

    [dom.scanKelasSelect, dom.siswaKelasSelect, dom.cetakKelasSelect].forEach((sel) => {
      if (!sel) return;
      const prev = sel.value;
      sel.innerHTML = groups
        .map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(getGroupOptionText(g))}</option>`)
        .join('');
      sel.value = groups.includes(prev) ? prev : active;
    });

    if (dom.rekapKelasSelect) {
      const prevRekap = dom.rekapKelasSelect.value;
      dom.rekapKelasSelect.innerHTML =
        `<option value="ALL">Semua Kelas (${state.students.length} Siswa)</option>` +
        groups
          .map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(getGroupOptionText(g))}</option>`)
          .join('');
      dom.rekapKelasSelect.value =
        prevRekap === 'ALL' || groups.includes(prevRekap) ? prevRekap : active;
    }

    syncLabelEditorInput();
  }

  function syncLabelEditorInput() {
    const group = dom.siswaKelasSelect?.value || state.prefs.activeGroup;
    if (dom.kelasLabelInput) {
      dom.kelasLabelInput.value = state.classLabels[group] || '';
      dom.kelasLabelInput.placeholder = `Label untuk ${group} (misal: VII-A)`;
    }
    if (dom.bulkFirstId) {
      const students = getStudentsByGroup(group);
      dom.bulkFirstId.textContent = students[0]?.id || 'K01-01';
    }
  }

  // ---------- TAB 1: SCAN ABSENSI ----------
  function updateSoundUI() {
    const on = Boolean(state.prefs.soundEnabled);
    if (dom.soundOnIcon && dom.soundOffIcon && dom.soundToggleBtn) {
      dom.soundOnIcon.classList.toggle('hidden', !on);
      dom.soundOffIcon.classList.toggle('hidden', on);
      dom.soundToggleBtn.setAttribute('aria-pressed', String(on));
      dom.soundToggleBtn.title = on
        ? 'Suara beep aktif (klik untuk matikan)'
        : 'Suara beep nonaktif (klik untuk nyalakan)';
    }
  }

  function showCameraError(msg) {
    if (!dom.cameraErrorBox) return;
    if (msg) {
      dom.cameraErrorBox.textContent = msg;
      dom.cameraErrorBox.classList.remove('hidden');
    } else {
      dom.cameraErrorBox.classList.add('hidden');
    }
  }

  function updateCameraButtonUI(running) {
    if (!dom.toggleCameraBtn || !dom.cameraBtnText || !dom.cameraBtnIcon) return;
    dom.toggleCameraBtn.classList.toggle('is-danger', running);
    dom.cameraBtnText.textContent = running ? 'Hentikan Kamera' : 'Mulai Kamera';
    dom.cameraBtnIcon.innerHTML = running
      ? '<rect x="6" y="6" width="12" height="12" rx="2"></rect>'
      : '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
    dom.scannerPlaceholder.classList.toggle('hidden', running);
    dom.scannerShell.classList.toggle('is-scanning', running);
  }

  async function startCamera() {
    if (state.isCameraBusy || state.isCameraRunning) return;
    showCameraError('');

    if (typeof window.Html5Qrcode === 'undefined') {
      showCameraError(
        'Library kamera (html5-qrcode) belum termuat. Periksa koneksi internet Anda atau gunakan input manual/scanner USB.'
      );
      return;
    }

    ensureAudioContext();
    state.isCameraBusy = true;
    dom.toggleCameraBtn.disabled = true;
    dom.cameraBtnText.textContent = 'Membuka kamera...';

    try {
      if (!state.html5QrCode) {
        state.html5QrCode = new window.Html5Qrcode('qrReader');
      }

      const config = {
        fps: 12,
        qrbox: (viewfinderWidth, viewfinderHeight) => {
          const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
          const size = Math.max(180, Math.min(260, Math.floor(minEdge * 0.72)));
          return { width: size, height: size };
        },
        aspectRatio: 1.0,
      };

      const onDecoded = (decodedText) => {
        handleDecodedId(decodedText, 'camera');
      };

      try {
        await state.html5QrCode.start(
          { facingMode: 'environment' },
          config,
          onDecoded,
          () => {}
        );
      } catch {
        // Fallback to first available camera (laptop webcams, etc.)
        const cameras = await window.Html5Qrcode.getCameras();
        if (!cameras || cameras.length === 0) {
          throw new Error('Tidak ada kamera terdeteksi di perangkat ini.');
        }
        const preferred =
          cameras.find((c) => /back|rear|environment|belakang/i.test(c.label)) || cameras[0];
        await state.html5QrCode.start(preferred.id, config, onDecoded, () => {});
      }

      state.isCameraRunning = true;
      updateCameraButtonUI(true);
    } catch (err) {
      console.error('Camera start error:', err);
      state.isCameraRunning = false;
      updateCameraButtonUI(false);
      showCameraError(
        `Kamera tidak dapat dimulai: ${err?.message || err}. Pastikan izin kamera diizinkan dan halaman dibuka melalui HTTPS atau localhost.`
      );
    } finally {
      state.isCameraBusy = false;
      dom.toggleCameraBtn.disabled = false;
    }
  }

  async function stopCamera() {
    if (state.isCameraBusy || !state.isCameraRunning || !state.html5QrCode) {
      updateCameraButtonUI(false);
      return;
    }
    state.isCameraBusy = true;
    dom.toggleCameraBtn.disabled = true;

    try {
      await state.html5QrCode.stop();
      await state.html5QrCode.clear();
    } catch (err) {
      console.warn('Camera stop warning:', err);
    } finally {
      state.isCameraRunning = false;
      state.isCameraBusy = false;
      dom.toggleCameraBtn.disabled = false;
      updateCameraButtonUI(false);
    }
  }

  function flashScannerShell() {
    if (!dom.scannerShell) return;
    dom.scannerShell.classList.add('scan-flash');
    setTimeout(() => dom.scannerShell.classList.remove('scan-flash'), 350);
  }

  async function handleDecodedId(rawText, source = 'camera') {
    const id = normalizeStudentId(rawText);
    const nowMs = Date.now();

    if (source === 'camera') {
      const last = state.lastScannedMap.get(id) || 0;
      if (nowMs - last < SCAN_COOLDOWN_MS) return;
      state.lastScannedMap.set(id, nowMs);
    }

    const student = findStudentById(id);
    if (!student) {
      playBeep('error');
      triggerVibrate(140);
      showToast(`ID "${rawText}" tidak ditemukan (gunakan K01-01 s/d K12-30).`, 'error', 3400);
      return;
    }

    playBeep('success');
    triggerVibrate(65);
    flashScannerShell();

    const activeGroup = dom.scanKelasSelect?.value || state.prefs.activeGroup;
    await recordAttendance(student, 'Hadir', getTodayDateString(), { showLastCard: true });

    if (student.kelas !== activeGroup) {
      showToast(
        `${student.nama} (${student.id}) tercatat ke ${getGroupLabel(student.kelas)}.`,
        'info',
        3400
      );
    } else {
      showToast(`✓ Hadir: ${student.nama} (${student.id})`, 'success', 2400);
    }
  }

  async function recordAttendance(student, status, dateStr = getTodayDateString(), opts = {}) {
    if (!student || !STATUS_OPTIONS.includes(status)) return;

    const nowIso = new Date().toISOString();
    if (!state.attendance[dateStr]) state.attendance[dateStr] = {};

    const entry = {
      id: student.id,
      kelas: student.kelas,
      nama: student.nama,
      status,
      timestamp: nowIso,
      synced: false,
    };

    state.attendance[dateStr][student.id] = entry;
    persistAttendance();

    if (opts.showLastCard) {
      renderLastScanCard(entry);
    }

    renderScanList();
    if (state.prefs.activeTab === 'rekap' || opts.refreshRekap) {
      renderRekap();
    }

    const payload = {
      action: 'absen',
      id: student.id,
      kelas: student.kelas,
      nama: student.nama,
      status,
    };

    try {
      await apiPost(payload);
      entry.synced = true;
      state.attendance[dateStr][student.id] = entry;
      persistAttendance();
      if (state.connectionStatus !== 'online') {
        setConnectionStatus('online', 'Koneksi aktif. Data absensi terkirim ke Spreadsheet.');
      }
      renderScanList();
      if (state.prefs.activeTab === 'rekap' || opts.refreshRekap) {
        renderRekap();
      }
    } catch (err) {
      console.warn('POST absen failed, queued offline:', err);
      enqueueOffline({ kind: 'absen', date: dateStr, payload });
      setConnectionStatus('offline', 'Data absensi disimpan lokal dan menunggu koneksi.');
    }
  }

  function renderLastScanCard(entry) {
    if (!dom.lastScanCard || !entry) return;
    dom.lastScanCard.classList.remove('hidden');
    dom.lastScanBadge.textContent = entry.status;
    dom.lastScanBadge.className = `badge badge-${entry.status.toLowerCase()}`;
    dom.lastScanId.textContent = entry.id;
    dom.lastScanTime.textContent = formatTime(entry.timestamp);
    dom.lastScanName.textContent = findStudentById(entry.id)?.nama || entry.nama;
    dom.lastScanKelas.textContent = getGroupOptionText(entry.kelas);
  }

  function renderScanList() {
    if (!dom.recentScanList) return;

    const activeGroup = dom.scanKelasSelect?.value || state.prefs.activeGroup;
    const todayRecords = getTodayRecords();

    // Update active group progress badge & mini stats using live kelas mapping
    const activeGroupTotal = getStudentsByGroup(activeGroup).length;
    const activeGroupRecords = Object.values(todayRecords).filter((r) => {
      const liveStudent = findStudentById(r.id);
      const liveKelas = liveStudent ? liveStudent.kelas : r.kelas;
      return liveKelas === activeGroup;
    });
    if (dom.scanProgressCount) {
      dom.scanProgressCount.textContent = String(activeGroupRecords.length);
    }
    if (dom.scanProgressTotal) {
      dom.scanProgressTotal.textContent = String(activeGroupTotal);
    }

    const stats = { Hadir: 0, Izin: 0, Sakit: 0, Alpa: 0 };
    activeGroupRecords.forEach((r) => {
      if (stats[r.status] !== undefined) stats[r.status]++;
    });
    if (dom.scanStatHadir) dom.scanStatHadir.textContent = stats.Hadir;
    if (dom.scanStatIzin) dom.scanStatIzin.textContent = stats.Izin;
    if (dom.scanStatSakit) dom.scanStatSakit.textContent = stats.Sakit;
    if (dom.scanStatAlpa) dom.scanStatAlpa.textContent = stats.Alpa;

    // Filter mode
    const filterMode = state.prefs.scanFilterMode || 'active';
    dom.scanFilterActiveBtn?.classList.toggle('is-active', filterMode === 'active');
    dom.scanFilterAllBtn?.classList.toggle('is-active', filterMode === 'all');

    let items = Object.values(todayRecords);
    if (filterMode === 'active') {
      items = items.filter((r) => {
        const liveStudent = findStudentById(r.id);
        const liveKelas = liveStudent ? liveStudent.kelas : r.kelas;
        return liveKelas === activeGroup;
      });
    }
    items.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    if (items.length === 0) {
      dom.recentScanList.innerHTML = `
        <div class="empty-state">
          <strong>Belum ada siswa yang di-scan hari ini</strong>
          <span>${filterMode === 'active' ? `Untuk ${escapeHtml(getGroupOptionText(activeGroup))}. ` : ''}Mulai kamera atau ketik ID siswa seperti <code>K01-01</code>.</span>
        </div>
      `;
      return;
    }

    dom.recentScanList.innerHTML = items
      .map((item) => {
        const liveStudent = findStudentById(item.id);
        const displayName = liveStudent ? liveStudent.nama : item.nama;
        const displayKelas = liveStudent ? liveStudent.kelas : item.kelas;
        const buttonsHtml = STATUS_OPTIONS.map(
          (st) =>
            `<button type="button" class="status-quick-btn ${item.status === st ? 'is-active' : ''}" data-action="quick-status" data-id="${escapeHtml(item.id)}" data-status="${st}">${st}</button>`
        ).join('');

        return `
          <div class="scan-item ${item.synced ? '' : 'is-pending'}">
            <div class="scan-item-top">
              <div class="scan-item-info">
                <div class="scan-item-name">${escapeHtml(displayName)}</div>
                <div class="scan-item-meta">
                  <span class="mono-id">${escapeHtml(item.id)}</span>
                  <span>${escapeHtml(getGroupLabel(displayKelas))}</span>
                  <span>&bull; ${escapeHtml(formatTime(item.timestamp))}</span>
                  ${item.synced ? '' : '<span class="sync-dot-label">&bull; Lokal</span>'}
                </div>
              </div>
              <span class="badge badge-${item.status.toLowerCase()}">${escapeHtml(item.status)}</span>
            </div>
            <div class="status-btn-group">${buttonsHtml}</div>
          </div>
        `;
      })
      .join('');
  }

  // ---------- TAB 2: DATA SISWA ----------
  function updateDirtyBar() {
    const count = state.dirtyIds.size;
    if (dom.dirtyStatusBar && dom.dirtyStatusText && dom.saveAllBtnText) {
      if (count > 0) {
        dom.dirtyStatusBar.classList.remove('hidden');
        dom.dirtyStatusText.textContent = `Ada ${count} perubahan nama belum disimpan ke Google Spreadsheet.`;
        dom.saveAllBtnText.textContent = `Simpan ${count} Perubahan ke Spreadsheet`;
      } else {
        dom.dirtyStatusBar.classList.add('hidden');
        dom.saveAllBtnText.textContent = 'Simpan Perubahan ke Spreadsheet';
      }
    }
  }

  function renderSiswaTable() {
    if (!dom.siswaTableBody) return;
    const group = dom.siswaKelasSelect?.value || state.prefs.activeGroup;
    const students = getStudentsByGroup(group);

    syncLabelEditorInput();
    updateDirtyBar();

    dom.siswaTableBody.innerHTML = students
      .map((s, idx) => {
        const isDirty = state.dirtyIds.has(s.id);
        return `
          <tr class="${isDirty ? 'is-dirty' : ''}" data-row-id="${escapeHtml(s.id)}">
            <td>${idx + 1}</td>
            <td>
              <span class="mono-id">${escapeHtml(s.id)}</span>
              ${isDirty ? '<span class="dirty-dot" title="Belum disimpan ke Spreadsheet"></span>' : ''}
            </td>
            <td>
              <input
                type="text"
                class="inline-name-input"
                data-id="${escapeHtml(s.id)}"
                value="${escapeHtml(s.nama)}"
                aria-label="Nama siswa ${escapeHtml(s.id)}"
              />
            </td>
            <td style="text-align: right;">
              <button
                type="button"
                class="btn btn-sm ${isDirty ? 'btn-primary' : 'btn-secondary'}"
                data-action="save-single-siswa"
                data-id="${escapeHtml(s.id)}"
              >
                Simpan
              </button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  async function saveSingleStudentName(id, btnEl = null) {
    const student = findStudentById(id);
    if (!student) return;

    const cleanName = student.nama.trim();
    if (!cleanName) {
      showToast(`Nama untuk ${id} tidak boleh kosong.`, 'error');
      return;
    }
    student.nama = cleanName;
    persistStudents();

    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = '...';
    }

    const payload = { action: 'updateNama', id: student.id, nama: student.nama };
    try {
      await apiPost(payload);
      state.dirtyIds.delete(student.id);
      setConnectionStatus('online', `Nama ${student.id} berhasil diperbarui di Spreadsheet.`);
      showToast(`Tersimpan: ${student.id} → ${student.nama}`, 'success', 2400);
    } catch (err) {
      console.warn('POST updateNama failed:', err);
      enqueueOffline({ kind: 'updateNama', payload });
      setConnectionStatus('offline', 'Perubahan nama disimpan lokal & masuk antrean offline.');
      showToast(`Disimpan lokal: ${student.id} (menunggu koneksi Spreadsheet).`, 'warning');
    } finally {
      renderSiswaTable();
      renderScanList();
      if (state.prefs.activeTab === 'cetak') renderIdCards();
    }
  }

  async function saveAllDirtyStudents() {
    const ids = Array.from(state.dirtyIds);
    if (ids.length === 0) {
      showToast('Tidak ada perubahan nama baru untuk disimpan.', 'info');
      return;
    }

    dom.saveAllSiswaBtn.disabled = true;
    let okCount = 0;
    let queuedCount = 0;

    for (let i = 0; i < ids.length; i++) {
      const student = findStudentById(ids[i]);
      if (!student) continue;
      dom.saveAllBtnText.textContent = `Menyimpan ${i + 1}/${ids.length}...`;

      const payload = { action: 'updateNama', id: student.id, nama: student.nama.trim() };
      try {
        await apiPost(payload);
        state.dirtyIds.delete(student.id);
        okCount++;
      } catch {
        enqueueOffline({ kind: 'updateNama', payload });
        queuedCount++;
      }
    }

    persistStudents();
    dom.saveAllSiswaBtn.disabled = false;
    renderSiswaTable();
    renderScanList();

    if (queuedCount === 0) {
      setConnectionStatus('online', `${okCount} nama siswa berhasil disimpan ke Spreadsheet.`);
      showToast(`Berhasil menyimpan ${okCount} nama siswa ke Google Spreadsheet!`, 'success');
    } else {
      setConnectionStatus('offline', `${okCount} terkirim, ${queuedCount} masuk antrean offline.`);
      showToast(`${okCount} terkirim, ${queuedCount} disimpan lokal (offline).`, 'warning', 3800);
    }
  }

  function updateBulkLineCount() {
    if (!dom.bulkTextarea || !dom.bulkLineCount) return;
    const lines = dom.bulkTextarea.value
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    dom.bulkLineCount.textContent = `${lines.length} / ${STUDENTS_PER_GROUP} baris`;
  }

  function applyBulkNames() {
    const group = dom.siswaKelasSelect?.value || state.prefs.activeGroup;
    const lines = (dom.bulkTextarea?.value || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length === 0) {
      showToast('Tempel daftar nama terlebih dahulu (satu baris satu nama).', 'warning');
      return;
    }

    const students = getStudentsByGroup(group);
    const applyCount = Math.min(lines.length, students.length);
    for (let i = 0; i < applyCount; i++) {
      if (students[i].nama !== lines[i]) {
        students[i].nama = lines[i];
        state.dirtyIds.add(students[i].id);
      }
    }

    persistStudents();
    renderSiswaTable();
    renderScanList();
    if (lines.length > students.length) {
      showToast(
        `${applyCount} nama diterapkan (${lines.length - students.length} baris berlebih diabaikan).`,
        'warning',
        3800
      );
    } else {
      showToast(
        `${applyCount} nama diterapkan ke ${getGroupLabel(group)}. Klik "Simpan Perubahan ke Spreadsheet" untuk sinkron.`,
        'success',
        3800
      );
    }
  }

  // ---------- TAB 3: CETAK ID CARD ----------
  function renderIdCards() {
    if (!dom.idCardPrintArea) return;

    const group = dom.cetakKelasSelect?.value || state.prefs.activeGroup;
    const students = getStudentsByGroup(group);
    const blankMode = Boolean(state.prefs.blankNameMode);
    const classLabel = getGroupLabel(group);

    if (dom.blankNameToggle) dom.blankNameToggle.checked = blankMode;
    if (dom.blankNameModeHint) {
      dom.blankNameModeHint.textContent = blankMode
        ? 'Saat ini: Garis nama kosong (tulis manual spidol/stiker)'
        : 'Saat ini: Tampilkan nama dari database';
    }

    const qrAvailable = typeof window.QRCode !== 'undefined';
    if (dom.qrLibErrorBox) {
      if (!qrAvailable) {
        dom.qrLibErrorBox.textContent =
          'Library QR Code (qrcodejs) belum termuat. Periksa koneksi internet Anda lalu muat ulang halaman.';
        dom.qrLibErrorBox.classList.remove('hidden');
      } else {
        dom.qrLibErrorBox.classList.add('hidden');
      }
    }

    dom.idCardPrintArea.innerHTML = students
      .map((s) => {
        const nameContent = blankMode
          ? `<div class="id-card-blank-line" aria-label="Garis tulis nama manual"></div>`
          : `<div class="id-card-name-value">${escapeHtml(s.nama)}</div>`;

        return `
          <article class="id-card">
            <div class="id-card-inner">
              <div class="id-card-header">
                <div class="id-card-subject">Matematika</div>
                <div class="id-card-class">${escapeHtml(classLabel)}</div>
              </div>

              <div class="id-card-qr-wrap" id="qr-slot-${escapeHtml(s.id)}"></div>

              <div class="id-card-code">${escapeHtml(s.id)}</div>

              <div class="id-card-name-area">
                <div class="id-card-name-label">Nama Siswa</div>
                ${nameContent}
              </div>

              <div class="id-card-footer">Absensi QR &bull; ID Permanen</div>
            </div>
          </article>
        `;
      })
      .join('');

    if (qrAvailable) {
      students.forEach((s) => {
        const slot = document.getElementById(`qr-slot-${s.id}`);
        if (!slot) return;
        slot.innerHTML = '';
        // Encode ONLY the permanent unique ID (e.g. K01-01)
        new window.QRCode(slot, {
          text: s.id,
          width: 180,
          height: 180,
          colorDark: '#0f172a',
          colorLight: '#ffffff',
          correctLevel: window.QRCode.CorrectLevel.H,
        });
      });
    }
  }

  // ---------- TAB 4: REKAP ABSENSI ----------
  function getFilteredRekapRows() {
    const kelasFilter = dom.rekapKelasSelect?.value || 'ALL';
    const dateFilter = dom.rekapDateInput?.value || getTodayDateString();
    const query = (dom.rekapSearchInput?.value || '').trim().toLowerCase();
    const recordsForDate = state.attendance[dateFilter] || {};

    let students =
      kelasFilter === 'ALL' ? state.students : getStudentsByGroup(kelasFilter);

    if (query) {
      students = students.filter(
        (s) =>
          s.id.toLowerCase().includes(query) ||
          s.nama.toLowerCase().includes(query) ||
          getGroupLabel(s.kelas).toLowerCase().includes(query)
      );
    }

    return students.map((s) => {
      const rec = recordsForDate[s.id] || null;
      return {
        student: s,
        date: dateFilter,
        status: rec ? rec.status : '',
        timestamp: rec ? rec.timestamp : '',
        synced: rec ? rec.synced : true,
      };
    });
  }

  function renderRekap() {
    if (!dom.rekapTableBody) return;
    const rows = getFilteredRekapRows();

    let hadir = 0;
    let izin = 0;
    let sakit = 0;
    let alpa = 0;
    rows.forEach((r) => {
      if (r.status === 'Hadir') hadir++;
      else if (r.status === 'Izin') izin++;
      else if (r.status === 'Sakit') sakit++;
      else if (r.status === 'Alpa') alpa++;
    });

    const total = rows.length;
    const pct = total > 0 ? Math.round((hadir / total) * 100) : 0;

    if (dom.rekapTotalHadir) dom.rekapTotalHadir.textContent = hadir;
    if (dom.rekapTotalIzin) dom.rekapTotalIzin.textContent = izin;
    if (dom.rekapTotalSakit) dom.rekapTotalSakit.textContent = sakit;
    if (dom.rekapTotalAlpa) dom.rekapTotalAlpa.textContent = alpa;
    if (dom.rekapPersentase) dom.rekapPersentase.textContent = `${pct}%`;
    if (dom.rekapPctBar) dom.rekapPctBar.style.width = `${pct}%`;

    const belum = total - (hadir + izin + sakit + alpa);
    const dateLabel = formatDisplayDate(dom.rekapDateInput?.value || getTodayDateString());
    if (dom.rekapSummaryText) {
      dom.rekapSummaryText.textContent = `Menampilkan ${total} siswa (${dateLabel}) • ${belum} belum absen`;
    }

    if (rows.length === 0) {
      dom.rekapTableBody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align:center; padding: 28px; color: var(--text-muted);">
            Tidak ada siswa yang cocok dengan filter pencarian.
          </td>
        </tr>
      `;
      return;
    }

    dom.rekapTableBody.innerHTML = rows
      .map((r) => {
        const s = r.student;
        const valClass = r.status ? `val-${r.status}` : '';
        return `
          <tr>
            <td><span class="mono-id">${escapeHtml(s.id)}</span></td>
            <td>${escapeHtml(getGroupLabel(s.kelas))}</td>
            <td><strong>${escapeHtml(s.nama)}</strong></td>
            <td style="font-family: var(--font-mono); font-size: 0.82rem; color: var(--text-muted);">
              ${r.timestamp ? escapeHtml(formatTime(r.timestamp)) : '—'}
              ${r.status && !r.synced ? '<span class="dirty-dot" title="Tersimpan lokal"></span>' : ''}
            </td>
            <td>
              <select
                class="rekap-status-select ${valClass}"
                data-action="rekap-status"
                data-id="${escapeHtml(s.id)}"
                data-date="${escapeHtml(r.date)}"
                aria-label="Status kehadiran ${escapeHtml(s.nama)}"
              >
                <option value="" ${r.status === '' ? 'selected' : ''}>— Belum Absen —</option>
                ${STATUS_OPTIONS.map(
                  (st) => `<option value="${st}" ${r.status === st ? 'selected' : ''}>${st}</option>`
                ).join('')}
              </select>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function csvEscape(val) {
    const str = String(val ?? '');
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function exportRekapCsv() {
    const rows = getFilteredRekapRows();
    const dateStr = dom.rekapDateInput?.value || getTodayDateString();
    const kelasVal = dom.rekapKelasSelect?.value || 'ALL';
    const kelasTag = kelasVal === 'ALL' ? 'Semua-Kelompok' : getGroupLabel(kelasVal).replace(/\s+/g, '-');

    const header = ['Timestamp', 'Tanggal', 'ID', 'Kelas', 'Label_Kelas', 'Nama_Siswa', 'Status'];
    const lines = [header.map(csvEscape).join(',')];

    rows.forEach((r) => {
      const s = r.student;
      lines.push(
        [
          r.timestamp || '',
          dateStr,
          s.id,
          s.kelas,
          getGroupLabel(s.kelas),
          s.nama,
          r.status || 'Belum Absen',
        ]
          .map(csvEscape)
          .join(',')
      );
    });

    // UTF-8 BOM so Excel opens Indonesian characters & columns cleanly
    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Rekap_AbsensiQR_${kelasTag}_${dateStr}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    showToast(`File CSV berhasil diunduh (${rows.length} siswa).`, 'success');
  }

  // ---------- SETTINGS MODAL ----------
  function openSettingsModal() {
    dom.apiUrlInput.value = state.settings.apiUrl;
    dom.sheetUrlInput.value = state.settings.sheetUrl;
    if (state.lastTestMessage && dom.modalConnDesc) {
      dom.modalConnDesc.textContent = state.lastTestMessage;
    }
    updateQueueUI();
    dom.settingsModal.classList.remove('hidden');
  }

  function closeSettingsModal() {
    dom.settingsModal.classList.add('hidden');
  }

  async function testApiConnection() {
    const url = dom.apiUrlInput.value.trim();
    if (!url) {
      setConnectionStatus('offline', 'URL Web App Google Apps Script tidak boleh kosong.');
      return;
    }
    dom.testApiBtn.disabled = true;
    setConnectionStatus('syncing', 'Menguji koneksi ke endpoint getSiswa...');

    try {
      const { data, elapsed } = await apiGetSiswa(url);
      setConnectionStatus(
        'online',
        `Koneksi berhasil! Menerima ${data.length} data siswa dalam ${elapsed} ms.`
      );
      showToast(`API terhubung (${data.length} siswa, ${elapsed} ms).`, 'success');
    } catch (err) {
      setConnectionStatus(
        'offline',
        `Gagal terhubung (${err.message}). Aplikasi tetap berjalan dalam Mode Offline Lokal.`
      );
      showToast('Test koneksi gagal. Periksa URL Web App atau koneksi internet.', 'error', 3800);
    } finally {
      dom.testApiBtn.disabled = false;
    }
  }

  function saveSettings() {
    const newApi = dom.apiUrlInput.value.trim();
    const newSheet = dom.sheetUrlInput.value.trim();
    if (!newApi) {
      showToast('URL Web App Google Apps Script wajib diisi.', 'error');
      return;
    }
    state.settings.apiUrl = newApi;
    state.settings.sheetUrl = newSheet || DEFAULT_SHEET_URL;
    persistSettings();
    closeSettingsModal();
    showToast('Pengaturan koneksi berhasil disimpan.', 'success');
    syncSiswaFromServer(true);
  }

  // ---------- RENDER ALL ----------
  function renderAllViews() {
    populateGroupSelects();
    renderScanList();
    renderSiswaTable();
    renderRekap();
    if (state.prefs.activeTab === 'cetak') {
      renderIdCards();
    }
  }

  // ---------- EVENT BINDINGS ----------
  function bindEvents() {
    // Navigation tabs (desktop + mobile bottom nav)
    document.querySelectorAll('.nav-tab, .bottom-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Header status badge, manual sync button & settings button
    dom.headerSyncBtn?.addEventListener('click', () => {
      if (state.offlineQueue.length > 0) {
        flushOfflineQueue().then(() => {
          if (state.offlineQueue.length === 0) syncSiswaFromServer(false);
        });
      } else {
        syncSiswaFromServer(false);
      }
    });
    dom.statusBadgeBtn?.addEventListener('click', openSettingsModal);
    dom.openSettingsBtn?.addEventListener('click', openSettingsModal);
    dom.closeSettingsBtn?.addEventListener('click', closeSettingsModal);
    dom.cancelSettingsBtn?.addEventListener('click', closeSettingsModal);
    dom.settingsModal?.addEventListener('click', (e) => {
      if (e.target === dom.settingsModal) closeSettingsModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !dom.settingsModal.classList.contains('hidden')) {
        closeSettingsModal();
      }
    });

    // Settings actions
    dom.testApiBtn?.addEventListener('click', testApiConnection);
    dom.saveSettingsBtn?.addEventListener('click', saveSettings);
    dom.resetUrlsBtn?.addEventListener('click', () => {
      dom.apiUrlInput.value = DEFAULT_API_URL;
      dom.sheetUrlInput.value = DEFAULT_SHEET_URL;
      showToast('URL dikembalikan ke default. Klik Simpan Pengaturan untuk menerapkan.', 'info');
    });

    // Offline queue retry
    dom.retryQueueBtn?.addEventListener('click', flushOfflineQueue);
    dom.modalRetryQueueBtn?.addEventListener('click', flushOfflineQueue);

    // Sync active group across selectors smoothly
    function handleGroupChange(newGroup) {
      state.prefs.activeGroup = newGroup;
      persistPrefs();
      if (dom.scanKelasSelect) dom.scanKelasSelect.value = newGroup;
      if (dom.siswaKelasSelect) dom.siswaKelasSelect.value = newGroup;
      if (dom.cetakKelasSelect) dom.cetakKelasSelect.value = newGroup;
      syncLabelEditorInput();
      renderScanList();
      if (state.prefs.activeTab === 'siswa') renderSiswaTable();
      if (state.prefs.activeTab === 'cetak') renderIdCards();
    }

    dom.scanKelasSelect?.addEventListener('change', (e) => handleGroupChange(e.target.value));
    dom.siswaKelasSelect?.addEventListener('change', (e) => {
      handleGroupChange(e.target.value);
      renderSiswaTable();
    });
    dom.cetakKelasSelect?.addEventListener('change', (e) => {
      handleGroupChange(e.target.value);
      renderIdCards();
    });

    // Camera toggle & sound toggle
    dom.toggleCameraBtn?.addEventListener('click', () => {
      if (state.isCameraRunning) stopCamera();
      else startCamera();
    });

    dom.soundToggleBtn?.addEventListener('click', () => {
      state.prefs.soundEnabled = !state.prefs.soundEnabled;
      persistPrefs();
      updateSoundUI();
      if (state.prefs.soundEnabled) playBeep('success');
    });

    // Manual / USB scanner form
    dom.manualScanForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = dom.manualIdInput.value.trim();
      if (!val) return;
      handleDecodedId(val, 'manual');
      dom.manualIdInput.value = '';
      dom.manualIdInput.focus();
    });

    // Scan list filter buttons
    dom.scanFilterActiveBtn?.addEventListener('click', () => {
      state.prefs.scanFilterMode = 'active';
      persistPrefs();
      renderScanList();
    });
    dom.scanFilterAllBtn?.addEventListener('click', () => {
      state.prefs.scanFilterMode = 'all';
      persistPrefs();
      renderScanList();
    });

    // Quick status buttons inside scan list (event delegation)
    dom.recentScanList?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action="quick-status"]');
      if (!btn) return;
      const id = btn.dataset.id;
      const status = btn.dataset.status;
      const student = findStudentById(id);
      if (!student) return;
      recordAttendance(student, status, getTodayDateString());
      showToast(`${student.nama} diubah ke ${status}.`, 'info', 2000);
    });

    // Data Siswa actions
    dom.syncSiswaBtn?.addEventListener('click', () => syncSiswaFromServer(false));
    dom.saveAllSiswaBtn?.addEventListener('click', saveAllDirtyStudents);

    dom.saveKelasLabelBtn?.addEventListener('click', () => {
      const group = dom.siswaKelasSelect.value;
      const newLabel = dom.kelasLabelInput.value.trim();
      if (newLabel) {
        state.classLabels[group] = newLabel;
      } else {
        delete state.classLabels[group];
      }
      persistClassLabels();
      populateGroupSelects();
      renderScanList();
      renderRekap();
      if (state.prefs.activeTab === 'cetak') renderIdCards();
      showToast(
        newLabel
          ? `Label ${group} diubah menjadi "${newLabel}".`
          : `Label ${group} dikembalikan ke default.`,
        'success'
      );
    });

    dom.resetKelasLabelBtn?.addEventListener('click', () => {
      const group = dom.siswaKelasSelect.value;
      delete state.classLabels[group];
      persistClassLabels();
      populateGroupSelects();
      renderScanList();
      renderRekap();
      if (state.prefs.activeTab === 'cetak') renderIdCards();
      showToast(`Label ${group} direset ke default.`, 'info');
    });

    // Bulk Edit toggle & actions
    dom.toggleBulkBtn?.addEventListener('click', () => {
      const expanded = dom.toggleBulkBtn.getAttribute('aria-expanded') === 'true';
      dom.toggleBulkBtn.setAttribute('aria-expanded', String(!expanded));
      dom.bulkEditPanel.classList.toggle('hidden', expanded);
    });
    dom.bulkTextarea?.addEventListener('input', updateBulkLineCount);
    dom.applyBulkBtn?.addEventListener('click', applyBulkNames);
    dom.clearBulkBtn?.addEventListener('click', () => {
      dom.bulkTextarea.value = '';
      updateBulkLineCount();
    });

    // Inline name editing (event delegation)
    dom.siswaTableBody?.addEventListener('input', (e) => {
      const input = e.target.closest('.inline-name-input');
      if (!input) return;
      const id = input.dataset.id;
      const student = findStudentById(id);
      if (!student) return;
      student.nama = input.value;
      state.dirtyIds.add(id);
      persistStudents();
      updateDirtyBar();
      const row = input.closest('tr');
      if (row) row.classList.add('is-dirty');
      const saveBtn = row?.querySelector('[data-action="save-single-siswa"]');
      if (saveBtn) {
        saveBtn.classList.remove('btn-secondary');
        saveBtn.classList.add('btn-primary');
      }
    });

    dom.siswaTableBody?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.classList.contains('inline-name-input')) {
        e.preventDefault();
        saveSingleStudentName(e.target.dataset.id);
      }
    });

    dom.siswaTableBody?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action="save-single-siswa"]');
      if (!btn) return;
      saveSingleStudentName(btn.dataset.id, btn);
    });

    // Cetak ID Card actions
    dom.blankNameToggle?.addEventListener('change', (e) => {
      state.prefs.blankNameMode = e.target.checked;
      persistPrefs();
      renderIdCards();
    });

    dom.printCardsBtn?.addEventListener('click', () => {
      renderIdCards();
      setTimeout(() => window.print(), 120);
    });

    // Rekap actions
    dom.rekapKelasSelect?.addEventListener('change', renderRekap);
    dom.rekapDateInput?.addEventListener('change', renderRekap);
    dom.rekapSearchInput?.addEventListener('input', renderRekap);
    dom.exportCsvBtn?.addEventListener('click', exportRekapCsv);

    dom.rekapTableBody?.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-action="rekap-status"]');
      if (!sel) return;
      const id = sel.dataset.id;
      const dateStr = sel.dataset.date;
      const newStatus = sel.value;
      const student = findStudentById(id);
      if (!student) return;

      if (!newStatus) {
        if (state.attendance[dateStr]) {
          delete state.attendance[dateStr][id];
          persistAttendance();
        }
        renderRekap();
        renderScanList();
        return;
      }

      recordAttendance(student, newStatus, dateStr, { refreshRekap: true });
      showToast(`${student.nama} (${dateStr}) → ${newStatus}`, 'success', 2000);
    });

    // Auto-sync when browser tab becomes visible again (e.g., returning from Google Sheets)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (state.offlineQueue.length > 0) {
          flushOfflineQueue().then(() => {
            if (state.offlineQueue.length === 0) syncSiswaFromServer(true);
          });
        } else {
          syncSiswaFromServer(true);
        }
      }
    });

    // Auto-flush offline queue when browser regains network
    window.addEventListener('online', () => {
      if (state.offlineQueue.length > 0) {
        flushOfflineQueue();
      } else {
        syncSiswaFromServer(true);
      }
    });
    window.addEventListener('offline', () => {
      setConnectionStatus('offline', 'Perangkat sedang offline. Data disimpan lokal.');
    });
  }

  // ---------- INIT ----------
  function init() {
    cacheDom();
    loadState();

    // Sync Spreadsheet link & dates
    persistSettings();
    const today = getTodayDateString();
    if (dom.scanTodayDate) dom.scanTodayDate.textContent = formatDisplayDate(today);
    if (dom.rekapDateInput) dom.rekapDateInput.value = today;

    updateSoundUI();
    updateLastSyncUI();
    updateQueueUI();
    populateGroupSelects();
    bindEvents();

    // Restore last active tab cleanly
    switchTab(state.prefs.activeTab || 'scan');

    // Flush pending offline queue before syncing from server so local edits aren't overwritten
    if (state.offlineQueue.length > 0) {
      flushOfflineQueue().then(() => {
        if (state.offlineQueue.length === 0) {
          syncSiswaFromServer(true);
        }
      });
    } else {
      syncSiswaFromServer(true);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
