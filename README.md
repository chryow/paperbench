# PAPERBENCH

A 100% local, offline-ready PDF & Image utility PWA designed for **$0 static deployment on Vercel** — zero backend, zero database, zero external uploads, and an **Editorial E-Ink** interface.

## Tools

1. **PDF ORGANIZE** — Merge multiple PDFs, render local page thumbnails via `pdfjs-dist`, drag or nudge (`←`/`→`) pages to reorder, rotate `90°`, extract validated page ranges (`1-3, 5, 8-10`), or burst every page into a `.zip`.
2. **PDF COMPRESS** — Compare **Keep Text (Lossless Structure Repack)** vs **Smallest File (Rasterize Pages)** with 150 / 110 / 85 DPI presets, custom JPEG quality (`0.35–0.90`), and a **Grayscale (B&W Document)** mode.
3. **PDF ↔ IMAGES** — Assemble `PNG`, `JPG`, `WebP`, or `HEIC` images into a PDF (`Fit to Image`, `A4 Portrait`, `Letter`; `0px` / `Compact` / `Standard` margins), or render PDF pages to `PNG`/`JPG`/`WebP` (`1x`, `1.5x`, `2x`) with batch `.zip` export.
4. **IMAGE CONVERT** — Batch convert `PNG`, `JPG`, `WebP`, and iOS `HEIC`/`HEIF` (dynamically lazy-loaded via `heic-to` on demand) with quality, aspect-locked resize bounds, and JPG transparency background fill.
5. **EXIF STRIP** — Pure TypeScript `ArrayBuffer` audit (`GPS TAGS`, `EXIF APP1 SEGMENT`, `CAMERA/SOFTWARE HEADERS`) + lossless binary scrubbing for JPEG (`APP1–APP15`, `COM`) and PNG (`tEXt`, `zTXt`, `iTXt`, `eXIf`, `tIME`), plus clean Canvas scrub for WebP.

## Local Development

```bash
npm install
npm run dev
```

## Tests & Production Build

```bash
npm test
npm run build
```

## Deploy to Vercel ($0 Static Hosting)

1. Push this repository to GitHub (or run `npx vercel --prod` locally).
2. Import the repository into Vercel — `vercel.json` is detected automatically:
   - **Framework Preset:** Vite
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. All static assets (including `pdf.worker.min.mjs`) are bundled locally and precached by `vite-plugin-pwa` for offline operation.
