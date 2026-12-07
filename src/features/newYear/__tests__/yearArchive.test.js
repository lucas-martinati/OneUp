import { describe, it, expect, vi } from 'vitest';
import {
  getYearFromDateStr,
  isLeapYear,
  getDaysInYear,
  getDayOfYear,
  getSeasonBounds,
  getPendingYearRollover,
  getArchivedLifetimeReps,
  hasArchivedSeason,
  getArchivedYears,
} from '@shared/yearArchive.js';
import { mergeData, sanitizeForCloud } from '@utils/syncUtils';
import { computeAllStats } from '@hooks/useComputedStats';
import { EXERCISES } from '@config/exercises';

describe('yearArchive shared helpers', () => {
  it('extracts valid years from date strings', () => {
    expect(getYearFromDateStr('2026-12-31')).toBe(2026);
    expect(getYearFromDateStr('2027-01-01')).toBe(2027);
    expect(getYearFromDateStr('')).toBeNull();
    expect(getYearFromDateStr(null)).toBeNull();
  });

  it('handles leap years and days in year accurately', () => {
    expect(isLeapYear(2026)).toBe(false);
    expect(isLeapYear(2027)).toBe(false);
    expect(isLeapYear(2028)).toBe(true);
    expect(getDaysInYear(2026)).toBe(365);
    expect(getDaysInYear(2028)).toBe(366);
  });

  it('computes calendar day-of-year across normal and leap years', () => {
    expect(getDayOfYear('2026-01-01')).toBe(1);
    expect(getDayOfYear('2026-12-31')).toBe(365);
    expect(getDayOfYear('2028-12-31')).toBe(366);
    expect(getDayOfYear('2027-01-01')).toBe(1);
  });

  it('returns canonical season bounds', () => {
    expect(getSeasonBounds(2026)).toEqual({ start: '2026-01-01', end: '2026-12-31' });
  });

  it('detects pending year rollover only for setup accounts from an earlier year', () => {
    expect(getPendingYearRollover({ isSetup: false, startDate: '2026-01-01' }, '2027-01-01')).toBeNull();
    expect(getPendingYearRollover({ isSetup: true, startDate: '2027-01-01' }, '2027-01-01')).toBeNull();
    expect(getPendingYearRollover({ isSetup: true, startDate: '2026-01-01' }, '2026-12-31')).toBeNull();
    expect(getPendingYearRollover({ isSetup: true, startDate: '2026-01-01' }, '2027-01-01')).toEqual({
      fromYear: 2026,
      toYear: 2027,
    });
  });

  it('sums archived lifetime reps while optionally excluding active season', () => {
    const archives = {
      '2025': { summary: { globalTotalReps: 12000, totalDays: 100 } },
      '2026': { summary: { globalTotalReps: 45000, totalDays: 320 } },
    };
    expect(getArchivedLifetimeReps(archives)).toBe(57000);
    expect(getArchivedLifetimeReps(archives, 2026)).toBe(12000);
    expect(hasArchivedSeason(archives)).toBe(true);
    expect(hasArchivedSeason({})).toBe(false);
    expect(getArchivedYears(archives)).toEqual([2026, 2025]);
  });
});

describe('New Year sync & rollover invariants', () => {
  it('mergeData keeps the latest season startDate and unions yearArchives', () => {
    const local = {
      startDate: '2027-01-01',
      originalStartDate: '2026-02-01',
      completions: { '2027-01-01': { pushups: { isCompleted: true, count: 1, timestamp: 5000 } } },
      lastCompletionChange: 5000,
      yearArchives: { '2026': { year: 2026, summary: { globalTotalReps: 30000 } } },
    };
    const oldDeviceCloud = {
      startDate: '2026-01-01',
      completions: { '2026-12-31': { pushups: { isCompleted: true, count: 365, timestamp: 4000 } } },
      lastCompletionChange: 4000,
    };

    const merged = mergeData(local, oldDeviceCloud);
    expect(merged.startDate).toBe('2027-01-01');
    expect(merged.originalStartDate).toBe('2026-02-01');
    expect(merged.yearArchives['2026'].summary.globalTotalReps).toBe(30000);
    expect(merged.completions['2026-12-31']).toBeDefined();
    expect(merged.completions['2027-01-01']).toBeDefined();
  });

  it('sanitizeForCloud strips yearArchives from progress payload (stored in dedicated node)', () => {
    const sanitized = sanitizeForCloud({
      startDate: '2027-01-01',
      completions: { '2027-01-01': { pushups: { isCompleted: true, count: 1 } } },
      yearArchives: { '2026': { year: 2026 } },
    });
    expect(sanitized.yearArchives).toBeUndefined();
    expect(sanitized.startDate).toBe('2027-01-01');
  });

  it('preserves active streak across Dec 31 -> Jan 1 while resetting seasonal reps to 2027', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    try {
      const completions = {
        '2026-12-30': { pushups: { isCompleted: true, count: 364, goal: 364, level: 10 } },
        '2026-12-31': { pushups: { isCompleted: true, count: 365, goal: 365, level: 10 } },
        '2027-01-01': { pushups: { isCompleted: true, count: 1, goal: 1, level: 10 } },
      };
      const yearArchives = {
        '2026': { year: 2026, summary: { globalTotalReps: 60000, totalDays: 300 } },
      };

      const stats2027 = computeAllStats(
        completions,
        { weekStartDay: 'monday' },
        (d) => getDayOfYear(d),
        EXERCISES,
        false,
        {},
        null,
        '2026-01-01',
        {},
        null,
        { seasonYear: 2027, yearArchives }
      );

      // Seasonal reps only include 2027 (Day 1 = 1 rep)
      expect(stats2027.globalTotalReps).toBe(1);
      expect(stats2027.totalDays).toBe(1);
      // Streak continues unbroken across Dec 30, Dec 31, Jan 1 = 3 days!
      expect(stats2027.displayStreak).toBe(3);
      // Lifetime volume for badges includes 2026 archive (60,000 + 1)
      expect(stats2027.badgeStats.totalRepsAll).toBe(60001);
      expect(stats2027.badgeStats.hasArchivedSeason).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
