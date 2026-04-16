// ================================================================
// popup.js — Açılır Pencere Mantığı (v2.1 — bug fixes)
// ================================================================

const $   = id  => document.getElementById(id);
const msg = (el, text, type) => {
  el.textContent = text;
  el.className   = `status-msg status-msg--${type}`;
};

// ─── BAŞLATMA ────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {

  refreshCounter();

  const settings = await bg('GET_SETTINGS');
  applySettings(settings);

  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab));
  });

  $('btnArea').addEventListener('click',    () => triggerCapture('area'));
  $('btnVisible').addEventListener('click', () => triggerCapture('visible'));
  $('btnDelayed').addEventListener('click', () => {
    triggerCapture('delayed', +$('delaySelect').value);
  });

  $('btnClearHistory').addEventListener('click', async () => {
    if (!confirm('Tüm geçmiş silinsin mi?')) return;
    await bg('CLEAR_HISTORY');
    renderHistory([]);
  });

  document.querySelectorAll('.fmt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.fmt-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      $('qualityGroup').style.display = btn.dataset.fmt === 'png' ? 'none' : 'block';
    });
  });

  $('qualitySlider').addEventListener('input', e => {
    $('qualityNum').textContent = e.target.value;
  });

  $('btnSaveSettings').addEventListener('click', saveSettings);
  $('btnResetCounter').addEventListener('click', async () => {
    await bg('RESET_COUNTER');
    refreshCounter();
    msg($('settingsMsg'), '✓ Sayaç sıfırlandı.', 'success');
  });
});

// ─── SEKME GEÇİŞİ ────────────────────────────────────────────────────────────
function switchTab(name) {
  document.querySelectorAll('.tab, .tab-content').forEach(el => {
    el.classList.toggle('active', el.dataset.tab === name || el.id === `tab-${name}`);
  });
  if (name === 'history') loadHistory();
}

// ─── YAKALAMA TETİKLE ────────────────────────────────────────────────────────
async function triggerCapture(mode, delay = 3) {
  const statusEl = $('statusMsg');
  msg(statusEl, '', '');

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab?.url || /^(chrome|edge|about|data|file):/.test(tab.url)) {
      msg(statusEl, '⚠ Bu sayfada çalışmaz. Normal bir web sayfası açın.', 'error');
      return;
    }

    // ── TAM EKRAN: doğrudan background'a tab ID ile gönder ───────────────────
    // BUG FIX: Eskiden bgFromTab() content script'e yönlendiriyordu (YANLIŞ).
    // Şimdi chrome.runtime.sendMessage ile background'a tabId iletiyoruz.
    if (mode === 'visible') {
      setButtons(true);
      msg(statusEl, '📷 Yakalanıyor…', 'loading');
      const resp = await bg('CAPTURE_VISIBLE', { tabId: tab.id });
      handleCaptureResp(resp, statusEl);
      setButtons(false);
      return;
    }

    // ── ALAN / GECİKMELİ: content script gerekli ─────────────────────────────
    // BUG FIX: Uzantı yüklenmeden açık olan sayfalarda content script yoktu.
    // ensureContentScript() önce ping atar, başarısız olursa dinamik inject eder.
    setButtons(true);
    msg(statusEl, '⏳ Hazırlanıyor…', 'loading');

    const ready = await ensureContentScript(tab.id);
    if (!ready) {
      msg(statusEl, '⚠ Script yüklenemedi. Sayfayı yenileyip tekrar deneyin.', 'error');
      setButtons(false);
      return;
    }

    await chrome.tabs.sendMessage(tab.id, { type: 'START_SELECTION', mode, delay });

    msg(statusEl, mode === 'delayed'
      ? `⏱ ${delay} sn geri sayım başladı…`
      : '✂ Sayfada bir alan seçin…', 'success');

    setButtons(false);
    setTimeout(() => window.close(), 600);

  } catch (err) {
    setButtons(false);
    const isConn = err.message?.includes('Could not establish connection');
    msg(statusEl,
      isConn ? '⚠ Sayfayı yenileyip tekrar deneyin.' : ('Hata: ' + err.message),
      'error');
  }
}

// ─── CONTENT SCRIPT HAZIRLIĞI ────────────────────────────────────────────────
/**
 * Content script yüklü değilse dinamik inject eder.
 * Manifest'ten zaten yüklüyse ping başarılı olur, tekrar inject edilmez.
 * @returns {Promise<boolean>} true = hazır, false = başarısız
 */
async function ensureContentScript(tabId) {
  // 1. Ping ile mevcut durumu kontrol et
  const alive = await pingContentScript(tabId);
  if (alive) return true;

  // 2. Yüklü değil → dinamik inject
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['styles.css'] });
    // Script başlasın diye kısa bekleme
    await delay(120);
    return true;
  } catch (err) {
    console.error('Script inject hatası:', err.message);
    return false;
  }
}

/** Content script'e ping atar; 400ms içinde cevap gelmezse false döner */
function pingContentScript(tabId) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 400);
    try {
      chrome.tabs.sendMessage(tabId, { type: 'PING' }, resp => {
        clearTimeout(timer);
        resolve(!chrome.runtime.lastError && resp?.ok === true);
      });
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

// ─── YANIT İŞLE ──────────────────────────────────────────────────────────────
function handleCaptureResp(resp, statusEl) {
  if (resp?.success) {
    msg(statusEl, resp.openedEditor
      ? '✏ Editör açılıyor…'
      : `✓ ${resp.filename?.split('/').pop() ?? 'kaydedildi'}`, 'success');
    refreshCounter();
  } else {
    msg(statusEl, '⚠ ' + (resp?.error ?? 'Bilinmeyen hata'), 'error');
  }
}

// ─── GEÇMİŞ ──────────────────────────────────────────────────────────────────
async function loadHistory() {
  const { screenshotHistory = [] } = await chrome.storage.local.get('screenshotHistory');
  renderHistory(screenshotHistory);
}

function renderHistory(list) {
  const grid    = $('historyGrid');
  const countEl = $('historyCount');
  countEl.textContent = list.length > 0 ? `${list.length} görüntü` : '';

  grid.textContent = '';

  if (list.length === 0) {
    const p = document.createElement('p');
    p.className   = 'empty-state';
    p.textContent = 'Henüz ekran görüntüsü alınmadı.';
    grid.appendChild(p);
    return;
  }

  list.forEach(entry => {
    const card  = document.createElement('div');
    card.className = 'history-card';

    const thumb = document.createElement('img');
    const rawThumb = entry.thumbnail ?? '';
    thumb.src = (typeof rawThumb === 'string' && rawThumb.startsWith('data:image/'))
      ? rawThumb : '';
    thumb.alt = '';
    thumb.className = 'history-thumb';

    const info = document.createElement('div');
    info.className = 'history-info';

    const name = document.createElement('div');
    name.className   = 'history-name';
    name.textContent = entry.filename?.split('/').pop() ?? '—';

    const meta = document.createElement('div');
    meta.className   = 'history-meta';
    const d = new Date(entry.timestamp);
    meta.textContent = `${entry.width}×${entry.height}  •  ${d.toLocaleString('tr-TR')}`;

    const del = document.createElement('button');
    del.className   = 'history-del';
    del.textContent = '✕';
    del.title       = 'Sil';
    del.addEventListener('click', async () => {
      await bg('DELETE_HISTORY_ITEM', { id: entry.id });
      card.remove();
      const remaining = grid.querySelectorAll('.history-card').length;
      countEl.textContent = remaining > 0 ? `${remaining} görüntü` : '';
      if (remaining === 0) {
        grid.textContent = '';
        const ep = document.createElement('p');
        ep.className = 'empty-state';
        ep.textContent = 'Geçmiş boş.';
        grid.appendChild(ep);
      }
    });

    info.appendChild(name);
    info.appendChild(meta);
    card.appendChild(thumb);
    card.appendChild(info);
    card.appendChild(del);
    grid.appendChild(card);
  });
}

// ─── AYARLAR ─────────────────────────────────────────────────────────────────
function applySettings(s) {
  if (!s) return;
  document.querySelectorAll('.fmt-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.fmt === s.format);
  });
  $('qualityGroup').style.display = s.format === 'png' ? 'none' : 'block';
  $('qualitySlider').value        = s.jpgQuality ?? 92;
  $('qualityNum').textContent     = s.jpgQuality ?? 92;
  $('folderInput').value          = s.saveFolder ?? 'Screenshots';
  $('toggleEditor').checked       = s.autoEditor ?? true;
  $('toggleCopy').checked         = s.autoCopy   ?? false;
  $('footerFolder').textContent   = s.saveFolder ?? 'Screenshots';
}

async function saveSettings() {
  const format = document.querySelector('.fmt-btn.active')?.dataset.fmt ?? 'png';
  const payload = {
    format,
    jpgQuality: +$('qualitySlider').value,
    saveFolder: $('folderInput').value.trim() || 'Screenshots',
    autoEditor: $('toggleEditor').checked,
    autoCopy:   $('toggleCopy').checked
  };
  await bg('SAVE_SETTINGS', payload);
  $('footerFolder').textContent = payload.saveFolder;
  msg($('settingsMsg'), '✓ Ayarlar kaydedildi.', 'success');
}

// ─── YARDIMCILAR ─────────────────────────────────────────────────────────────
async function refreshCounter() {
  const r = await chrome.storage.local.get('screenshotCounter');
  const n = r.screenshotCounter ?? 0;
  $('counterBadge').textContent = n > 0 ? n : '';
}

/** Butonları etkinleştir/devre dışı bırak */
function setButtons(disabled) {
  ['btnArea', 'btnVisible', 'btnDelayed'].forEach(id => {
    const el = $(id);
    if (el) el.disabled = disabled;
  });
}

/** Background service worker'a mesaj gönder */
function bg(type, payload = {}) {
  return new Promise(resolve => {
    chrome.runtime.sendMessage({ type, ...payload }, resp => {
      // lastError'ı tüket (konsol uyarısını önler)
      void chrome.runtime.lastError;
      resolve(resp);
    });
  });
}

/** Promise-based setTimeout */
const delay = ms => new Promise(r => setTimeout(r, ms));
