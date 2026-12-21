/**
 * PDF rendering (§10.6, §12) on pdfkit. One engine for everything printed: the Network Bible,
 * label sheets, and diagrams the browser draws (posted as SVG and placed in a print preset).
 *
 * Fonts are the bundled DejaVu TTFs (pdfkit's built-in fonts are WinAnsi only and can't draw
 * "→" or "✓"). Nothing is fetched at runtime.
 */
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import SVGtoPDF from 'svg-to-pdfkit';
import QRCode from 'qrcode';
import {
  PAPERS,
  fitInto,
  pageLayout,
  placeLabels,
  svgSize,
  type Bible,
  type LabelSheet,
  type LegendEntry,
  type PageLayout,
  type PaperKey,
  type PrintTableInput,
  type Rect,
} from '@homenet/shared';

const require = createRequire(import.meta.url);
const FONT = {
  sans: require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'),
  bold: require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf'),
  mono: require.resolve('dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf'),
};

type Doc = PDFKit.PDFDocument;

const INK = '#111111';
const MUTED = '#555555';
const RULE = '#999999';

export interface TitleBlockInfo {
  title: string;
  subtitle?: string;
  site: string;
  revision: string;
  date: string;
}

function newDoc(size: [number, number], title: string, opts: { bufferPages?: boolean } = {}): Doc {
  const doc = new PDFDocument({
    size,
    margin: 0,
    autoFirstPage: true,
    bufferPages: opts.bufferPages ?? false,
    info: { Title: title, Producer: 'HomeNet Planner', Creator: 'HomeNet Planner' },
  });
  doc.registerFont('sans', FONT.sans);
  doc.registerFont('bold', FONT.bold);
  doc.registerFont('mono', FONT.mono);
  doc.font('sans').fillColor(INK);
  return doc;
}

/** Finish a document and collect it into one buffer. */
function toBuffer(doc: Doc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

/** Draw a text into a box, shrinking it (down to `min`) until it fits on one line. */
function fitText(
  doc: Doc,
  text: string,
  box: Rect,
  o: { size: number; min?: number; font?: string; align?: 'left' | 'center' | 'right' },
) {
  doc.font(o.font ?? 'sans');
  let size = o.size;
  while (size > (o.min ?? 5) && doc.fontSize(size).widthOfString(text) > box.w) size -= 0.5;
  doc.fontSize(size).text(text, box.x, box.y, {
    width: box.w,
    height: box.h,
    align: o.align ?? 'left',
    lineBreak: false,
    ellipsis: true,
  });
}

/** Title block (title, subtitle, site, date, revision, page) plus an optional legend strip. */
function drawTitleBlock(doc: Doc, l: PageLayout, tb: TitleBlockInfo, legend: LegendEntry[], page?: string) {
  const b = l.titleBlock;
  doc.save().lineWidth(0.75).strokeColor(INK).rect(b.x, b.y, b.w, b.h).stroke();
  const metaW = Math.min(170, b.w * 0.4);
  const titleW = b.w - metaW;
  doc
    .moveTo(b.x + titleW, b.y)
    .lineTo(b.x + titleW, b.y + b.h)
    .stroke();
  const big = b.h > 50 ? 15 : 11;
  fitText(doc, tb.title, { x: b.x + 8, y: b.y + 7, w: titleW - 16, h: big + 4 }, { size: big, font: 'bold' });
  doc.fillColor(MUTED);
  fitText(
    doc,
    tb.subtitle ?? tb.site,
    { x: b.x + 8, y: b.y + 10 + big, w: titleW - 16, h: 12 },
    { size: 8.5 },
  );
  if (tb.subtitle)
    fitText(doc, tb.site, { x: b.x + 8, y: b.y + 22 + big, w: titleW - 16, h: 12 }, { size: 8 });
  const rows: Array<[string, string]> = [
    ['Date', tb.date],
    ['Revision', tb.revision],
    ...(page ? ([['Page', page]] as Array<[string, string]>) : []),
  ];
  const rowH = (b.h - 8) / rows.length;
  rows.forEach(([k, v], i) => {
    const y = b.y + 4 + i * rowH;
    doc
      .fillColor(MUTED)
      .font('sans')
      .fontSize(7)
      .text(k.toUpperCase(), b.x + titleW + 6, y + 2, { lineBreak: false });
    doc.fillColor(INK);
    fitText(doc, v, { x: b.x + titleW + 56, y: y + 1, w: metaW - 62, h: rowH }, { size: 8.5, font: 'mono' });
  });
  doc.restore();
  if (l.legend.h > 0 && legend.length) drawLegend(doc, l.legend, legend);
}

function drawLegend(doc: Doc, box: Rect, legend: LegendEntry[]) {
  doc.save().lineWidth(0.75).strokeColor(INK).rect(box.x, box.y, box.w, box.h).stroke();
  const cols = Math.ceil(legend.length / 4);
  const colW = box.w / cols;
  const rowH = (box.h - 6) / 4;
  legend.forEach((e, i) => {
    const x = box.x + Math.floor(i / 4) * colW + 6;
    const y = box.y + 3 + (i % 4) * rowH;
    doc
      .rect(x, y + rowH / 2 - 3.5, 7, 7)
      .fillColor(e.color)
      .fill();
    doc.fillColor(INK);
    fitText(doc, e.label, { x: x + 11, y: y + rowH / 2 - 4.5, w: colW - 20, h: rowH }, { size: 7.5, min: 5 });
  });
  doc.restore();
}

const pageSize = (l: PageLayout): [number, number] => [l.pageW, l.pageH];

// ---------------------------------------------------------------- diagrams

export interface SvgPrint {
  svg: string;
  paper: PaperKey;
  orientation: 'portrait' | 'landscape' | 'auto';
  legend: LegendEntry[] | null;
  titleBlock: TitleBlockInfo;
}

/** Put a browser-drawn SVG on one page of the chosen preset, scaled to fit, with a title block. */
export async function renderSvgPdf(p: SvgPrint): Promise<Buffer> {
  const size = svgSize(p.svg) ?? { w: 800, h: 600 };
  const legend = p.legend ?? [];
  const l = pageLayout(p.paper, p.orientation, { contentAspect: size.w / size.h, legendRows: legend.length });
  const doc = newDoc(pageSize(l), p.titleBlock.title);
  const fit = fitInto(l.content, size.w, size.h);
  let warnings = 0;
  SVGtoPDF(doc, p.svg, fit.x, fit.y, {
    width: fit.w,
    height: fit.h,
    preserveAspectRatio: 'xMidYMid meet',
    fontCallback: (_family, bold) => (bold ? 'bold' : 'sans'),
    warningCallback: () => void warnings++,
  });
  doc.fillColor(INK).font('sans');
  drawTitleBlock(doc, l, p.titleBlock, legend);
  return toBuffer(doc);
}

// ---------------------------------------------------------------- tables (reports)

/** A paginated table in a print preset, with the title block on every page. */
export async function renderTablePdf(
  p: PrintTableInput,
  tb: TitleBlockInfo,
  legend: LegendEntry[] | null,
): Promise<Buffer> {
  const leg = legend ?? [];
  const l = pageLayout(
    p.paper,
    p.orientation === 'auto' ? (p.columns.length > 6 ? 'landscape' : 'portrait') : p.orientation,
    {
      legendRows: leg.length,
    },
  );
  const doc = newDoc(pageSize(l), tb.title, { bufferPages: true });
  const total = p.columns.reduce((a, c) => a + c.width, 0);
  const widths = p.columns.map((c) => (c.width / total) * l.content.w);
  const pad = 4;
  const size = p.paper === 'tape' ? 7.5 : 9;

  let y = l.content.y;
  const rowHeight = (cells: string[], font: string) =>
    Math.max(
      ...cells.map((c, i) =>
        doc
          .font(font)
          .fontSize(size)
          .heightOfString(c || ' ', { width: widths[i]! - 2 * pad }),
      ),
    ) +
    2 * pad;
  const drawRow = (cells: string[], font: string, fill?: string) => {
    const h = rowHeight(cells, font);
    if (y + h > l.content.y + l.content.h) {
      doc.addPage({ size: pageSize(l), margin: 0 });
      y = l.content.y;
      drawHead();
    }
    if (fill) doc.save().rect(l.content.x, y, l.content.w, h).fillColor(fill).fill().restore();
    let x = l.content.x;
    cells.forEach((c, i) => {
      doc
        .font(font)
        .fontSize(size)
        .fillColor(INK)
        .text(c, x + pad, y + pad, {
          width: widths[i]! - 2 * pad,
          align: p.columns[i]?.align ?? 'left',
        });
      x += widths[i]!;
    });
    doc
      .save()
      .lineWidth(0.4)
      .strokeColor(RULE)
      .moveTo(l.content.x, y + h)
      .lineTo(l.content.x + l.content.w, y + h)
      .stroke()
      .restore();
    y += h;
  };
  const drawHead = () =>
    drawRow(
      p.columns.map((c) => c.label),
      'bold',
      '#e8e8e8',
    );

  drawHead();
  for (const r of p.rows) drawRow(r, 'sans');
  for (const r of p.footer) drawRow(r, 'bold', '#f4f4f4');
  if (p.notes.length) {
    y += 8;
    for (const n of p.notes) {
      const h = doc
        .font('sans')
        .fontSize(size - 0.5)
        .heightOfString(n, { width: l.content.w });
      if (y + h > l.content.y + l.content.h) {
        doc.addPage({ size: pageSize(l), margin: 0 });
        y = l.content.y;
      }
      doc.fillColor(MUTED).text(n, l.content.x, y, { width: l.content.w });
      y += h + 3;
    }
  }
  stampPages(doc, (i, n) => drawTitleBlock(doc, l, tb, leg, `${i + 1} of ${n}`));
  return toBuffer(doc);
}

/** Run `fn` on every buffered page (for "page x of n"). */
function stampPages(doc: Doc, fn: (i: number, n: number) => void) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    fn(i - range.start, range.count);
  }
}

// ---------------------------------------------------------------- Network Bible

/** The emergency guide: big type, short sentences, generous spacing, page numbers. */
export async function renderBiblePdf(
  b: Bible,
  paper: 'letter' | 'a4',
  site: string,
  docName = 'network guide',
): Promise<Buffer> {
  const P = PAPERS[paper];
  const doc = newDoc([P.w, P.h], b.title, { bufferPages: true });
  const m = P.margin + 6;
  const W = P.w - 2 * m;
  const bottom = P.h - m - 24;
  let y = m;

  const ensure = (h: number) => {
    if (y + h > bottom) {
      doc.addPage({ size: [P.w, P.h], margin: 0 });
      y = m;
    }
  };
  const para = (
    text: string,
    o: { size?: number; font?: string; color?: string; indent?: number; gap?: number } = {},
  ) => {
    const size = o.size ?? 11.5;
    const w = W - (o.indent ?? 0);
    const h = doc
      .font(o.font ?? 'sans')
      .fontSize(size)
      .heightOfString(text, { width: w, lineGap: 2 });
    ensure(h);
    doc.fillColor(o.color ?? INK).text(text, m + (o.indent ?? 0), y, { width: w, lineGap: 2 });
    y += h + (o.gap ?? 6);
  };

  // Cover band
  doc.rect(0, 0, P.w, 120).fillColor('#1f2937').fill();
  doc.fillColor('#ffffff').font('bold').fontSize(26).text(b.title, m, 36, { width: W });
  doc.font('sans').fontSize(12).fillColor('#d1d5db').text(b.subtitle, m, 74, { width: W });
  doc.fontSize(9).text(`Revision ${b.revision} · printed ${b.generatedOn}`, m, 94, { width: W });
  y = 140;

  b.sections.forEach((sec, si) => {
    if (si > 0 && (sec.title === 'Restart order' || sec.title === 'Who to call')) {
      // Keep the two most-used sections at the top of a page.
      if (y > m + 40) {
        doc.addPage({ size: [P.w, P.h], margin: 0 });
        y = m;
      }
    }
    ensure(60);
    doc.font('bold').fontSize(17).fillColor(INK).text(sec.title, m, y, { width: W });
    y += 24;
    doc
      .save()
      .lineWidth(1.5)
      .strokeColor('#1f2937')
      .moveTo(m, y - 3)
      .lineTo(m + 60, y - 3)
      .stroke()
      .restore();
    y += 6;
    for (const blk of sec.blocks) {
      switch (blk.kind) {
        case 'para':
          para(blk.text);
          break;
        case 'note': {
          const h =
            doc
              .font('sans')
              .fontSize(10.5)
              .heightOfString(blk.text, { width: W - 24, lineGap: 2 }) + 14;
          ensure(h);
          doc
            .save()
            .rect(m, y, W, h)
            .fillColor('#fff7e6')
            .fill()
            .rect(m, y, 3, h)
            .fillColor('#d97706')
            .fill()
            .restore();
          doc
            .fillColor(INK)
            .font('sans')
            .fontSize(10.5)
            .text(blk.text, m + 14, y + 7, { width: W - 24, lineGap: 2 });
          y += h + 8;
          break;
        }
        case 'steps':
          blk.items.forEach((it, i) => {
            const h = doc
              .font('sans')
              .fontSize(11.5)
              .heightOfString(it, { width: W - 28, lineGap: 2 });
            ensure(h);
            doc
              .font('bold')
              .fontSize(11.5)
              .fillColor(INK)
              .text(`${i + 1}.`, m, y, { width: 22, align: 'right' });
            doc.font('sans').text(it, m + 28, y, { width: W - 28, lineGap: 2 });
            y += h + 6;
          });
          y += 4;
          break;
        case 'fill':
          ensure(30);
          doc
            .font('sans')
            .fontSize(10.5)
            .fillColor(MUTED)
            .text(blk.label, m, y + 10, { width: 170, lineBreak: false });
          doc
            .save()
            .lineWidth(0.6)
            .strokeColor(RULE)
            .moveTo(m + 175, y + 22)
            .lineTo(m + W, y + 22)
            .stroke()
            .restore();
          y += 30;
          break;
        case 'figure': {
          // Up to half a page tall, scaled to the text width; caption underneath.
          const scale = Math.min(W / blk.w, (P.h - 2 * m) / 2 / blk.h);
          const fw = blk.w * scale;
          const fh = blk.h * scale;
          ensure(fh + 22);
          SVGtoPDF(doc, blk.svg, m + (W - fw) / 2, y, {
            width: fw,
            height: fh,
            preserveAspectRatio: 'xMidYMid meet',
            fontCallback: (_family, bold) => (bold ? 'bold' : 'sans'),
          });
          y += fh + 4;
          if (blk.caption) {
            doc
              .font('sans')
              .fontSize(9.5)
              .fillColor(MUTED)
              .text(blk.caption, m, y, { width: W, align: 'center' });
            y += 14;
          }
          y += 8;
          break;
        }
        case 'table': {
          const widths = (blk.widths ?? blk.head.map(() => 1 / blk.head.length)).map((f) => f * W);
          const row = (cells: string[], font: string, fill?: string) => {
            const h =
              Math.max(
                ...cells.map((c, i) =>
                  doc
                    .font(font)
                    .fontSize(10)
                    .heightOfString(c || ' ', { width: widths[i]! - 10 }),
                ),
              ) + 10;
            ensure(h);
            if (fill) doc.save().rect(m, y, W, h).fillColor(fill).fill().restore();
            let x = m;
            cells.forEach((c, i) => {
              doc
                .font(font)
                .fontSize(10)
                .fillColor(INK)
                .text(c, x + 5, y + 5, { width: widths[i]! - 10 });
              x += widths[i]!;
            });
            doc
              .save()
              .lineWidth(0.4)
              .strokeColor(RULE)
              .moveTo(m, y + h)
              .lineTo(m + W, y + h)
              .stroke()
              .restore();
            y += h;
          };
          row(blk.head, 'bold', '#e5e7eb');
          for (const r of blk.rows) row(r, 'sans');
          y += 12;
          break;
        }
      }
    }
    y += 10;
  });

  stampPages(doc, (i, n) => {
    doc
      .font('sans')
      .fontSize(8)
      .fillColor(MUTED)
      .text(
        `${site} · ${docName} rev ${b.revision} · ${b.generatedOn} · page ${i + 1} of ${n}`,
        m,
        P.h - m - 10,
        {
          width: W,
          align: 'center',
          lineBreak: false,
        },
      );
  });
  return toBuffer(doc);
}

// ---------------------------------------------------------------- labels

export interface LabelContent {
  /** QR payload, drawn on the left of the label. */
  qr?: string;
  /** First line is the heading (bold); the rest are smaller. */
  lines: string[];
  /** Mono font for the heading (cable ids, port numbers). */
  mono?: boolean;
  /** Small caption under the QR code (e.g. "Scan to join"). */
  qrCaption?: string;
}

function drawQr(doc: Doc, payload: string, x: number, y: number, size: number) {
  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const cell = size / (n + 2); // one module of quiet zone each side
  doc.save().fillColor('#000000');
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++)
      if (qr.modules.get(r, c)) doc.rect(x + (c + 1) * cell, y + (r + 1) * cell, cell + 0.05, cell + 0.05);
  doc.fill().restore();
}

/** Lay out labels on a sheet. `outline` draws faint borders (for plain paper or checking alignment). */
export async function renderLabelsPdf(
  sheet: LabelSheet,
  labels: LabelContent[],
  o: { skip: number; outline: boolean; title: string },
): Promise<Buffer> {
  const P = PAPERS[sheet.paper];
  const doc = newDoc([P.w, P.h], o.title);
  const placed = placeLabels(sheet, labels.length, o.skip);
  let page = 0;
  for (const pl of placed) {
    while (pl.page > page) {
      doc.addPage({ size: [P.w, P.h], margin: 0 });
      page++;
    }
    const lab = labels[pl.item]!;
    if (o.outline)
      doc
        .save()
        .lineWidth(0.3)
        .strokeColor('#cccccc')
        .roundedRect(pl.x, pl.y, pl.w, pl.h, 4)
        .stroke()
        .restore();
    const pad = Math.min(6, pl.h * 0.08);
    let x = pl.x + pad;
    let w = pl.w - 2 * pad;
    if (lab.qr) {
      const caption = lab.qrCaption && pl.h > 90 ? 10 : 0;
      const q = Math.min(pl.h - 2 * pad - caption, pl.w * 0.45);
      drawQr(doc, lab.qr, x, pl.y + (pl.h - q - caption) / 2, q);
      if (caption)
        doc
          .font('sans')
          .fontSize(6.5)
          .fillColor(MUTED)
          .text(lab.qrCaption!, x, pl.y + (pl.h + q - caption) / 2 + 1, {
            width: q,
            align: 'center',
            lineBreak: false,
          });
      x += q + pad;
      w -= q + pad;
    }
    const [head = '', ...rest] = lab.lines;
    const headSize = Math.min(pl.h * (rest.length ? 0.3 : 0.5), 16);
    const restSize = Math.max(5, Math.min(headSize * 0.62, 9));
    const blockH = headSize * 1.2 + rest.length * restSize * 1.25;
    let ty = pl.y + Math.max(pad, (pl.h - blockH) / 2);
    doc.fillColor(INK);
    fitText(
      doc,
      head,
      { x, y: ty, w, h: headSize * 1.3 },
      { size: headSize, font: lab.mono ? 'mono' : 'bold', min: 5 },
    );
    ty += headSize * 1.2;
    for (const line of rest) {
      if (ty + restSize > pl.y + pl.h - pad / 2) break;
      doc.fillColor(MUTED);
      fitText(doc, line, { x, y: ty, w, h: restSize * 1.3 }, { size: restSize, min: 4.5 });
      ty += restSize * 1.25;
    }
  }
  return toBuffer(doc);
}
