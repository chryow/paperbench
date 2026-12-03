# PAPERBENCH

A 100% local, offline-ready PDF & Image utility PWA designed for **$0 static deployment on Vercel** — zero backend, zero database, zero external uploads, and an **Editorial E-Ink** interface.

## Tools

1. **PDF ORGANIZE** — Merge multiple PDFs, render local page thumbnails via `pdfjs-dist`, drag or nudge (`←`/`→`) pages to reorder, bulk rotate/reverse/delete, zoom-inspect full-size sheets, extract validated page ranges (`1-3, 5, 8-10`), or burst every page into a `.zip`.
2. **PDF COMPRESS** — Compare **Keep Text (Lossless Structure Repack)**, **Smallest File (Rasterize Pages)** with 150 / 110 / 85 DPI presets + quality (`0.35–0.90`) + **Grayscale (B&W Document)**, and **Target File Size (Auto-Fit MB)**, with local password unlock for owned encrypted PDFs and job cancellation (`ABORT`).
3. **PDF ↔ IMAGES** — Assemble `PNG`, `JPG`, `WebP`, or `HEIC` images into a PDF (`Fit to Image`, `A4 Portrait`, `Letter`; `0px` / `Compact` / `Standard` margins), or render PDF pages to `PNG`/`JPG`/`WebP` (`1x`, `1.5x`, `2x`) with batch `.zip` export and local password unlock.
4. **IMAGE CONVERT** — Batch convert `PNG`, `JPG`, `WebP`, and iOS `HEIC`/`HEIF` (lazy-loaded on demand via `heic-to` and cached offline via Workbox `CacheFirst`) with live side-by-side visual quality preview, aspect-locked resize bounds, and JPG transparency background fill.
5. **EXIF STRIP** — Pure TypeScript `ArrayBuffer` audit (`GPS TAGS`, `EXIF APP1`, `ICC PROFILE`, `PDF INFO HEADERS`) + 100% lossless binary scrubbing for **JPEG** (`APP1–APP15`, `COM`, with optional **ICC APP2** color profile preservation), **PNG** (`tEXt`, `zTXt`, `iTXt`, `eXIf`, `tIME`), **WebP** (`EXIF`/`XMP ` RIFF chunks + `VP8X` flag update), and **PDF** document headers.

## Workflow & Security Highlights

- **In-RAM Tool Chaining & Editable Output Filenames:** Rename files inline in the Output Receipt Ledger or hand outputs directly to the next tool (`→ COMPRESS`, `→ ORGANIZE`, `→ EXIF STRIP`, `→ CONVERT`, `→ PDF`) without touching disk.
- **Hardened Static Security Headers:** `vercel.json` ships strict CSP (`default-src 'self'; connect-src 'self' blob: data:; form-action 'none'; object-src 'none'`), HSTS, `COOP`, `CORP`, `Referrer-Policy: no-referrer`, and `Permissions-Policy`.
- **Safe Local Parsers:** Download/ZIP filenames are sanitized against path traversal and ZIP Slip; binary EXIF/RIFF/PNG parsers cap segment and IFD iterations against malformed inputs.

## Local Development

```bash
npm install
npm run dev
```

## Lint, Tests & Production Build

```bash
npm run lint
npm test
npm run build
```

## Deploy to Vercel ($0 Static Hosting)

1. Import this repository into [vercel.com/new](https://vercel.com/new) (or run `npx vercel --prod`).
2. `vercel.json` is auto-detected (`Vite`, `npm run build`, output directory `dist`) — zero backend functions or environment variables required.
