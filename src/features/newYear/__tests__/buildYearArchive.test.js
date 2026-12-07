import { describe, it, expect } from 'vitest';
import {
  buildYearArchive,
  computeAthleteArchetype,
  hasRawCompletionsForYear,
  hydrateStatsFromArchive,
} from '../services/buildYearArchive';
import { EXERCISES } from '@config/exercises';

describe('computeAthleteArchetype', () => {
  const base = {
    totalDays: 30,
    perfectDays: 2,
    maxStreak: 10,
    successRate: 10,
    globalTotalReps: 3000,
    cardioReps: 0,
    cardioKm: 0,
    distinctStandardCount: 3,
    morningWorkouts: 5,
    eveningWorkouts: 5,
    trackedCount: 15,
    ghostWorkout: false,
    weekdayWorkouts: 20,
    weekendWorkouts: 10,
  };

  it('detects perfectionist, metronome, volume_titan, horizon_runner', () => {
    expect(computeAthleteArchetype({ ...base, perfectDays: 30 })).toBe('perfectionist');
    expect(computeAthleteArchetype({ ...base, maxStreak: 75 })).toBe('metronome');
    expect(computeAthleteArchetype({ ...base, globalTotalReps: 32000 })).toBe('volume_titan');
    expect(computeAthleteArchetype({ ...base, cardioKm: 150 })).toBe('horizon_runner');
  });

  it('detects night_owl, dawn_blade, polyvalent, weekend_warrior and fallback rising_spark', () => {
    expect(computeAthleteArchetype({ ...base, ghostWorkout: true })).toBe('night_owl');
    expect(computeAthleteArchetype({ ...base, morningWorkouts: 10, trackedCount: 15 })).toBe('dawn_blade');
    expect(computeAthleteArchetype({ ...base, distinctStandardCount: 9 })).toBe('polyvalent');
    expect(computeAthleteArchetype({ ...base, weekdayWorkouts: 10, weekendWorkouts: 12 })).toBe('weekend_warrior');
    expect(computeAthleteArchetype(base)).toBe('rising_spark');
  });
});

describe('buildYearArchive & hydrateStatsFromArchive', () => {
  it('builds a complete archive snapshot scoped strictly to the requested year', () => {
    const completions = {
      '2025-12-31': { pushups: { isCompleted: true, count: 365, goal: 365, level: 10 } },
      '2026-01-10': {
        pushups: { isCompleted: true, count: 10, goal: 10, level: 10, timestamp: new Date('2026-01-10T08:00:00').getTime() },
        squats: { isCompleted: true, count: 10, goal: 10, level: 10, timestamp: new Date('2026-01-10T08:05:00').getTime() },
      },
      '2026-06-15': {
        pushups: { isCompleted: true, count: 166, goal: 166, level: 10, timestamp: new Date('2026-06-15T09:00:00').getTime() },
        bench_press: { isCompleted: true, count: 83, goal: 83, level: 10, weight: 80 },
      },
      '2027-01-01': { pushups: { isCompleted: true, count: 1, goal: 1, level: 10 } },
    };

    const cardioSessions = [
      { id: 'c1', date: '2026-05-01', type: 'running', distance: 5500 },
      { id: 'c2', date: '2026-05-05', type: 'cycling', distance: 12000 },
      { id: 'c3', date: '2027-01-01', type: 'running', distance: 2000 },
    ];

    const archive = buildYearArchive({
      year: 2026,
      completions,
      cardioSessions,
      settings: { weekStartDay: 'monday' },
    });

    expect(archive.year).toBe(2026);
    expect(archive.daysInYear).toBe(365);
    expect(archive.summary.totalDays).toBe(2);
    // 2026 reps: 10 + 10 + 166 + 83 = 269 (2025 and 2027 excluded!)
    expect(archive.summary.globalTotalReps).toBe(269);
    expect(archive.summary.classicReps).toBe(186);
    expect(archive.summary.weightsReps).toBe(83);
    expect(archive.summary.cardioKm).toBe(17.5);
    expect(archive.summary.cardioSessionsCount).toBe(2);
    expect(archive.topExercises[0].id).toBe('pushups');
    expect(archive.bestDay.date).toBe('2026-06-15');
    expect(archive.bestDay.reps).toBe(249);
    expect(archive.wrapped.heaviestLift).toEqual({ exId: 'bench_press', weight: 80 });
    expect(archive.wrapped.archetypeId).toBeTruthy();

    expect(hasRawCompletionsForYear(completions, 2026)).toBe(true);
    expect(hasRawCompletionsForYear(completions, 2024)).toBe(false);

    const hydrated = hydrateStatsFromArchive(archive, EXERCISES);
    expect(hydrated.totalDays).toBe(2);
    expect(hydrated.globalTotalReps).toBe(186);
    expect(hydrated.champion.id).toBe('pushups');
  });

  it('picks the latest month on active-day ties and the latest 100%-completed month', () => {
    // Tie between January (2 days) and October (2 days) -> October wins (harder!)
    const tiedCompletions = {
      '2026-01-01': { pushups: { isCompleted: true, count: 1, goal: 1, level: 10 } },
      '2026-01-02': { pushups: { isCompleted: true, count: 2, goal: 2, level: 10 } },
      '2026-10-01': { pushups: { isCompleted: true, count: 274, goal: 274, level: 10 } },
      '2026-10-02': { pushups: { isCompleted: true, count: 275, goal: 275, level: 10 } },
    };
    const tiedArchive = buildYearArchive({ year: 2026, completions: tiedCompletions });
    expect(tiedArchive.wrapped.bestMonthIdx).toBe(9); // October (0-indexed)
    expect(tiedArchive.wrapped.bestMonthDays).toBe(2);
    expect(tiedArchive.wrapped.hasFullMonth).toBe(false);

    // Full January (31/31) + Full November (30/30) -> November wins (latest 100% month!)
    const fullMonths = {};
    for (let d = 1; d <= 31; d++) {
      fullMonths[`2026-01-${String(d).padStart(2, '0')}`] = {
        pushups: { isCompleted: true, count: d, goal: d, level: 10 },
      };
    }
    for (let d = 1; d <= 30; d++) {
      fullMonths[`2026-11-${String(d).padStart(2, '0')}`] = {
        pushups: { isCompleted: true, count: 304 + d, goal: 304 + d, level: 10 },
      };
    }
    const fullArchive = buildYearArchive({ year: 2026, completions: fullMonths });
    expect(fullArchive.wrapped.bestMonthIdx).toBe(10); // November (0-indexed)
    expect(fullArchive.wrapped.bestMonthDays).toBe(30);
    expect(fullArchive.wrapped.hasFullMonth).toBe(true);
  });
});
