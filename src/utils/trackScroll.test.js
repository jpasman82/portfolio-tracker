import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trackScroll } from './trackScroll';

describe('list scroll restoration', () => {
  let limit;
  let resize;
  let positions;

  beforeEach(() => {
    limit = 0;
    positions = new Map([['/maximos', 400]]);
    vi.stubGlobal('document', { body: {} });
    vi.stubGlobal('window', Object.assign(new EventTarget(), {
      scrollY: 0,
      scrollTo(x, y) { this.scrollY = Math.min(y, limit); },
      ResizeObserver: class {
        constructor(callback) { resize = callback; }
        observe() {}
        disconnect() {}
      },
    }));
  });

  afterEach(() => vi.unstubAllGlobals());

  it('waits for list content and ignores delayed callbacks after leaving', () => {
    const leave = trackScroll(positions, '/maximos');
    window.dispatchEvent(new Event('scroll'));
    expect(positions.get('/maximos')).toBe(400);
    limit = 800;
    resize();
    expect(window.scrollY).toBe(400);
    window.scrollTo(0, 600);
    window.dispatchEvent(new Event('scroll'));
    leave();
    trackScroll(positions, '/yahoo/ABC');
    resize();
    window.dispatchEvent(new Event('scroll'));
    expect(window.scrollY).toBe(0);
    expect(positions.get('/maximos')).toBe(600);
  });

  it.each(['wheel', 'touchmove'])('respects manual scrolling via %s', (event) => {
    const leave = trackScroll(positions, '/maximos');
    window.dispatchEvent(new Event(event));
    limit = 800;
    window.scrollTo(0, 100);
    window.dispatchEvent(new Event('scroll'));
    resize();
    expect(window.scrollY).toBe(100);
    expect(positions.get('/maximos')).toBe(100);
    leave();
  });
});
