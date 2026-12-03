import { describe, it, expect } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  buildPdfFromPagePlan,
  compressPdfLossless,
  compressPdfToTargetSize,
  inspectPdfMetadata,
  splitPlanIntoSinglePagePdfs
} from '../pdfEngine.ts';
import { isAbortError } from '../format.ts';

async function createSyntheticPdf(pages: number, title: string, author: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setAuthor(author);
  doc.setCreator('Synthetic Test');
  for (let i = 0; i < pages; i += 1) {
    doc.addPage([300 + i * 20, 400]);
  }
  return doc.save();
}

describe('pdfEngine (pdf-lib synthetic operations)', () => {
  it('merges pages across multiple PDFs and applies 90-degree rotations', async () => {
    const pdfA = await createSyntheticPdf(2, 'Doc A', 'Alice');
    const pdfB = await createSyntheticPdf(3, 'Doc B', 'Bob');
    const sources = new Map<string, Uint8Array>([
      ['a', pdfA],
      ['b', pdfB]
    ]);

    const mergedBytes = await buildPdfFromPagePlan(sources, [
      { sourceId: 'b', pageIndex: 2, rotationDelta: 90 },
      { sourceId: 'a', pageIndex: 0, rotationDelta: 180 },
      { sourceId: 'b', pageIndex: 0, rotationDelta: 0 }
    ]);

    const loaded = await PDFDocument.load(mergedBytes);
    expect(loaded.getPageCount()).toBe(3);
    expect(loaded.getPage(0).getRotation().angle).toBe(90);
    expect(loaded.getPage(1).getRotation().angle).toBe(180);
    expect(loaded.getPage(2).getRotation().angle).toBe(0);
    expect(Math.round(loaded.getPage(0).getSize().width)).toBe(340);
    expect(Math.round(loaded.getPage(1).getSize().width)).toBe(300);
  });

  it('splits every page into individual 1-page PDFs with rotation preserved', async () => {
    const src = await createSyntheticPdf(3, 'Split Me', 'Carol');
    const sources = new Map<string, Uint8Array>([['s', src]]);

    const outputs = await splitPlanIntoSinglePagePdfs(
      sources,
      [
        { sourceId: 's', pageIndex: 0, rotationDelta: 0 },
        { sourceId: 's', pageIndex: 1, rotationDelta: 270 },
        { sourceId: 's', pageIndex: 2, rotationDelta: 90 }
      ],
      'report'
    );

    expect(outputs).toHaveLength(3);
    expect(outputs[1].name).toBe('report-page-002.pdf');

    const p2 = await PDFDocument.load(outputs[1].bytes);
    expect(p2.getPageCount()).toBe(1);
    expect(p2.getPage(0).getRotation().angle).toBe(270);
  });

  it('audits, repacks losslessly, and satisfies target-size lossless fast path', async () => {
    const src = await createSyntheticPdf(4, 'Secret Spec', 'Private Author');
    const audit = await inspectPdfMetadata(src, 'secret.pdf');
    expect(audit.hasAnyMetadata).toBe(true);
    expect(audit.fields.some((f) => f.key === 'Author' && f.value === 'Private Author')).toBe(true);

    const { bytes, pageCount } = await compressPdfLossless(src, 'secret.pdf');
    expect(pageCount).toBe(4);
    const repacked = await PDFDocument.load(bytes);
    expect(repacked.getPageCount()).toBe(4);
    expect(repacked.getTitle() || '').toBe('');
    expect(repacked.getAuthor() || '').toBe('');

    const targetRes = await compressPdfToTargetSize(src, {
      targetBytes: 1024 * 1024,
      grayscale: false
    });
    expect(targetRes.usedMode).toBe('lossless');
    expect(targetRes.metTarget).toBe(true);
  });

  it('respects AbortSignal cancellation cleanly', async () => {
    const src = await createSyntheticPdf(2, 'Cancel Test', 'Tester');
    const controller = new AbortController();
    controller.abort();

    try {
      await buildPdfFromPagePlan(
        new Map([['s', src]]),
        [{ sourceId: 's', pageIndex: 0, rotationDelta: 0 }],
        undefined,
        controller.signal
      );
      expect.unreachable('Expected aborted merge to throw');
    } catch (err) {
      expect(isAbortError(err)).toBe(true);
    }
  });
});
