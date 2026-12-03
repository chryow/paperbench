import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { canvasToBlob } from './imageEngine.ts';
import { injectSampleExifIntoJpeg } from './metadataScrubber.ts';

/**
 * Generates crisp Editorial E-Ink specimen PDFs and EXIF-tagged sample JPEGs
 * strictly in browser RAM so users can test every workflow immediately.
 */

export async function createSpecimenPdf(variant: 'dossier' | 'appendix' = 'dossier'): Promise<File> {
  const doc = await PDFDocument.create();
  doc.setTitle(
    variant === 'appendix'
      ? 'PaperBench Appendix — Material Ledger'
      : 'PaperBench Field Dossier — Issue 01'
  );
  doc.setAuthor('Editorial Press Lab');
  doc.setCreator('PaperBench Local Engine');
  doc.setProducer('pdf-lib (Browser RAM)');

  const serifBold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const sans = await doc.embedFont(StandardFonts.Helvetica);
  const mono = await doc.embedFont(StandardFonts.Courier);

  const paper = rgb(0.969, 0.961, 0.941);
  const surface = rgb(0.937, 0.925, 0.902);
  const ink = rgb(0.102, 0.102, 0.102);
  const graphite = rgb(0.42, 0.416, 0.396);
  const rule = rgb(0.831, 0.816, 0.784);
  const stamp = rgb(0.722, 0.29, 0.224);

  const sheets =
    variant === 'appendix'
      ? [
          {
            code: 'APPENDIX // 01',
            title: 'Archival Cotton Sheet Calibration',
            body: 'Drop this appendix alongside your primary dossier inside PDF ORGANIZE to test multi-document merge, drag reordering, 90-degree rotation, and ZIP burst splitting.',
            kind: 'bars'
          },
          {
            code: 'APPENDIX // 02',
            title: 'Monochrome Print Test Plate',
            body: 'Use PDF COMPRESS with the Grayscale (B&W Document) toggle to verify dramatic file size reductions on scanned reports and printed forms.',
            kind: 'swatches'
          }
        ]
      : [
          {
            code: 'SPECIMEN // SHEET 01',
            title: 'Local-First Document Architecture',
            body: 'Every PDF and image transformation inside PaperBench runs strictly in browser RAM. Zero bytes are uploaded to remote servers, and all workers are bundled locally for offline operation.',
            kind: 'reticle'
          },
          {
            code: 'SPECIMEN // SHEET 02',
            title: 'Compression & Raster Ledger',
            body: 'Compare Keep Text (Lossless Structure Repack) against Smallest File (Rasterize Pages at 150 / 110 / 85 DPI) and review exact byte savings in the printed Output Receipt.',
            kind: 'bars'
          },
          {
            code: 'SPECIMEN // SHEET 03',
            title: 'Rasterization & Page Range Export',
            body: 'Export selected ranges like 1-2 or 1, 3 into PNG, JPG, or WebP images at 1x, 1.5x, or 2x DPI scale with automatic ZIP archiving.',
            kind: 'swatches'
          }
        ];

  sheets.forEach((sheet, idx) => {
    const page = doc.addPage([595.28, 841.89]);
    const { width, height } = page.getSize();

    page.drawRectangle({ x: 0, y: 0, width, height, color: paper });
    page.drawRectangle({ x: 48, y: height - 64, width: width - 96, height: 2, color: ink });
    page.drawRectangle({ x: 48, y: height - 68, width: 120, height: 2, color: stamp });

    page.drawText(sheet.code, { x: 48, y: height - 92, size: 9.5, font: mono, color: graphite });
    page.drawText(sheet.title, { x: 48, y: height - 130, size: 24, font: serifBold, color: ink });

    const words = sheet.body.split(' ');
    let line = '';
    let y = height - 168;
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (sans.widthOfTextAtSize(next, 11.5) > width - 96) {
        page.drawText(line, { x: 48, y, size: 11.5, font: sans, color: ink });
        line = word;
        y -= 18;
      } else {
        line = next;
      }
    }
    if (line) page.drawText(line, { x: 48, y, size: 11.5, font: sans, color: ink });

    // Sharp editorial E-Ink plate frame (0px radius, 1px border)
    const boxY = 176;
    const boxH = 340;
    page.drawRectangle({
      x: 48,
      y: boxY,
      width: width - 96,
      height: boxH,
      color: surface,
      borderColor: ink,
      borderWidth: 1
    });

    if (sheet.kind === 'reticle') {
      const cx = width / 2;
      const cy = boxY + boxH / 2;
      [110, 74, 38].forEach((r, i) => {
        page.drawCircle({
          x: cx,
          y: cy,
          size: r,
          borderColor: i === 2 ? stamp : ink,
          borderWidth: i === 2 ? 2 : 1
        });
      });
      page.drawLine({ start: { x: 76, y: cy }, end: { x: width - 76, y: cy }, thickness: 0.75, color: rule });
      page.drawLine({ start: { x: cx, y: boxY + 24 }, end: { x: cx, y: boxY + boxH - 24 }, thickness: 0.75, color: rule });
      page.drawText('[ LOCAL ENGINE · 0 BYTES UPLOADED ]', {
        x: cx - 106,
        y: boxY + 18,
        size: 9,
        font: mono,
        color: graphite
      });
    } else if (sheet.kind === 'bars') {
      const values = [0.78, 0.54, 0.92, 0.44, 0.68, 0.84];
      values.forEach((v, i) => {
        const bx = 86 + i * 74;
        const bh = Math.round(v * 220);
        page.drawRectangle({
          x: bx,
          y: boxY + 54,
          width: 44,
          height: bh,
          color: i === 2 ? stamp : ink
        });
        page.drawText(`0${i + 1}`, { x: bx + 14, y: boxY + 32, size: 9, font: mono, color: graphite });
      });
    } else {
      const swatches = [
        { label: 'PRIMARY INK #1A1A1A', color: ink },
        { label: 'VERMILION #B84A39', color: stamp },
        { label: 'GRAPHITE #6B6A65', color: graphite },
        { label: 'PAPER STOCK #F7F5F0', color: paper }
      ];
      swatches.forEach((sw, i) => {
        const col = i % 2;
        const row = Math.floor(i / 2);
        const sx = 82 + col * 224;
        const sy = boxY + 190 - row * 130;
        page.drawRectangle({
          x: sx,
          y: sy,
          width: 192,
          height: 84,
          color: sw.color,
          borderColor: ink,
          borderWidth: 1
        });
        page.drawText(sw.label, { x: sx, y: sy - 16, size: 8.5, font: mono, color: ink });
      });
    }

    page.drawLine({ start: { x: 48, y: 80 }, end: { x: width - 48, y: 80 }, thickness: 1, color: ink });
    page.drawText(`PAPERBENCH SPECIMEN // ${variant.toUpperCase()}`, {
      x: 48,
      y: 58,
      size: 9,
      font: mono,
      color: graphite
    });
    page.drawText(`PAGE 0${idx + 1} / 0${sheets.length}`, {
      x: width - 122,
      y: 58,
      size: 9,
      font: mono,
      color: ink
    });
  });

  const bytes = await doc.save();
  const filename = variant === 'appendix' ? 'paperbench-appendix.pdf' : 'paperbench-dossier.pdf';
  return new File([new Uint8Array(bytes)], filename, { type: 'application/pdf' });
}

export async function createSpecimenImage(variant: 'plate-a' | 'plate-b' = 'plate-a'): Promise<File> {
  const width = variant === 'plate-b' ? 1200 : 1600;
  const height = variant === 'plate-b' ? 1500 : 1080;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable.');

  ctx.fillStyle = '#F7F5F0';
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = '#1A1A1A';
  ctx.lineWidth = 4;
  ctx.strokeRect(48, 48, width - 96, height - 96);

  ctx.fillStyle = '#EFECE6';
  ctx.fillRect(80, 80, width - 160, height * 0.56);

  ctx.fillStyle = '#1A1A1A';
  ctx.fillRect(110, 120, width * 0.38, height * 0.44);

  ctx.fillStyle = '#B84A39';
  ctx.beginPath();
  ctx.arc(width * 0.68, height * 0.36, Math.min(width, height) * 0.18, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#1A1A1A';
  ctx.font = 'bold 52px Georgia, serif';
  ctx.fillText(
    variant === 'plate-b' ? 'Editorial Specimen Plate B' : 'Editorial Specimen Plate A',
    84,
    height * 0.74
  );

  ctx.fillStyle = '#6B6A65';
  ctx.font = '24px Consolas, monospace';
  ctx.fillText(`${width} × ${height} PX  //  LOCAL RAM SPECIMEN`, 84, height * 0.80);

  // Add subtle deterministic film grain so compression deltas are realistic
  const imgData = ctx.getImageData(0, 0, width, height);
  const d = imgData.data;
  let seed = variant === 'plate-b' ? 7731 : 2049;
  for (let i = 0; i < d.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const n = ((seed >>> 25) & 15) - 8;
    d[i] = Math.min(255, Math.max(0, d[i] + n));
    d[i + 1] = Math.min(255, Math.max(0, d[i + 1] + n));
    d[i + 2] = Math.min(255, Math.max(0, d[i + 2] + n));
  }
  ctx.putImageData(imgData, 0, 0);

  const blob = await canvasToBlob(canvas, 'image/jpeg', 0.96);
  const raw = new Uint8Array(await blob.arrayBuffer());
  const withExif = injectSampleExifIntoJpeg(raw, true);
  const filename = variant === 'plate-b' ? 'specimen-plate-b.jpg' : 'specimen-plate-a.jpg';
  return new File([new Uint8Array(withExif)], filename, { type: 'image/jpeg' });
}
