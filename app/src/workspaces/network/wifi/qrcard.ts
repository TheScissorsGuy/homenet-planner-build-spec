/**
 * Guest Wi-Fi QR card (§7.4): a credit-card-sized SVG with the network name, an optional printed
 * passphrase and a QR code phones join from. Built and printed entirely in the browser: the
 * passphrase is typed at print time and never sent to the server or saved (§1).
 */
import QRCode from 'qrcode';
import { SSID_SECURITY_LABELS, wifiQrPayload, type SsidSecurity } from '@homenet/shared';

export const CARD_W = 90; // mm
export const CARD_H = 60;

const esc = (s: string) =>
  s.replace(/[<&>"]/g, (c) => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;', '"': '&quot;' })[c]!);

export interface CardInput {
  ssid: string;
  security: SsidSecurity;
  passphrase: string;
  hidden: boolean;
  showPassphrase: boolean;
  title: string;
}

/** The card as a standalone SVG (mm units), or null when the network can't be joined by QR. */
export async function guestCardSvg(c: CardInput): Promise<string | null> {
  const payload = wifiQrPayload(c);
  if (!payload) return null;
  // The qrcode library renders locally; its SVG is nested and positioned on the card.
  const qr = await QRCode.toString(payload, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
  const size = 44;
  const qrNested = qr.replace(
    '<svg ',
    `<svg x="4" y="${(CARD_H - size) / 2}" width="${size}" height="${size}" `,
  );
  const x = 4 + size + 4;
  const maxW = CARD_W - x - 3;
  /** A text line squeezed to the column when its estimated width (em ≈ 0.56 × size) would overflow. */
  const text = (y: number, fontSize: number, s: string, extra = '', em = 0.56) => {
    const fit =
      s.length * fontSize * em > maxW ? ` textLength="${maxW}" lengthAdjust="spacingAndGlyphs"` : '';
    return `<text x="${x}" y="${y}" font-size="${fontSize}"${extra}${fit}>${esc(s)}</text>`;
  };
  const lines: string[] = [
    text(13, 4.2, c.title, ' font-weight="700"', 0.6),
    text(22, 2.6, 'Network', ' fill="#57606a"'),
    text(27, 4, c.ssid),
  ];
  const open = c.security === 'open' || c.security === 'owe';
  if (!open && c.showPassphrase && c.passphrase) {
    lines.push(text(35, 2.6, 'Password', ' fill="#57606a"'));
    lines.push(text(40, 3.6, c.passphrase, ' font-family="monospace"', 0.62));
  }
  lines.push(
    text(CARD_H - 8, 2.3, 'Scan with your camera to join', ' fill="#57606a"'),
    text(CARD_H - 4.5, 2.3, SSID_SECURITY_LABELS[c.security], ' fill="#57606a"'),
  );
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}mm" height="${CARD_H}mm" viewBox="0 0 ${CARD_W} ${CARD_H}" ` +
    `font-family="Inter, system-ui, sans-serif" fill="#1f2328">` +
    `<rect x="0.25" y="0.25" width="${CARD_W - 0.5}" height="${CARD_H - 0.5}" rx="3" fill="#fff" stroke="#d0d7de" stroke-width="0.5"/>` +
    qrNested +
    lines.join('') +
    `</svg>`
  );
}

/** Print the card at its real size through a hidden iframe (nothing leaves the browser). */
export function printCard(svg: string): void {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(
    `<!doctype html><html><head><title>Guest Wi-Fi</title><style>@page{margin:15mm}` +
      `html,body{margin:0}svg{display:block}</style></head><body>${svg}</body></html>`,
  );
  doc.close();
  const win = frame.contentWindow!;
  const cleanup = () => setTimeout(() => frame.remove(), 500);
  win.addEventListener('afterprint', cleanup);
  setTimeout(() => {
    win.focus();
    win.print();
  }, 50);
  setTimeout(cleanup, 60_000);
}
