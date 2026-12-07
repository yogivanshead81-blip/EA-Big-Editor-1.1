# EA BIG Editor — Panduan APK & Mode Offline

Paket ini berisi dua hal utama:
1. **`dist/`** — Hasil build produksi 100% offline (tanpa permintaan jaringan eksternal) yang dilengkapi Service Worker Cache-First (`sw.js`) dan Web App Manifest (`manifest.json`).
2. **Berkas Kode Pemrograman** — Seluruh kode sumber (`src/`, `public/`, `index.html`, `package.json`, `vite.config.ts`, `tsconfig.json`, `netlify.toml`, `capacitor.config.json`) untuk dikompilasi ulang, dideploy ke GitHub/Netlify (`npm run build` → `dist`), atau dibungkus menjadi APK Android.

---

## Opsi 1: Pasang Langsung sebagai Aplikasi Offline di Android (PWA)

1. Layani folder `dist/` lewat HTTPS atau localhost (mis. `npx vite preview`).
2. Buka di Google Chrome Android lalu ketuk tombol **Pasang Aplikasi Offline** atau buka menu Chrome (`⋮`) → **Tambahkan ke layar utama / Install app**.
3. Aplikasi akan terpasang ke layar utama dan dapat membuka, mengedit teks/hex/tekstur gambar `.msh`/`.big`, serta mengemas ulang `.big` tanpa koneksi internet.

---

## Opsi 2: Bungkus Folder `dist/` Menjadi File `.apk` Android (Capacitor)

Prasyarat di PC/Laptop: **Node.js 20+** dan **Android Studio (Android SDK)**.

1. Ekstrak seluruh isi arsip `.zip` ini ke satu folder.
2. Jalankan perintah berikut di terminal pada folder proyek:

```bash
npm install
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap add android
npx cap sync android
```

3. Buka proyek Android di Android Studio atau bangun APK langsung dari terminal:

```bash
# Membuka proyek di Android Studio (Build > Build Bundle(s) / APK(s) > Build APK(s)):
npx cap open android

# Atau langsung build debug APK lewat Gradle (tanpa membuka GUI):
cd android
./gradlew assembleDebug
```

File `.apk` hasil kompilasi akan berada di:
`android/app/build/outputs/apk/debug/app-debug.apk`

> Catatan: `capacitor.config.json` sudah dikonfigurasi dengan `"webDir": "dist"` dan `"androidScheme": "https"` agar modul ES, Web Workers/Canvas, IndexedDB, Blob file slicing, dan pemilih berkas Android berjalan penuh secara offline di dalam WebView APK.
