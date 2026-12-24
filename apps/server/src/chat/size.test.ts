import { describe, expect, it } from 'vitest';
import {
  keepOf,
  multiplierOf,
  newestLines,
  outputShare,
  pagesOf,
  rawTokens,
  roomOf,
  startOf,
  taskFit,
  thresholdOf,
  UNCALIBRATED,
  windowFor,
} from './size';

describe('size', () => {
  it('counts bytes ÷ 4, so Arabic counts more than English for the same letters', () => {
    expect(rawTokens('abcd')).toBe(1);
    expect(rawTokens('مرحبا')).toBe(3);
  });

  it('calibrates by the chat’s own count, within limits, and is careful before it has one', () => {
    expect(multiplierOf(undefined)).toBe(UNCALIBRATED);
    expect(multiplierOf({ estimate: 1000, input: null })).toBe(UNCALIBRATED);
    expect(multiplierOf({ estimate: 1000, input: 1630 })).toBeCloseTo(1.63);
    expect(multiplierOf({ estimate: 1000, input: 680 })).toBeCloseTo(0.68);
    expect(multiplierOf({ estimate: 1000, input: 100 })).toBe(0.6);
    expect(multiplierOf({ estimate: 1000, input: 9000 })).toBe(3);
  });

  it('gives each window its own threshold and what stays word for word', () => {
    const at = (window: number) => {
      const threshold = thresholdOf(roomOf(window, null), 5000);
      return [threshold, keepOf(threshold)];
    };
    expect(at(1_000_000)).toEqual([100_000, 40_000]);
    expect(at(200_000)).toEqual([93_372, 37_348]);
    expect(at(128_000)).toEqual([57_372, 22_948]);
    expect(at(32_000)).toEqual([9_468, 3_787]);
    // The model's own output limit leaves more room for the input.
    expect(outputShare(200_000, 4096)).toBe(4096);
  });

  it('finds the window whose room is what a cut request needs', () => {
    for (const room of [1000, 9000, 30_000, 200_000]) {
      const window = windowFor(room, null);
      expect(roomOf(window, null)).toBeGreaterThanOrEqual(room);
      expect(roomOf(window - 100, null)).toBeLessThan(room);
    }
  });

  it('fits a task by the provider’s count once it is there, only when it is lower', () => {
    const task = { room: 23_000, tools: 't'.repeat(16_000), estimate: 8000, multiplier: UNCALIBRATED };
    let gained = 0;
    const fit = taskFit(task, (more) => {
      gained += more;
    });
    expect([fit.room, fit.size('a'.repeat(400))]).toEqual([15_000, 200]);
    const real = fit.counted(8000);
    expect([real?.room, real?.size('a'.repeat(400))]).toEqual([19_000, 100]);
    expect(gained).toBe(pagesOf(23_000, 8000, 1) - pagesOf(23_000, 8000, 2));
    expect(pagesOf(23_000, 8000, 1)).toBe(30_000);
    expect(fit.counted(17_000)).toBeNull();
    // Started by the hopeful count: a higher one is taken too.
    expect(startOf(23_000, 8000, UNCALIBRATED)).toBe(UNCALIBRATED);
    expect(startOf(15_000, 8000, UNCALIBRATED)).toBe(1);
    expect(startOf(15_000, 8000, 1.9)).toBe(1.9);
    expect(
      taskFit({ ...task, multiplier: 1 }, () => {})
        .counted(12_000)
        ?.size('a'.repeat(400)),
    ).toBe(150);
  });

  it('cuts a summary to its newest lines', () => {
    const log = '2026-01-01: one\n2026-02-01: two\n2026-03-01: three';
    expect(newestLines(log, 1000, (text) => text.length)).toBe(log);
    expect(newestLines(log, 34, (text) => text.length)).toBe('2026-02-01: two\n2026-03-01: three');
  });
});
