// ================================================================
// content.js — İçerik Scripti
// Görev: Sayfa üzerinde alan seçim overlay'i, geri sayım,
//        toast bildirimleri ve clipboard yönetimi
// ================================================================

// ─── Çift Yükleme Koruması ────────────────────────────────────────────────────
// Uzantı yüklenmeden önce açık sayfalara dinamik inject yapıldığında
// content_scripts bildirimi de tetiklenebilir — iki kez çalışmayı önler.
if (window.__egatContentScript) {
  // Zaten yüklü: sadece PING'e cevap ver, yeni listener kaydetme
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'PING') sendResponse({ ok: true });
  });
  throw new Error('egat: content script already loaded, skipping re-init');
}
window.__egatContentScript = true;

// ─── Durum ───────────────────────────────────────────────────────────────────
const SEL = {
  active:   false,
  dragging: false,
  startX: 0, startY: 0,
  curX:   0, curY:   0,
  mode:   'area'   // 'area' | 'delayed'
};

let overlayEl, selBoxEl, infoEl, instructEl, toastEl, countdownEl;

// ─── Mesaj Dinleyici ─────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;

  // PING: popup content script'in canlı olup olmadığını kontrol eder
  if (msg.type === 'PING') {
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === 'START_SELECTION' && !SEL.active) {
    // [GÜVENLİK] mode değerini beyaz listeye göre doğrula
    const allowedModes = ['area', 'visible', 'delayed'];
    SEL.mode = allowedModes.includes(msg.mode) ? msg.mode : 'area';

    // [GÜVENLİK] delay değerini sınırla — keyfi büyük değer engeli
    const delay = clampDelay(msg.delay);

    if (SEL.mode === 'delayed') {
      startCountdown(delay, () => captureVisible(sendResponse));
    } else if (SEL.mode === 'visible') {
      captureVisible(sendResponse);
    } else {
      activateSelection();
    }
    sendResponse({ ok: true });
  }
});

// ─── TAM GÖRÜNÜR ALAN YAKALAMA ────────────────────────────────────────────────
function captureVisible(sendResponse) {
  chrome.runtime.sendMessage({ type: 'CAPTURE_VISIBLE' }, resp => {
    if (resp?.success) {
      showToast(resp.openedEditor
        ? 'Editör açılıyor…'
        : `Kaydedildi: ${resp.filename?.split('/').pop()}`, 'success');
    } else {
      showToast('Hata: ' + (resp?.error ?? 'Bilinmeyen'), 'error');
    }
  });
}

// ─── GERİ SAYIM OVERLAY ───────────────────────────────────────────────────────
function startCountdown(seconds, onDone) {
  countdownEl = mkEl('div', 'egat-countdown');
  document.body.appendChild(countdownEl);

  let remaining = seconds;
  const tick = () => {
    countdownEl.textContent = remaining;
    if (remaining <= 0) {
      countdownEl.remove();
      countdownEl = null;
      onDone();
      return;
    }
    remaining--;
    setTimeout(tick, 1000);
  };
  tick();
}

// ─── SEÇİM OVERLAY AKTİF ET ──────────────────────────────────────────────────
function activateSelection() {
  SEL.active = SEL.dragging = false;
  SEL.active = true;

  // Katmanlar
  overlayEl  = mkEl('div',  'egat-overlay');
  selBoxEl   = mkEl('div',  'egat-sel-box');
  infoEl     = mkEl('div',  'egat-info');
  instructEl = mkEl('div',  'egat-instruct');

  instructEl.textContent = '✂  Sürükleyerek alan seçin    |    ESC: İptal';
  selBoxEl.style.display = 'none';
  selBoxEl.appendChild(infoEl);

  overlayEl.appendChild(selBoxEl);
  overlayEl.appendChild(instructEl);
  document.body.appendChild(overlayEl);

  overlayEl.addEventListener('mousedown', onDown);
  overlayEl.addEventListener('mousemove', onMove);
  overlayEl.addEventListener('mouseup',   onUp);
  document.addEventListener('keydown',    onKey);
}

function deactivateSelection() {
  SEL.active = SEL.dragging = false;
  if (overlayEl) {
    overlayEl.removeEventListener('mousedown', onDown);
    overlayEl.removeEventListener('mousemove', onMove);
    overlayEl.removeEventListener('mouseup',   onUp);
    overlayEl.remove();
  }
  document.removeEventListener('keydown', onKey);
  overlayEl = selBoxEl = infoEl = instructEl = null;
}

// ─── FARE OLAYLARI ────────────────────────────────────────────────────────────
function onDown(e) {
  if (e.button !== 0) return;
  e.preventDefault();
  SEL.dragging = true;
  SEL.startX = SEL.curX = e.clientX;
  SEL.startY = SEL.curY = e.clientY;
  selBoxEl.style.display = 'block';
  instructEl.style.opacity = '0';
  redrawBox();
}

function onMove(e) {
  if (!SEL.dragging) return;
  e.preventDefault();
  SEL.curX = e.clientX;
  SEL.curY = e.clientY;
  redrawBox();
}

function onUp(e) {
  if (!SEL.dragging || e.button !== 0) return;
  e.preventDefault();
  SEL.dragging = false;

  const r = normRect();
  if (r.w < 10 || r.h < 10) {
    showToast('Seçim çok küçük, daha büyük bir alan deneyin.', 'warning');
    deactivateSelection();
    return;
  }

  deactivateSelection();
  // Overlay DOM'dan kalksın, sonra yakala
  setTimeout(() => sendCapture(r), 80);
}

function onKey(e) {
  if (e.key === 'Escape') { showToast('İptal edildi.', 'info'); deactivateSelection(); }
}

// ─── SEÇİM KUTUSUNU GÜNCELLE ─────────────────────────────────────────────────
function redrawBox() {
  const { x, y, w, h } = normRect();

  Object.assign(selBoxEl.style, {
    left:   x + 'px', top:    y + 'px',
    width:  w + 'px', height: h + 'px'
  });

  // Boyut ve koordinat bilgisi — güvenli textContent
  infoEl.textContent = `${w} × ${h}    (${x}, ${y})`;

  // Bilgi kutusunu seçim kutusunun dışına taşı
  infoEl.style.top    = y < 40 ? 'calc(100% + 7px)' : 'auto';
  infoEl.style.bottom = y < 40 ? 'auto' : 'calc(100% + 7px)';
}

function normRect() {
  return {
    x: Math.min(SEL.startX, SEL.curX),
    y: Math.min(SEL.startY, SEL.curY),
    w: Math.abs(SEL.curX - SEL.startX),
    h: Math.abs(SEL.curY - SEL.startY)
  };
}

// ─── BACKGROUND'A YAKALAMA İSTEĞİ GÖNDER ─────────────────────────────────────
function sendCapture(r) {
  chrome.runtime.sendMessage(
    {
      type: 'CAPTURE_AREA',
      payload: {
        x: r.x, y: r.y,
        width: r.w, height: r.h,
        dpr: window.devicePixelRatio || 1
      }
    },
    resp => {
      if (chrome.runtime.lastError) {
        showToast('Hata: ' + chrome.runtime.lastError.message, 'error');
        return;
      }
      if (resp?.success) {
        showToast(resp.openedEditor
          ? '✏ Editör açılıyor…'
          : `✓ Kaydedildi: ${resp.filename?.split('/').pop()}`, 'success');
      } else {
        showToast('Kayıt başarısız: ' + (resp?.error ?? '?'), 'error');
      }
    }
  );
}

// ─── TOAST BİLDİRİMİ ─────────────────────────────────────────────────────────
function showToast(msg, type = 'info') {
  if (toastEl) toastEl.remove();
  toastEl = mkEl('div', `egat-toast egat-toast--${type}`);
  toastEl.textContent = msg; // XSS güvenli
  document.body.appendChild(toastEl);
  setTimeout(() => {
    toastEl?.classList.add('egat-toast--out');
    setTimeout(() => { toastEl?.remove(); toastEl = null; }, 380);
  }, 3200);
}

// ─── YARDIMCILAR ─────────────────────────────────────────────────────────────
function mkEl(tag, cls) {
  const el = document.createElement(tag);
  cls.trim().split(/\s+/).forEach(c => el.classList.add(c));
  return el;
}

/**
 * [GÜVENLİK] Gecikme süresini kabul edilebilir aralıkla sınırlar.
 * Keyfi büyük değer (ör. delay=999999) sayfayı donduramaz.
 */
function clampDelay(val) {
  const n = parseInt(val, 10);
  if (!Number.isFinite(n)) return 3;
  return Math.min(60, Math.max(1, n));
}
