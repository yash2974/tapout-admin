import { describe, expect, it } from 'vitest';
import { lastNDaysIn, todayIn } from '../src/lib/api';

describe('daily stats dates', () => {
  // 2026-12-10 20:00 UTC = 2026-12-11 01:30 IST
  const late = new Date('2026-12-10T20:00:00Z');

  it('today depends on the zone', () => {
    expect(todayIn('UTC', late)).toBe('2026-12-10');
    expect(todayIn('Asia/Kolkata', late)).toBe('2026-12-11');
  });

  it('last N days ends today in that zone', () => {
    expect(lastNDaysIn(7, 'UTC', late)).toEqual({ from: '2026-12-04', to: '2026-12-10' });
    expect(lastNDaysIn(7, 'Asia/Kolkata', late)).toEqual({ from: '2026-12-05', to: '2026-12-11' });
    expect(lastNDaysIn(1, 'Asia/Kolkata', late)).toEqual({ from: '2026-12-11', to: '2026-12-11' });
  });
});
