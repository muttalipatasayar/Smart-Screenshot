// ================================================================
// background.js — Service Worker (Manifest V3)
// Güvenlik: Sender doğrulama, input validation, rate limiting,
//           path traversal koruması, boyut sınırları
// ================================================================

// ─── Sabitler ────────────────────────────────────────────────────────────────
const HISTORY_KEY  = 'screenshotHistory';
const COUNTER_KEY  = 'screenshotCounter';
const SETTINGS_KEY = 'settings';
const MAX_HISTORY  = 12;
const THUMB_W      = 240;
const THUMB_H      = 150;

// Güvenlik limitleri
const MAX_IMAGE_BYTES  = 52_428_800;  // 50 MB — dev daha büyük dataUrl'i reddeder
const MAX_CANVAS_DIM   = 8192;        // px — tarayıcı limiti civarı
const MAX_FILENAME_LEN = 200;
const MAX_FOLDER_LEN   = 80;
const CAPTURE_TIMEOUT  = 30_000;      // ms
const RATE_WINDOW_MS   = 300;         // aynı msg.type için min aralık

const DEFAULT_SETTINGS = {
  format:     'png',
  jpgQuality: 92,
  autoEditor: true,
  autoCopy:   false,
  saveFolder: 'Screenshots'
};

// ─── Rate Limiter ─────────────────────────────────────────────────────────────
// {tabId_msgType: lastTimestamp}  — hafızada tutulur, SW sıfırlanınca temizlenir
const _rateMap = Object.create(null);

function isRateLimited(senderId, msgType) {
  const key = `${senderId}::${msgType}`;
  const now  = Date.now();
  if (_rateMap[key] && now - _rateMap[key] < RATE_WINDOW_MS) return true;
  _rateMap[key] = now;
  return false;
}

// ─── Mesaj Yönlendirici ───────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  // [GÜVENLIK 1] Sadece bu uzantının kendisinden gelen mesajları kabul et
  if (sender.id !== chrome.runtime.id) return false;

  // [GÜVENLIK 2] Rate limiting — kısa sürede tekrar eden istekleri reddet
  const senderId = sender.tab?.id ?? 'popup';
  if (isRateLimited(senderId, msg.type)) {
    sendResponse({ success: false, error: 'Çok hızlı. Lütfen bekleyin.' });
    return true;
  }

  // [GÜVENLIK 3] msg.type beyaz listesi — bilinmeyen mesaj tiplerini yok say
  const handlers = {
    CAPTURE_AREA:        () => handleCaptureArea(msg.payload, sender.tab),
    // BUG FIX: popup'tan çağrılınca sender.tab undefined olur — msg.tabId fallback
    CAPTURE_VISIBLE:     async () => {
      let tab = sender.tab;
      if (!tab && msg.tabId) {
        try { tab = await chrome.tabs.get(msg.tabId); } catch {}
      }
      if (!tab) throw new Error('Sekme bilgisi alınamadı.');
      return handleCaptureVisible(tab);
    },
    SAVE_FROM_EDITOR:    () => saveFromEditor(msg.payload),
    GET_HISTORY:         () => getHistory(),
    CLEAR_HISTORY:       () => clearHistory(),
    GET_SETTINGS:        () => getSettings(),
    SAVE_SETTINGS:       () => saveSettings(msg.payload),
    RESET_COUNTER:       () => chrome.storage.local.set({ [COUNTER_KEY]: 0 }).then(() => ({ ok: true })),
    DELETE_HISTORY_ITEM: () => deleteHistoryItem(msg.id)
  };

  const handler = handlers[msg.type];
  if (!handler) return false;

  handler()
    .then(result => sendResponse({ success: true,  ...result }))
    .catch(err   => sendResponse({ success: false, error: err.message }));

  return true;
});

// ─── YAKALAMA: Alan Seçimi ────────────────────────────────────────────────────
async function handleCaptureArea(rect, tab) {
  // [GÜVENLIK 4] Koordinat ve DPR doğrulama — sayısal ve makul sınırlar
  if (!rect || typeof rect !== 'object') throw new Error('Geçersiz seçim.');

  const dpr = clamp(Number(rect.dpr) || 1, 0.5, 4);
  const x   = clamp(Math.round(Number(rect.x)      * dpr), 0, MAX_CANVAS_DIM);
  const y   = clamp(Math.round(Number(rect.y)      * dpr), 0, MAX_CANVAS_DIM);
  const w   = clamp(Math.round(Number(rect.width)  * dpr), 1, MAX_CANVAS_DIM);
  const h   = clamp(Math.round(Number(rect.height) * dpr), 1, MAX_CANVAS_DIM);

  if (!Number.isFinite(x + y + w + h)) throw new Error('Koordinat hatası.');

  const settings = await getSettings();

  // [GÜVENLIK 5] Timeout — donmuş sekme sonsuz beklemeyi önler
  const rawUrl = await withTimeout(
    chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png', quality: 100 }),
    CAPTURE_TIMEOUT,
    'Yakalama zaman aşımına uğradı.'
  );

  const croppedUrl = await cropImage(rawUrl, { x, y, width: w, height: h });
  return processCapture(croppedUrl, tab, settings);
}

// ─── YAKALAMA: Tam Görünür Alan ───────────────────────────────────────────────
async function handleCaptureVisible(tab) {
  const settings = await getSettings();

  const rawUrl = await withTimeout(
    chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png', quality: 100 }),
    CAPTURE_TIMEOUT,
    'Yakalama zaman aşımına uğradı.'
  );

  return processCapture(rawUrl, tab, settings);
}

// ─── Yakalamadan Sonra Ortak Akış ─────────────────────────────────────────────
async function processCapture(dataUrl, tab, settings) {
  const finalUrl = await convertFormat(dataUrl, settings.format, settings.jpgQuality);
  const dims     = await getImageDimensions(finalUrl);
  const domain   = sanitizeDomain(tab.url);
  const counter  = await getNextCounter();
  const ext      = settings.format === 'jpg' ? 'jpg' : settings.format;
  const filename = formatFilename(domain, counter, settings.saveFolder, ext);
  const thumb    = await createThumbnail(finalUrl, THUMB_W, THUMB_H);

  await addToHistory({
    id: Date.now(), filename, domain,
    timestamp: new Date().toISOString(),
    width: dims.width, height: dims.height,
    thumbnail: thumb, format: settings.format
  });

  if (settings.autoEditor) {
    await chrome.storage.session.set({
      pendingCapture: { dataUrl: finalUrl, filename, ...dims }
    });
    await chrome.tabs.create({ url: chrome.runtime.getURL('editor.html') });
    return { openedEditor: true, filename };
  }

  await downloadFile(finalUrl, filename);
  return { saved: true, filename };
}

// ─── EDİTÖRDEN KAYDET ─────────────────────────────────────────────────────────
async function saveFromEditor(payload) {
  // [GÜVENLIK 6] Editörden gelen veriyi doğrula
  if (!payload || typeof payload !== 'object') throw new Error('Geçersiz veri.');

  const { dataUrl, filename } = payload;

  assertSafeDataUrl(dataUrl);
  const safeFilename = sanitizeFilename(filename);

  await downloadFile(dataUrl, safeFilename);
  await updateHistoryThumbnail(safeFilename, dataUrl);
  return { filename: safeFilename };
}

// ─── GÖRÜNTÜ KIRPMA (OffscreenCanvas) ─────────────────────────────────────────
async function cropImage(dataUrl, rect) {
  assertSafeDataUrl(dataUrl);

  // [GÜVENLIK 7] Canvas boyutu sınırı
  if (rect.width <= 0 || rect.height <= 0 ||
      rect.width > MAX_CANVAS_DIM || rect.height > MAX_CANVAS_DIM) {
    throw new Error('Seçim boyutu geçersiz.');
  }

  const blob   = await (await fetch(dataUrl)).blob();
  assertSafeBlob(blob);

  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(rect.width, rect.height);
  const ctx    = canvas.getContext('2d');

  ctx.drawImage(bitmap,
    rect.x, rect.y, rect.width, rect.height,
    0,      0,      rect.width, rect.height
  );

  return blobToDataUrl(await canvas.convertToBlob({ type: 'image/png' }));
}

// ─── FORMAT DÖNÜŞÜMÜ ─────────────────────────────────────────────────────────
async function convertFormat(dataUrl, format, quality) {
  if (format === 'png') return dataUrl;

  const blob   = await (await fetch(dataUrl)).blob();
  assertSafeBlob(blob);
  const bitmap = await createImageBitmap(blob);

  // [GÜVENLIK 8] Format beyaz listesi — sadece bilinen MIME tipleri
  const mimeMap = { jpg: 'image/jpeg', webp: 'image/webp' };
  const mime    = mimeMap[format] ?? 'image/png';

  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d').drawImage(bitmap, 0, 0);

  const q          = clamp(quality, 50, 100) / 100;
  const outputBlob = await canvas.convertToBlob({ type: mime, quality: q });
  return blobToDataUrl(outputBlob);
}

// ─── KÜÇÜK RESİM OLUŞTUR ─────────────────────────────────────────────────────
async function createThumbnail(dataUrl, maxW, maxH) {
  const blob   = await (await fetch(dataUrl)).blob();
  assertSafeBlob(blob);
  const bitmap = await createImageBitmap(blob);

  const ratio = Math.min(maxW / bitmap.width, maxH / bitmap.height, 1);
  const w     = Math.max(1, Math.round(bitmap.width  * ratio));
  const h     = Math.max(1, Math.round(bitmap.height * ratio));

  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  return blobToDataUrl(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 }));
}

// ─── GEÇMİŞ THUMBNAIL GÜNCELLE ───────────────────────────────────────────────
async function updateHistoryThumbnail(filename, dataUrl) {
  const history = await getHistory();
  const entry   = history.find(e => e.filename === filename);
  if (!entry) return;
  entry.thumbnail = await createThumbnail(dataUrl, THUMB_W, THUMB_H);
  await chrome.storage.local.set({ [HISTORY_KEY]: history });
}

// ─── GEÇMİŞ YÖNETİMİ ─────────────────────────────────────────────────────────
async function addToHistory(entry) {
  const history = await getHistory();
  history.unshift(entry);
  if (history.length > MAX_HISTORY) history.splice(MAX_HISTORY);
  await chrome.storage.local.set({ [HISTORY_KEY]: history });
}

async function getHistory() {
  const r = await chrome.storage.local.get(HISTORY_KEY);
  // [GÜVENLIK 9] Storage'dan okunan veriyi doğrula
  const raw = r[HISTORY_KEY];
  if (!Array.isArray(raw)) return [];
  return raw;
}

async function clearHistory() {
  await chrome.storage.local.set({ [HISTORY_KEY]: [] });
  return { ok: true };
}

async function deleteHistoryItem(id) {
  if (typeof id !== 'number') throw new Error('Geçersiz ID.');
  const history = (await getHistory()).filter(e => e.id !== id);
  await chrome.storage.local.set({ [HISTORY_KEY]: history });
  return { ok: true };
}

// ─── AYARLAR ─────────────────────────────────────────────────────────────────
async function getSettings() {
  const r = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(r[SETTINGS_KEY] ?? {}) };
}

async function saveSettings(partial) {
  if (!partial || typeof partial !== 'object') throw new Error('Geçersiz ayar.');

  const current = await getSettings();

  // [GÜVENLIK 10] Her ayar alanı ayrı ayrı doğrulanır — spread ile kirli veri girişi engeli
  const validated = {
    format:     ['png', 'jpg', 'webp'].includes(partial.format)
                  ? partial.format
                  : current.format,

    jpgQuality: clamp(parseInt(partial.jpgQuality) || 92, 50, 100),

    autoEditor: Boolean(partial.autoEditor),
    autoCopy:   Boolean(partial.autoCopy),

    // [GÜVENLIK 11] Klasör adında path traversal ve tehlikeli karakterler engellenir
    saveFolder: sanitizeFolder(partial.saveFolder) || current.saveFolder
  };

  await chrome.storage.local.set({ [SETTINGS_KEY]: validated });
  return { ok: true };
}

// ─── SAYAÇ ───────────────────────────────────────────────────────────────────
async function getNextCounter() {
  const r    = await chrome.storage.local.get(COUNTER_KEY);
  const cur  = parseInt(r[COUNTER_KEY]) || 0; // [GÜVENLIK 12] parseInt — string enjeksiyonu önlemi
  const next = cur + 1;
  await chrome.storage.local.set({ [COUNTER_KEY]: next });
  return next;
}

// ─── DOSYA ADI ────────────────────────────────────────────────────────────────
function formatFilename(domain, counter, folder, ext) {
  const now  = new Date();
  const date = [now.getFullYear(), pad(now.getMonth()+1), pad(now.getDate())].join('-');
  const time = [pad(now.getHours()), pad(now.getMinutes()), pad(now.getSeconds())].join('-');
  const num  = String(counter).padStart(4, '0');

  // Tüm bileşenler daha önce sanitize edildi
  return `${sanitizeFolder(folder)}/ekran-goruntusu_${domain}_${date}_${time}_${num}.${ext}`;
}

function pad(n) { return String(n).padStart(2, '0'); }

// ─── DOMAIN TEMİZLE ───────────────────────────────────────────────────────────
function sanitizeDomain(url) {
  try {
    return new URL(url).hostname
      .replace(/^www\./, '')
      .replace(/[^a-z0-9-]/gi, '-')
      .replace(/-{2,}/g, '-')
      .substring(0, 40)
      || 'bilinmeyen';
  } catch { return 'bilinmeyen'; }
}

// ─── DOSYA ADI TEMİZLE ────────────────────────────────────────────────────────
/**
 * [GÜVENLIK 13] Path traversal saldırısını önler.
 * Örn: "../../etc/passwd" → "____etc_passwd"
 */
function sanitizeFilename(name) {
  if (typeof name !== 'string') return 'ekran-goruntusu.png';

  return name
    .replace(/\\/g, '/')              // Ters bölü → düz bölü
    .replace(/\.\./g, '_')            // Path traversal: ".." → "_"
    .replace(/[<>:"|?*\x00-\x1f]/g, '_') // Windows/Linux yasak karakterler
    .substring(0, MAX_FILENAME_LEN)
    || 'ekran-goruntusu.png';
}

// ─── KLASÖR ADI TEMİZLE ───────────────────────────────────────────────────────
function sanitizeFolder(folder) {
  if (typeof folder !== 'string') return 'Screenshots';

  return folder
    .replace(/\.\./g, '_')
    .replace(/[<>:"|?*\\/\x00-\x1f]/g, '_')
    .trim()
    .substring(0, MAX_FOLDER_LEN)
    || 'Screenshots';
}

// ─── DOSYA İNDİR ─────────────────────────────────────────────────────────────
function downloadFile(dataUrl, filename) {
  // [GÜVENLIK 14] İndirilecek dosya adı son kez temizlenir
  const safeFilename = sanitizeFilename(filename);

  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      { url: dataUrl, filename: safeFilename, saveAs: false, conflictAction: 'uniquify' },
      id => chrome.runtime.lastError
        ? reject(new Error(chrome.runtime.lastError.message))
        : resolve(id)
    );
  });
}

// ─── BLOB → DATA URL ─────────────────────────────────────────────────────────
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r   = new FileReader();
    r.onload  = () => resolve(r.result);
    r.onerror = () => reject(new Error('Dönüşüm hatası'));
    r.readAsDataURL(blob);
  });
}

// ─── BOYUT AL ────────────────────────────────────────────────────────────────
async function getImageDimensions(dataUrl) {
  const blob   = await (await fetch(dataUrl)).blob();
  assertSafeBlob(blob);
  const bitmap = await createImageBitmap(blob);
  return { width: bitmap.width, height: bitmap.height };
}

// ─── GÜVENLİK YARDIMCILARI ───────────────────────────────────────────────────

/**
 * [GÜVENLIK 15] Data URL format ve boyut doğrulaması.
 * Yalnızca "data:image/" önekli URL'lere izin verilir.
 * JavaScript URI gibi vektörleri engeller: "data:text/html,<script>..."
 */
function assertSafeDataUrl(value) {
  if (typeof value !== 'string') throw new Error('DataUrl string değil.');
  if (!value.startsWith('data:image/'))
    throw new Error('Geçersiz görüntü formatı.');
  if (value.length > MAX_IMAGE_BYTES)
    throw new Error('Görüntü boyutu çok büyük (max 50 MB).');
}

/**
 * Blob boyut doğrulaması.
 */
function assertSafeBlob(blob) {
  if (blob.size > MAX_IMAGE_BYTES)
    throw new Error('Blob boyutu aşıldı (max 50 MB).');
  if (!blob.type.startsWith('image/'))
    throw new Error('Geçersiz blob tipi: ' + blob.type);
}

/**
 * Promise'e timeout ekler.
 */
function withTimeout(promise, ms, errorMsg) {
  const timer = new Promise((_, reject) =>
    setTimeout(() => reject(new Error(errorMsg)), ms)
  );
  return Promise.race([promise, timer]);
}

/**
 * Sayıyı [min, max] aralığına kısar.
 */
function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}
