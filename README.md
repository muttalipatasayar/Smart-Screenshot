<div align="center">

<img src="icons/icon128.png" width="96" height="96" alt="Smart Screenshot Logo" />

# Smart Screenshot — Ekran Görüntüsü Alıcı Pro

**Profesyonel Chrome eklentisi · Alan seçimi · Annotation editörü · Geçmiş yönetimi**

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/mv3/)
[![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)](LICENSE)
[![Version](https://img.shields.io/badge/Version-2.0.0-a855f7?style=flat-square)](manifest.json)
[![Security](https://img.shields.io/badge/Security-Hardened-ef4444?style=flat-square&logo=shield&logoColor=white)](#-güvenlik)

</div>

---

## 📸 Ekran Görüntüleri

<div align="center">

| Popup Arayüzü | Alan Seçimi | Annotation Editörü |
|:---:|:---:|:---:|
| ![Popup](https://placehold.co/260x320/1e293b/60a5fa?text=Popup+UI) | ![Selection](https://placehold.co/260x320/0f172a/3b82f6?text=Area+Selection) | ![Editor](https://placehold.co/260x320/0f172a/22c55e?text=Annotation+Editor) |

</div>

---

## ✨ Özellikler

### 🎯 Yakalama Modları
| Mod | Açıklama |
|-----|----------|
| **Alan Seç & Yakala** | Mouse ile sürükleyerek istediğiniz alanı seçin |
| **Tam Ekran Yakala** | Görünür viewport'un tamamını tek tıkla yakalayın |
| **Gecikmeli Seçim** | 3 / 5 / 10 saniyelik geri sayım sonrası alan seçimi |

### ✏️ Annotation Editörü (Ayrı Sekme)
- **Kalem** — Serbest çizim
- **Ok / Çizgi** — Yönlü ok ve düz çizgi araçları
- **Dikdörtgen / Elips** — Şekil araçları
- **Metin** — Tıkla-yaz metin ekleme
- **Vurgulama** — Yarı şeffaf highlight kutusu
- **Bulanıklaştır / Sansür** — Hassas bilgileri pikselleştir
- **Undo / Redo** — 25 adım geri alma (Ctrl+Z / Ctrl+Y)
- **Panoya Kopyala** — PNG olarak clipboard'a gönder
- **PNG / JPG** — İstediğiniz formatta kaydet

### 🕒 Geçmiş & Ayarlar
- Son **12 yakalamayı** thumbnail ile saklar
- **Format seçimi** — PNG / JPG / WebP
- **Kalite ayarı** — JPG/WebP için 50–100% sıkıştırma
- **Özel klasör** — İndirilenler altı kayıt yolu
- **Sayaç rozeti** — Popup'ta toplam görüntü sayısı

---

## 🛡️ Güvenlik

Bu uzantı **derinlemesine savunma** prensipleriyle geliştirilmiştir:

| Tehdit | Önlem |
|--------|-------|
| XSS | `innerHTML` tamamen kaldırıldı; tüm DOM yazımı `textContent` / `createElement` |
| Mesaj enjeksiyonu | `sender.id !== chrome.runtime.id` kontrolü (background + content) |
| Path traversal | `sanitizeFilename()` — `..`, `/`, `\` ve Windows yasak karakterleri temizler |
| Zararlı data URL | `assertSafeDataUrl()` — yalnızca `data:image/` önekli URL'ler kabul edilir |
| Storage poisoning | Geçmişten okunan thumbnail'lar `startsWith('data:image/')` ile doğrulanır |
| DoS / Flood | Rate limiting — `isRateLimited()` ile 300ms pencere sınırı |
| Sonsuz bekleme | `withTimeout()` — `captureVisibleTab` için 30 saniye zaman aşımı |
| Keyfi kod çalıştırma | **Content Security Policy**: `script-src 'self'; object-src 'none'` |
| Büyük dosya saldırısı | 50 MB blob sınırı, `assertSafeBlob()` ile tip doğrulama |
| Ayar manipülasyonu | Her ayar alanı beyaz liste + `clamp()` + `Boolean()` ile doğrulanır |

---

## 🚀 Kurulum

### Geliştirici Modu (Manuel Yükleme)

```bash
# 1. Repoyu klonlayın
git clone https://github.com/muttalipatasayar/Smart-Screenshot.git
cd Smart-Screenshot

# 2. İkonları oluşturun (generate_icons.html'i Chrome'da açın)
#    → "Tümünü İndir" butonuna basın
#    → icon16.png, icon48.png, icon128.png dosyalarını icons/ klasörüne koyun
```

```
Chrome → chrome://extensions
→ Geliştirici modu: AÇ
→ "Paketlenmemişi yükle" → Smart-Screenshot klasörünü seçin
→ Araç çubuğundaki 🧩 simgesinden uzantıyı sabitleyin
```

### Klasör Yapısı

```
Smart-Screenshot/
├── manifest.json          # Manifest V3 konfigürasyonu
├── background.js          # Service Worker — yakalama, format dönüşümü, geçmiş
├── content.js             # Overlay, alan seçimi, toast bildirimleri
├── editor.html            # Annotation editörü sayfası
├── editor.js              # Editör mantığı — çizim araçları, undo/redo
├── editor.css             # Editör stilleri (koyu tema)
├── popup.html             # Uzantı popup arayüzü
├── popup.js               # Popup mantığı — sekmeler, yakalama tetikleyicileri
├── popup.css              # Popup stilleri
├── styles.css             # Content script overlay stilleri
├── generate_icons.html    # Canvas tabanlı ikon üretici
├── make_icons.ps1         # PowerShell ile ikon üretici (otomatik)
└── icons/
    ├── icon16.png
    ├── icon48.png
    └── icon128.png
```

---

## 🏗️ Mimari

```
┌─────────────────────────────────────────────────────────────┐
│                        popup.js                             │
│  [Alan Seç]  [Tam Ekran]  [Gecikmeli]  [Geçmiş]  [Ayarlar] │
└───────┬─────────────┬──────────────────────────────────────┘
        │             │ tabId ile doğrudan
        │ START_      │ CAPTURE_VISIBLE
        │ SELECTION   ▼
        │      ┌─────────────────────────────────┐
        │      │        background.js             │
        │      │  captureVisibleTab()             │
        │      │  OffscreenCanvas crop/convert    │
        │      │  storage.session → editor.html   │
        │      │  chrome.downloads.download()     │
        │      └─────────┬───────────────────────┘
        │                │ pendingCapture
        ▼                ▼
┌───────────────┐  ┌─────────────┐
│  content.js   │  │ editor.html │
│  Overlay      │  │  Canvas     │
│  Alan seçimi  │  │  Annotate   │
│  Toast        │  │  Save/Copy  │
└───────────────┘  └─────────────┘
```

### Önemli Teknik Kararlar

| Konu | Yaklaşım | Neden |
|------|----------|-------|
| Görüntü kırpma | `OffscreenCanvas` (Service Worker) | DOM erişimi olmayan SW ortamında çalışır |
| HiDPI desteği | `window.devicePixelRatio` çarpımı | Retina ekranlarda net PNG |
| Editör geçişi | `chrome.storage.session` (in-memory) | Disk I/O olmadan hızlı veri aktarımı |
| Content script | Manifest + dinamik inject fallback | Uzantı sonrası açılan sayfalarda da çalışır |
| Undo sistemi | `ImageData` snapshot dizisi | Blur gibi destructive işlemlerde de undo mümkün |
| Dosya kayıt | `chrome.downloads` API | İndirilenler klasörü altında `Screenshots/` |

---

## ⌨️ Kısayollar

| Kısayol | Eylem |
|---------|-------|
| `ESC` | Alan seçimini iptal et |
| `P` | Kalem aracı |
| `L` | Çizgi aracı |
| `A` | Ok aracı |
| `R` | Dikdörtgen |
| `E` | Elips |
| `T` | Metin |
| `H` | Vurgulama |
| `B` | Bulanıklaştır |
| `X` | Silgi |
| `Ctrl+Z` | Geri al |
| `Ctrl+Y` | İleri al |
| `Ctrl+C` | Panoya kopyala |

---

## 🔧 İzinler

```json
"permissions": ["activeTab", "downloads", "storage", "tabs", "scripting", "clipboardWrite"]
```

| İzin | Kullanım |
|------|----------|
| `activeTab` | Aktif sekmenin görüntüsünü yakalamak |
| `downloads` | Dosyayı İndirilenler klasörüne kaydetmek |
| `storage` | Ayarlar, geçmiş ve sayacı saklamak |
| `tabs` | Tab bilgisini almak (windowId, url) |
| `scripting` | Yeni açılan sayfalara content script inject etmek |
| `clipboardWrite` | Annotated görüntüyü panoya kopyalamak |

---

## 🛠️ Teknolojiler

![JavaScript](https://img.shields.io/badge/JavaScript-ES2022-F7DF1E?style=flat-square&logo=javascript&logoColor=black)
![Chrome Extension](https://img.shields.io/badge/Chrome_Extension-MV3-4285F4?style=flat-square&logo=googlechrome&logoColor=white)
![Canvas API](https://img.shields.io/badge/Canvas-OffscreenCanvas-orange?style=flat-square)
![CSS3](https://img.shields.io/badge/CSS3-Dark_Theme-1572B6?style=flat-square&logo=css3)

- **Manifest V3** — Service Worker tabanlı arka plan
- **OffscreenCanvas** — Service Worker'da görüntü işleme
- **Canvas 2D API** — Annotation editörü
- **chrome.storage.session** — Hızlı in-memory veri aktarımı
- **chrome.scripting** — Dinamik content script injection
- **Clipboard API** — PNG panoya kopyalama

---

## 📄 Lisans

Bu proje [MIT Lisansı](LICENSE) ile lisanslanmıştır.

---

<div align="center">

**⭐ Beğendiyseniz yıldız vermeyi unutmayın!**

[🐛 Bug Bildir](https://github.com/muttalipatasayar/Smart-Screenshot/issues/new?template=bug_report.md) · [💡 Özellik İste](https://github.com/muttalipatasayar/Smart-Screenshot/issues/new?template=feature_request.md) · [📖 Wiki](https://github.com/muttalipatasayar/Smart-Screenshot/wiki)

Made with ❤️ by [muttalipatasayar](https://github.com/muttalipatasayar)

</div>
