import { describe, expect, it } from 'vitest';
import { allowRequest, classifyNavigation, restoreBounds, windowUrl } from '../src/urls.js';

const origin = 'http://127.0.0.1:8080';

describe('navigation', () => {
  it('keeps HomeNet pages in the window', () => {
    expect(classifyNavigation('http://127.0.0.1:8080/inventory/devices', origin)).toEqual({ kind: 'app' });
  });

  it('sends other sites to the default browser', () => {
    expect(classifyNavigation('https://example.com/manual.pdf', origin)).toEqual({
      kind: 'external',
      url: 'https://example.com/manual.pdf',
    });
    // Another port on the same PC is another site.
    expect(classifyNavigation('http://127.0.0.1:9090/', origin).kind).toBe('external');
    expect(classifyNavigation('mailto:isp@example.com', origin).kind).toBe('external');
  });

  it('runs commands from the desktop pages', () => {
    expect(classifyNavigation('homenet-desktop://restart', undefined)).toEqual({
      kind: 'command',
      command: 'restart',
    });
  });

  it('refuses anything else', () => {
    expect(classifyNavigation('file:///C:/Windows/win.ini', origin).kind).toBe('block');
    expect(classifyNavigation('javascript:alert(1)', origin).kind).toBe('block');
    expect(classifyNavigation('not a url', origin).kind).toBe('block');
  });
});

describe('requests', () => {
  it('allows only the HomeNet server, over HTTP and its websocket', () => {
    expect(allowRequest('http://127.0.0.1:8080/api/v1/health', origin)).toBe(true);
    expect(allowRequest('ws://127.0.0.1:8080/ws', origin)).toBe(true);
    expect(allowRequest('https://cdn.example.com/x.js', origin)).toBe(false);
    expect(allowRequest('http://127.0.0.1:8081/', origin)).toBe(false);
    expect(allowRequest('http://127.0.0.1:8080/', undefined)).toBe(false);
  });

  it('uses 127.0.0.1 for localhost', () => {
    expect(windowUrl('http://localhost:8081/')).toBe('http://127.0.0.1:8081/');
    expect(windowUrl('http://192.168.1.5:8080/')).toBe('http://192.168.1.5:8080/');
  });
});

describe('window position', () => {
  const screens = [{ x: 0, y: 0, width: 1920, height: 1080 }];
  const fallback = { width: 1280, height: 800 };

  it('restores a position that is on a screen', () => {
    expect(restoreBounds({ x: 100, y: 80, width: 1400, height: 900 }, screens, fallback)).toEqual({
      x: 100,
      y: 80,
      width: 1400,
      height: 900,
    });
  });

  it('drops a position on a monitor that is gone, keeping the size', () => {
    expect(restoreBounds({ x: 2500, y: 100, width: 1400, height: 900 }, screens, fallback)).toEqual({
      width: 1400,
      height: 900,
    });
  });

  it('keeps a usable size and falls back when nothing was saved', () => {
    expect(restoreBounds({ x: 10, y: 10, width: 200, height: 100 }, screens, fallback)).toMatchObject({
      width: 900,
      height: 600,
    });
    expect(restoreBounds(undefined, screens, fallback)).toBe(fallback);
  });
});
