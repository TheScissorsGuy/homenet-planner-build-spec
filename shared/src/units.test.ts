import { describe, expect, it } from 'vitest';
import {
  displayToGrams,
  displayToMm,
  formatLength,
  formatWeight,
  mmToDisplay,
  wattsToBtuHr,
} from './units.js';

describe('length conversion', () => {
  it('converts mm to metres/feet for long lengths', () => {
    expect(mmToDisplay(1000, 'metric')).toBe(1);
    expect(mmToDisplay(304.8, 'imperial')).toBeCloseTo(1);
  });
  it('converts mm to cm/inches for short lengths', () => {
    expect(mmToDisplay(600, 'metric', 'short')).toBe(60);
    expect(mmToDisplay(25.4, 'imperial', 'short')).toBeCloseTo(1);
  });
  it('round-trips through display units to whole mm', () => {
    expect(displayToMm(100, 'imperial')).toBe(30480);
    expect(displayToMm(mmToDisplay(12345, 'imperial'), 'imperial')).toBe(12345);
    expect(displayToMm(23.5, 'metric', 'short')).toBe(235);
  });
  it('formats with unit labels and handles null', () => {
    expect(formatLength(30480, 'imperial')).toBe('100 ft');
    expect(formatLength(1500, 'metric')).toBe('1.5 m');
    expect(formatLength(null, 'metric')).toBe('—');
  });
});

describe('weight and heat', () => {
  it('converts grams', () => {
    expect(formatWeight(2000, 'metric')).toBe('2 kg');
    expect(displayToGrams(1, 'imperial')).toBe(454);
  });
  it('converts watts to BTU/hr', () => {
    expect(wattsToBtuHr(100)).toBeCloseTo(341.2, 1);
  });
});
