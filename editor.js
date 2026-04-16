// ================================================================
// editor.js — Annotation Editör Mantığı
// Araçlar: Kalem, Çizgi, Ok, Dikdörtgen, Elips, Metin,
//          Vurgulama, Bulanık/Sansür, Silgi
// ================================================================

// ─── DOM Referansları ─────────────────────────────────────────────────────────
const canvas        = document.getElementById('mainCanvas');
const ctx           = canvas.getContext('2d');
const loadingEl     = document.getElementById('loading');
const sizeSlider    = document.getElementById('sizeSlider');
const sizeVal       = document.getElementById('sizeVal');
const opacitySlider = document.getElementById('opacitySlider');
const opacityVal    = document.getElementById('opacityVal');
const colorPicker   = document.getElementById('colorPicker');
const statusTool    = document.getElementById('statusTool');
const statusCoords  = document.getElementById('statusCoords');
const statusZoom    = document.getElementById('statusZoom');
const imgSize       = document.getElementById('imgSize');

// ─── Editör Durumu ────────────────────────────────────────────────────────────
const state = {
  tool:     'pen',
  color:    '#ef4444',
  size:     3,
  opacity:  1.0,
  drawing:  false,
  startX:   0, startY: 0,
  lastX:    0, lastY:  0,
  penPoints: [],          // Kalem yolu noktaları
  zoom:     1.0,
  panX:     0, panY: 0,
  filename: 'ekran-goruntusu.png'
};

// Undo/redo geçmişi (ImageData snapshot'ları)
const undoStack = [];
const redoStack = [];
const MAX_UNDO  = 25;

// Orijinal görüntü (annotationdan önce)
let baseImage = null; // HTMLImageElement

// Aktif metin girişi
let activeTextInput = null;

// ─── BAŞLATMA ────────────────────────────────────────────────────────────────
(async function init() {
  try {
    const result = await chrome.storage.session.get('pendingCapture');
    const data   = result.pendingCapture;

    // [GÜVENLİK 1] Storage'dan okunan veri katı biçimde doğrulanır.
    // "data:image/" dışındaki URL'ler (data:text/html vb.) reddedilir.
    if (!data || typeof data !== 'object') {
      return setLoadError('Görüntü bulunamadı. Lütfen tekrar ekran görüntüsü alın.');
    }

    const { dataUrl, filename } = data;

    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
      return setLoadError('Geçersiz görüntü formatı.');
    }
    if (dataUrl.length > 52_428_800) { // 50 MB
      return setLoadError('Görüntü boyutu çok büyük (max 50 MB).');
    }

    // [GÜVENLİK 2] Dosya adını güvenli hale getir — path traversal önlemi
    state.filename = sanitizeFilename(filename);

    await chrome.storage.session.remove('pendingCapture');

    baseImage = await loadImage(dataUrl);

    canvas.width  = baseImage.naturalWidth;
    canvas.height = baseImage.naturalHeight;
    ctx.drawImage(baseImage, 0, 0);

    saveSnapshot();

    // textContent ile güvenli yaz — innerHTML kullanılmıyor
    imgSize.textContent = `${baseImage.naturalWidth} × ${baseImage.naturalHeight}`;

    loadingEl.style.display = 'none';
    canvas.style.display    = 'block';

    fitCanvas();
    window.addEventListener('resize', fitCanvas);

  } catch (err) {
    // [GÜVENLİK 3] Hata mesajı textContent ile yazılır — innerHTML + string concat engeli
    setLoadError('Hata: ' + err.message);
  }
})();

/** Yükleme hatasını innerHTML'siz göster */
function setLoadError(msg) {
  const p = document.createElement('p');
  p.style.color = '#ef4444';
  p.textContent = msg; // XSS güvenli — textContent
  loadingEl.textContent = '';
  loadingEl.appendChild(p);
}

// ─── CANVAS PENCEREYE SIĞDIR ──────────────────────────────────────────────────
function fitCanvas() {
  const wrapper = document.getElementById('canvasWrapper');
  const wW = wrapper.clientWidth  - 48;
  const wH = wrapper.clientHeight - 48;

  const scaleX = wW / canvas.width;
  const scaleY = wH / canvas.height;
  state.zoom   = Math.min(scaleX, scaleY, 1);

  canvas.style.width  = (canvas.width  * state.zoom) + 'px';
  canvas.style.height = (canvas.height * state.zoom) + 'px';
  statusZoom.textContent = `%${Math.round(state.zoom * 100)}`;
}

// ─── ARAÇ SEÇİMİ ─────────────────────────────────────────────────────────────
document.querySelectorAll('.tool').forEach(btn => {
  btn.addEventListener('click', () => {
    commitTextInput();
    document.querySelectorAll('.tool').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.tool = btn.dataset.tool;
    statusTool.textContent = 'Araç: ' + btn.title.split(' ')[0];
    canvas.style.cursor = state.tool === 'text' ? 'text' : 'crosshair';
  });
});

// Klavye kısayolları
document.addEventListener('keydown', e => {
  if (activeTextInput && e.key !== 'Escape') return;
  const map = { p:'pen', l:'line', a:'arrow', r:'rect', e:'ellipse',
                t:'text', h:'highlight', b:'blur', x:'eraser' };
  if (map[e.key]) {
    document.querySelector(`[data-tool="${map[e.key]}"]`)?.click();
    return;
  }
  if (e.ctrlKey && e.key === 'z') { e.preventDefault(); undo(); }
  if (e.ctrlKey && e.key === 'y') { e.preventDefault(); redo(); }
  if (e.ctrlKey && e.key === 'c') { e.preventDefault(); copyToClipboard(); }
  if (e.key === 'Escape') commitTextInput();
});

// ─── RENK & BOYUT KONTROLLERİ ────────────────────────────────────────────────
colorPicker.addEventListener('input',  e => state.color = e.target.value);
colorPicker.addEventListener('change', e => state.color = e.target.value);

document.querySelectorAll('.qc').forEach(btn => {
  btn.addEventListener('click', () => {
    state.color = btn.dataset.color;
    colorPicker.value = btn.dataset.color;
  });
});

sizeSlider.addEventListener('input', e => {
  state.size = +e.target.value;
  sizeVal.textContent = state.size;
});

opacitySlider.addEventListener('input', e => {
  state.opacity = +e.target.value / 100;
  opacityVal.textContent = e.target.value + '%';
});

// ─── CANVAS FARE OLAYLARI ─────────────────────────────────────────────────────
canvas.addEventListener('mousedown', onMouseDown);
canvas.addEventListener('mousemove', onMouseMove);
canvas.addEventListener('mouseup',   onMouseUp);
canvas.addEventListener('mouseleave',onMouseLeave);
canvas.addEventListener('mousemove', updateCoords);

function canvasXY(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: Math.round((e.clientX - rect.left)  / state.zoom),
    y: Math.round((e.clientY - rect.top) / state.zoom)
  };
}

function onMouseDown(e) {
  if (e.button !== 0) return;
  commitTextInput();

  const { x, y } = canvasXY(e);
  state.drawing  = true;
  state.startX   = state.lastX = x;
  state.startY   = state.lastY = y;
  state.penPoints = [{ x, y }];

  if (state.tool === 'text') {
    state.drawing = false;
    placeTextInput(x, y);
  }
}

function onMouseMove(e) {
  if (!state.drawing) return;
  const { x, y } = canvasXY(e);

  if (state.tool === 'pen' || state.tool === 'eraser') {
    drawSegment(state.lastX, state.lastY, x, y);
    state.penPoints.push({ x, y });
    state.lastX = x;
    state.lastY = y;
    return;
  }

  // Diğer araçlar: preview — son snapshot'tan yeniden çiz
  restoreLastSnapshot();
  drawShape(state.tool, state.startX, state.startY, x, y, false);
}

function onMouseUp(e) {
  if (!state.drawing) return;
  state.drawing = false;

  const { x, y } = canvasXY(e);

  if (state.tool === 'pen' || state.tool === 'eraser') {
    // Kalem için son nokta zaten çizildi
  } else {
    restoreLastSnapshot();
    drawShape(state.tool, state.startX, state.startY, x, y, true);
  }

  saveSnapshot();
}

function onMouseLeave() {
  if (state.drawing && (state.tool === 'pen' || state.tool === 'eraser')) {
    state.drawing = false;
    saveSnapshot();
  }
}

function updateCoords(e) {
  const { x, y } = canvasXY(e);
  statusCoords.textContent = `x: ${x}  y: ${y}`;
}

// ─── ÇİZİM FONKSİYONLARI ─────────────────────────────────────────────────────

/** Kalem & Silgi: iki nokta arası segment */
function drawSegment(x1, y1, x2, y2) {
  ctx.save();
  ctx.globalAlpha = state.opacity;
  ctx.strokeStyle = state.tool === 'eraser' ? '#FFFFFF00' : state.color;
  ctx.lineWidth   = state.size;
  ctx.lineCap     = 'round';
  ctx.lineJoin    = 'round';

  if (state.tool === 'eraser') {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = 'rgba(0,0,0,1)';
  }

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

/** Tüm şekil araçları: commit=false → preview, commit=true → final */
function drawShape(tool, x1, y1, x2, y2, commit) {
  ctx.save();
  ctx.globalAlpha = state.opacity;
  ctx.strokeStyle = state.color;
  ctx.fillStyle   = state.color;
  ctx.lineWidth   = state.size;
  ctx.lineCap     = 'round';
  ctx.lineJoin    = 'round';

  switch (tool) {

    case 'line':
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      break;

    case 'arrow':
      drawArrow(x1, y1, x2, y2);
      break;

    case 'rect':
      ctx.beginPath();
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      break;

    case 'ellipse': {
      const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
      const rx = Math.abs(x2 - x1) / 2, ry = Math.abs(y2 - y1) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(rx,1), Math.max(ry,1), 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }

    case 'highlight': {
      ctx.globalAlpha = Math.min(state.opacity, 0.38);
      ctx.fillStyle   = state.color;
      ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
      break;
    }

    case 'blur':
      if (commit) applyBlur(x1, y1, x2, y2);
      else {
        // Preview: kesik kenarlı dikdörtgen
        ctx.save();
        ctx.setLineDash([6, 4]);
        ctx.globalAlpha = 0.7;
        ctx.strokeStyle = '#fff';
        ctx.lineWidth   = 1.5;
        ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
        ctx.restore();
      }
      break;
  }

  ctx.restore();
}

/** Ok çizgisi + üçgen uç */
function drawArrow(x1, y1, x2, y2) {
  const angle   = Math.atan2(y2 - y1, x2 - x1);
  const headLen = Math.max(12, state.size * 4);
  const hAngle  = Math.PI / 6;

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  // Dolu ok ucu
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - headLen * Math.cos(angle - hAngle), y2 - headLen * Math.sin(angle - hAngle));
  ctx.lineTo(x2 - headLen * Math.cos(angle + hAngle), y2 - headLen * Math.sin(angle + hAngle));
  ctx.closePath();
  ctx.fill();
}

/** Pikselleştirme (bulanık/sansür) uygula */
function applyBlur(x1, y1, x2, y2) {
  const lx = Math.min(x1, x2), ly = Math.min(y1, y2);
  const w  = Math.abs(x2 - x1), h  = Math.abs(y2 - y1);
  if (w < 4 || h < 4) return;

  const blockSize  = Math.max(8, Math.round(Math.min(w, h) / 10));
  const tmpCanvas  = document.createElement('canvas');
  const tmpCtx     = tmpCanvas.getContext('2d');

  // Küçük boyuta indir (pikselasyon efekti)
  const tW = Math.max(1, Math.round(w / blockSize));
  const tH = Math.max(1, Math.round(h / blockSize));
  tmpCanvas.width  = tW;
  tmpCanvas.height = tH;
  tmpCtx.drawImage(canvas, lx, ly, w, h, 0, 0, tW, tH);

  // Geri büyüt (keskin kenarlı piksel blokları)
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmpCanvas, 0, 0, tW, tH, lx, ly, w, h);
  ctx.restore();
}

// ─── METİN ARACI ─────────────────────────────────────────────────────────────
function placeTextInput(x, y) {
  if (activeTextInput) commitTextInput();

  const wrapper = document.getElementById('canvasWrapper');
  const rect    = canvas.getBoundingClientRect();

  const inp = document.createElement('input');
  inp.type  = 'text';
  inp.id    = 'activeText';
  inp.placeholder = 'Metin yazın…';

  const fontSize = Math.max(12, state.size * 5);
  Object.assign(inp.style, {
    position:   'absolute',
    left:       (rect.left + x * state.zoom + wrapper.scrollLeft) + 'px',
    top:        (rect.top  + y * state.zoom + wrapper.scrollTop  - wrapper.getBoundingClientRect().top) + 'px',
    fontSize:   fontSize + 'px',
    color:      state.color,
    background: 'transparent',
    border:     '1.5px dashed ' + state.color,
    outline:    'none',
    minWidth:   '120px',
    padding:    '2px 4px',
    fontFamily: '"Segoe UI", system-ui, sans-serif',
    fontWeight: '600',
    zIndex:     '9999',
    opacity:    String(state.opacity),
    borderRadius: '2px'
  });

  inp.dataset.canvasX = x;
  inp.dataset.canvasY = y;
  inp.dataset.fontSize = fontSize;

  wrapper.appendChild(inp);
  activeTextInput = inp;
  inp.focus();

  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === 'Escape') commitTextInput();
    e.stopPropagation();
  });
}

function commitTextInput() {
  if (!activeTextInput) return;
  const inp = activeTextInput;
  activeTextInput = null;

  const text = inp.value.trim();
  inp.remove();

  if (!text) return;

  const x    = +inp.dataset.canvasX;
  const y    = +inp.dataset.canvasY;
  const size = +inp.dataset.fontSize;

  ctx.save();
  ctx.globalAlpha = state.opacity;
  ctx.fillStyle   = state.color;
  ctx.font        = `600 ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillText(text, x, y + size);
  ctx.restore();

  saveSnapshot();
}

// ─── UNDO / REDO ─────────────────────────────────────────────────────────────
function saveSnapshot() {
  const snap = ctx.getImageData(0, 0, canvas.width, canvas.height);
  undoStack.push(snap);
  if (undoStack.length > MAX_UNDO) undoStack.shift();
  redoStack.length = 0; // yeni adım → redo geçmişini temizle
}

function restoreLastSnapshot() {
  if (undoStack.length === 0) return;
  ctx.putImageData(undoStack[undoStack.length - 1], 0, 0);
}

function undo() {
  if (undoStack.length < 2) return;
  redoStack.push(undoStack.pop());
  ctx.putImageData(undoStack[undoStack.length - 1], 0, 0);
}

function redo() {
  if (redoStack.length === 0) return;
  const snap = redoStack.pop();
  undoStack.push(snap);
  ctx.putImageData(snap, 0, 0);
}

// ─── KAYDET / KOPYALA ────────────────────────────────────────────────────────
document.getElementById('btnUndo').addEventListener('click', undo);
document.getElementById('btnRedo').addEventListener('click', redo);

document.getElementById('btnSavePng').addEventListener('click', () => saveAs('png'));
document.getElementById('btnSaveJpg').addEventListener('click', () => saveAs('jpg'));

document.getElementById('btnCopy').addEventListener('click', copyToClipboard);

document.getElementById('btnDiscard').addEventListener('click', () => {
  if (confirm('Değişiklikler kaydedilmeden kapatılsın mı?')) window.close();
});

function saveAs(fmt) {
  commitTextInput();

  // [GÜVENLİK 4] Format beyaz listesi — keyfi MIME tipi enjeksiyonunu engeller
  const allowedFmts = { png: 'image/png', jpg: 'image/jpeg' };
  const mimeType = allowedFmts[fmt] ?? 'image/png';
  const safeFmt  = allowedFmts[fmt] ? fmt : 'png';
  const quality  = safeFmt === 'jpg' ? 0.92 : 1;

  canvas.toBlob(blob => {
    if (!blob) return;
    const reader = new FileReader();
    reader.onload = () => {
      // [GÜVENLİK 5] Dosya adı uzantısı regex ile değiştirilerek enjeksiyon önlenir
      const baseName = sanitizeFilename(state.filename).replace(/\.[^.]+$/, '');
      chrome.runtime.sendMessage({
        type:    'SAVE_FROM_EDITOR',
        payload: { dataUrl: reader.result, filename: baseName + '.' + safeFmt }
      }, resp => {
        if (resp?.success) {
          // textContent üzerinden gösterildiği için güvenli
          showStatus('✓ Kaydedildi: ' + (resp.filename?.split('/').pop() ?? ''), 'success');
        } else {
          showStatus('Kayıt hatası: ' + (resp?.error ?? '?'), 'error');
        }
      });
    };
    reader.readAsDataURL(blob);
  }, mimeType, quality);
}

async function copyToClipboard() {
  commitTextInput();
  try {
    const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': blob })
    ]);
    showStatus('✓ Panoya kopyalandı!', 'success');
  } catch (err) {
    showStatus('Kopyalama hatası: ' + err.message, 'error');
  }
}

// ─── YARDIMCILAR ─────────────────────────────────────────────────────────────
function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img   = new Image();
    img.onload  = () => resolve(img);
    img.onerror = () => reject(new Error('Görüntü yüklenemedi'));
    // [GÜVENLİK 6] img.src'e yalnızca doğrulanmış data:image/ URL atanır
    // (init() içinde assertSafeDataUrl benzeri kontrol zaten yapıldı)
    img.src = src;
  });
}

/**
 * Durum çubuğuna mesaj yaz — tamamen textContent tabanlı, XSS riski sıfır.
 */
function showStatus(msg, type = 'info') {
  // [GÜVENLİK 7] Kullanıcıya gelen tüm mesajlar textContent ile yazılır
  statusTool.textContent = msg;
  statusTool.className   = 'status-' + type;
  setTimeout(() => {
    statusTool.textContent = 'Araç: ' + state.tool;
    statusTool.className   = '';
  }, 3000);
}

/**
 * [GÜVENLİK 8] Dosya adı sanitizasyonu — path traversal ve tehlikeli karakter engeli.
 * Background'daki sanitizeFilename ile aynı mantık; editör kendi savunmasını da yapar.
 */
function sanitizeFilename(name) {
  if (typeof name !== 'string') return 'ekran-goruntusu.png';
  return name
    .replace(/\\/g, '/')
    .replace(/\.\./g, '_')
    .replace(/[<>:"|?*\x00-\x1f]/g, '_')
    .substring(0, 200)
    || 'ekran-goruntusu.png';
}
