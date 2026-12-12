import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOUPE, loupeAt, loupeLater, loupeOff, loupePlace, loupeZoom, peekLoupe } from '../../src/ui/loupe';

const touch = (x: number, y: number) => ({ clientX: x, clientY: y, pointerType: 'touch' });

describe('the magnifier under a finger', () => {
  afterEach(() => {
    loupeOff();
    vi.useRealTimers();
  });

  it('held still: it comes after a moment, where the finger is', () => {
    vi.useFakeTimers();
    loupeLater(touch(95, 300), 150);
    expect(peekLoupe()).toBeNull();
    vi.advanceTimersByTime(150);
    expect(peekLoupe()).toEqual({ x: 95, y: 300 });
  });

  it('moved before the moment: it follows the finger and never jumps back to where it started', () => {
    vi.useFakeTimers();
    loupeLater(touch(95, 300), 150);
    loupeAt(touch(183, 300));
    vi.advanceTimersByTime(300);
    expect(peekLoupe()).toEqual({ x: 183, y: 300 });
  });

  it('called off (a second finger, the browser took the touch): it never comes', () => {
    vi.useFakeTimers();
    loupeLater(touch(95, 300), 150);
    loupeOff();
    vi.advanceTimersByTime(300);
    expect(peekLoupe()).toBeNull();
  });

  it('a mouse brings no magnifier', () => {
    vi.useFakeTimers();
    loupeLater({ clientX: 10, clientY: 10, pointerType: 'mouse' }, 150);
    vi.advanceTimersByTime(300);
    expect(peekLoupe()).toBeNull();
  });
});

describe('loupeZoom: less extra magnifying the more the page is zoomed', () => {
  it('2.2× at 100%, down to 1.2× from 400%', () => {
    expect(loupeZoom(1)).toBeCloseTo(2.2);
    expect(loupeZoom(1.5)).toBeCloseTo(1.9);
    expect(loupeZoom(2)).toBeCloseTo(1.6);
    expect(loupeZoom(3)).toBeCloseTo(1.4);
    expect(loupeZoom(4)).toBeCloseTo(1.2);
    expect(loupeZoom(6)).toBeCloseTo(1.2);
    expect(loupeZoom(2.5)).toBeGreaterThan(1.4);
    expect(loupeZoom(2.5)).toBeLessThan(1.6);
  });
});

describe('loupePlace: where the magnifier goes', () => {
  const area = { w: 400, h: 700 };
  const s = LOUPE.size;
  it('above the finger when there is room', () => {
    const p = loupePlace(200, 400, area, null);
    expect(p.side).toBe('above');
    expect(p.top + s).toBeLessThanOrEqual(400);
  });

  it('near the top: under the finger', () => {
    expect(loupePlace(200, 100, area, null).side).toBe('below');
  });

  it('once under, it stays under until there is clearly room above again (no flicker)', () => {
    const edge = LOUPE.lift + s + 4; // just enough room above
    expect(loupePlace(200, edge + 2, area, 'below').side).toBe('below');
    expect(loupePlace(200, edge + 40, area, 'below').side).toBe('above');
  });

  it('never under the tool panel: no room above or below, it goes beside the finger', () => {
    const short = { w: 400, h: 300 };
    const p = loupePlace(100, 150, short, null);
    expect(p.side).toBe('beside');
    expect(p.top).toBeGreaterThanOrEqual(4);
    expect(p.top + s).toBeLessThanOrEqual(short.h - 4);
    expect(p.left).toBeGreaterThan(100); // on the side with more room
  });

  it('always on the screen, left and right', () => {
    expect(loupePlace(2, 400, area, null).left).toBeGreaterThanOrEqual(4);
    expect(loupePlace(398, 400, area, null).left + s).toBeLessThanOrEqual(area.w - 4);
  });
});
