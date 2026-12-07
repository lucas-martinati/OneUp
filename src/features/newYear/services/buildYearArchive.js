import { computeAllStats } from '@hooks/useComputedStats';
import { EXERCISES, CARDIO_EXERCISES } from '@config/exercises';
import { WEIGHT_EXERCISES } from '@config/weights';
import { CATEGORIES } from '@config/categories';
import { getEntryLevel, LEVEL_COUNT } from '@shared/exerciseLevels.js';
import { getDayOfYear, getDaysInYear, getYearFromDateStr } from '@shared/yearArchive.js';
import { parseLocalDate } from '@shared/dateUtils';
import { ALL_STANDARD_IDS, ALL_WEIGHT_IDS } from '@shared/exerciseRules.js';

const CARDIO_IDS = new Set(['running', 'cycling']);

/**
 * Determine a personalized athlete archetype from a user's annual summary & habits.
 * Evaluated in priority order so distinctive behaviors stand out.
 */
export function computeAthleteArchetype({
  totalDays,
  perfectDays,
  maxStreak,
  successRate,
  globalTotalReps,
  cardioReps,
  cardioKm,
  distinctStandardCount,
  morningWorkouts,
  eveningWorkouts,
  trackedCount,
  ghostWorkout,
  weekdayWorkouts,
  weekendWorkouts,
}) {
  if (perfectDays >= 25 || (totalDays >= 15 && perfectDays / totalDays >= 0.45)) {
    return 'perfectionist';
  }
  if (maxStreak >= 60 || successRate >= 65) {
    return 'metronome';
  }
  if (globalTotalReps >= 25000) {
    return 'volume_titan';
  }
  if (cardioKm >= 100 || (globalTotalReps > 0 && cardioReps / globalTotalReps >= 0.35)) {
    return 'horizon_runner';
  }
  if (ghostWorkout || (trackedCount >= 8 && eveningWorkouts / trackedCount >= 0.5)) {
    return 'night_owl';
  }
  if (trackedCount >= 8 && morningWorkouts / trackedCount >= 0.45) {
    return 'dawn_blade';
  }
  if (distinctStandardCount >= 8) {
    return 'polyvalent';
  }
  const totalDated = weekdayWorkouts + weekendWorkouts;
  if (totalDated >= 10 && weekendWorkouts / totalDated >= 0.42) {
    return 'weekend_warrior';
  }
  return 'rising_spark';
}

/**
 * Build an immutable, compact YearArchive snapshot for a given calendar year.
 * Used both on real New Year rollover and for non-destructive Wrapped previews.
 */
export function buildYearArchive({
  year,
  completions = {},
  cardioSessions = [],
  customExercises = [],
  settings = {},
  frozenDays = {},
  achievements = {},
  hasShared = false,
  getConfig = null,
  startDate = null,
  userStartDate = null,
  yearArchives = {},
}) {
  const yearPrefix = `${year}-`;
  const allExercises = [
    ...EXERCISES.map(ex => ({ ...ex, categoryId: CATEGORIES.BODYWEIGHT })),
    ...WEIGHT_EXERCISES.map(ex => ({ ...ex, categoryId: CATEGORIES.WEIGHTS })),
    ...CARDIO_EXERCISES.map(ex => ({ ...ex, categoryId: CATEGORIES.CARDIO })),
    ...(customExercises || []).map(ex => ({ ...ex, categoryId: ex.categoryId || CATEGORIES.CUSTOM })),
  ];

  // Always use the calendar day-of-year for the target archive year
  const getArchiveDayNumber = (dateStr) => getDayOfYear(dateStr);

  const stats = computeAllStats(
    completions,
    settings,
    getArchiveDayNumber,
    allExercises,
    hasShared,
    achievements,
    getConfig,
    userStartDate || `${year}-01-01`,
    frozenDays,
    null,
    { seasonYear: year, isArchiveView: true, yearArchives }
  );

  // Category reps breakdown + level mastery metrics + favorite weekday
  let classicReps = 0;
  let weightsReps = 0;
  let cardioReps = 0;
  let customReps = 0;

  for (const [exId, reps] of Object.entries(stats.exerciseReps || {})) {
    if (ALL_STANDARD_IDS.has(exId)) classicReps += reps;
    else if (ALL_WEIGHT_IDS.has(exId)) weightsReps += reps;
    else if (CARDIO_IDS.has(exId)) cardioReps += reps;
    else customReps += reps;
  }

  let totalLevels = 0;
  let perfectLevelEntries = 0;
  let lastActiveDate = null;
  const weekdayCounts = Array(7).fill(0);
  const maxWeightsByEx = {};
  const distinctStandard = new Set();

  for (const dateStr of stats.sortedDates) {
    const day = completions[dateStr];
    if (!day || typeof day !== 'object') continue;
    let dayActive = false;

    for (const [exId, entry] of Object.entries(day)) {
      if (!entry || typeof entry !== 'object') continue;
      const lvl = getEntryLevel(entry);
      if (lvl > 0) {
        dayActive = true;
        totalLevels += lvl;
        if (lvl >= LEVEL_COUNT) perfectLevelEntries++;
        if (ALL_STANDARD_IDS.has(exId)) distinctStandard.add(exId);
      }
      if (Number.isFinite(entry.weight) && entry.weight > 0) {
        maxWeightsByEx[exId] = Math.max(maxWeightsByEx[exId] || 0, entry.weight);
      }
    }

    if (dayActive) {
      lastActiveDate = dateStr;
      const dow = parseLocalDate(dateStr).getDay();
      if (dow >= 0 && dow <= 6) weekdayCounts[dow]++;
    }
  }

  // Favorite weekday (0 = Sunday .. 6 = Saturday)
  let favoriteWeekday = null;
  let favoriteWeekdayCount = 0;
  weekdayCounts.forEach((count, dow) => {
    if (count > favoriteWeekdayCount) {
      favoriteWeekdayCount = count;
      favoriteWeekday = dow;
    }
  });

  // Best month (0..11):
  // Daily goals increase every day of the year, so later months are strictly harder.
  // 1) If any month was completed 100% (every calendar day done), the LATEST full month wins.
  // 2) Otherwise, the month with the most active days wins, with the LATEST month winning ties.
  const daysPerMonth = Array.from({ length: 12 }, (_, mIdx) => new Date(year, mIdx + 1, 0).getDate());
  let bestMonthIdx = null;
  let bestMonthDays = 0;
  let hasFullMonth = false;

  (stats.monthlyActivityTotal || []).forEach((count, idx) => {
    if (count <= 0) return;
    const isFull = count >= daysPerMonth[idx];
    if (isFull) {
      hasFullMonth = true;
      bestMonthIdx = idx;
      bestMonthDays = count;
    } else if (!hasFullMonth && count >= bestMonthDays) {
      bestMonthIdx = idx;
      bestMonthDays = count;
    }
  });

  // Cardio distance summary scoped to `year`
  const sessionList = Array.isArray(cardioSessions)
    ? cardioSessions
    : Object.values(cardioSessions || {});
  let runningMeters = 0;
  let cyclingMeters = 0;
  let cardioSessionsCount = 0;

  for (const session of sessionList) {
    if (!session) continue;
    const sessionDate = session.date
      || (session.startTime ? new Date(session.startTime).toISOString().slice(0, 10) : null);
    if (!sessionDate || !sessionDate.startsWith(yearPrefix)) continue;
    cardioSessionsCount++;
    const dist = Number.isFinite(session.distance) ? session.distance : 0;
    if (session.type === 'cycling') cyclingMeters += dist;
    else runningMeters += dist;
  }

  const runningKm = Math.round((runningMeters / 1000) * 10) / 10;
  const cyclingKm = Math.round((cyclingMeters / 1000) * 10) / 10;
  const cardioKm = Math.round(((runningMeters + cyclingMeters) / 1000) * 10) / 10;

  // Compact per-exercise stats (only exercises with activity)
  const exerciseStats = (stats.exerciseStats || [])
    .filter(ex => ex.totalReps > 0 || ex.daysCompleted > 0)
    .map(ex => ({
      id: ex.id,
      label: ex.label || null,
      categoryId: ex.categoryId || CATEGORIES.BODYWEIGHT,
      icon: ex.icon || null,
      color: ex.color || null,
      totalReps: ex.totalReps || 0,
      daysCompleted: ex.daysCompleted || 0,
      maxStreak: ex.maxStreak || 0,
      completionRate: ex.completionRate || 0,
      ...(maxWeightsByEx[ex.id] ? { maxWeight: maxWeightsByEx[ex.id] } : {}),
    }))
    .sort((a, b) => b.totalReps - a.totalReps);

  const topExercises = exerciseStats.slice(0, 3);

  const monthlyActivityByExercise = {};
  allExercises.forEach((ex, idx) => {
    const arr = stats.monthlyActivityByExercise?.[idx];
    if (arr && arr.some(v => v > 0)) {
      monthlyActivityByExercise[ex.id] = arr;
    }
  });

  const archetypeId = computeAthleteArchetype({
    totalDays: stats.totalDays,
    perfectDays: stats.perfectDays,
    maxStreak: stats.maxStreak,
    successRate: stats.successRate,
    globalTotalReps: stats.globalTotalReps,
    cardioReps,
    cardioKm,
    distinctStandardCount: distinctStandard.size,
    morningWorkouts: stats.morningWorkouts,
    eveningWorkouts: stats.eveningWorkouts,
    trackedCount: stats.trackedCount,
    ghostWorkout: stats.ghostWorkout,
    weekdayWorkouts: stats.weekdayWorkouts,
    weekendWorkouts: stats.weekendWorkouts,
  });

  const daysInYear = getDaysInYear(year);
  const avgRepsPerActiveDay = stats.totalDays > 0
    ? Math.round(stats.globalTotalReps / stats.totalDays)
    : 0;

  // Max weight lifted across any weight exercise
  let heaviestLift = null;
  for (const [exId, weight] of Object.entries(maxWeightsByEx)) {
    if (!heaviestLift || weight > heaviestLift.weight) {
      heaviestLift = { exId, weight };
    }
  }

  return {
    version: 1,
    year,
    daysInYear,
    archivedAt: new Date().toISOString(),
    startDate: startDate || `${year}-01-01`,
    userStartDate: userStartDate || `${year}-01-01`,
    firstActiveDate: stats.firstActiveDate || null,
    lastActiveDate,
    summary: {
      globalTotalReps: stats.globalTotalReps,
      classicReps,
      weightsReps,
      cardioReps,
      customReps,
      totalDays: stats.totalDays,
      perfectDays: stats.perfectDays,
      totalExerciseCompletions: stats.totalExerciseCompletions,
      maxStreak: stats.maxStreak,
      maxPerfectStreak: stats.perfectStreak,
      successRate: stats.successRate,
      badgeCount: stats.badgeCount,
      totalLevels,
      perfectLevelEntries,
      avgRepsPerActiveDay,
      cardioKm,
      runningKm,
      cyclingKm,
      cardioSessionsCount,
    },
    exerciseStats,
    topExercises,
    monthlyActivityTotal: stats.monthlyActivityTotal || Array(12).fill(0),
    monthlyActivityByExercise,
    dailyRepsData: stats.dailyRepsData || [],
    bestDay: stats.bestDayDate ? {
      date: stats.bestDayDate,
      reps: stats.bestDayReps,
      exerciseCount: stats.bestDayExCount,
      exerciseReps: stats.bestDayExReps || {},
    } : null,
    timeOfDay: {
      morning: stats.morningWorkouts,
      afternoon: stats.afternoonWorkouts,
      evening: stats.eveningWorkouts,
      trackedCount: stats.trackedCount,
      ghostWorkout: stats.ghostWorkout,
      weekdayWorkouts: stats.weekdayWorkouts,
      weekendWorkouts: stats.weekendWorkouts,
      favoriteWeekday,
    },
    wrapped: {
      archetypeId,
      bestMonthIdx,
      bestMonthDays,
      hasFullMonth,
      heaviestLift,
      distinctExerciseCount: exerciseStats.length,
    },
  };
}

/**
 * Determine whether raw completions still contain data for a given year.
 * If not (e.g. a very old archive), callers can fall back to `hydrateStatsFromArchive`.
 */
export function hasRawCompletionsForYear(completions, year) {
  if (!completions || typeof completions !== 'object') return false;
  const prefix = `${year}-`;
  return Object.keys(completions).some(d => d.startsWith(prefix));
}

/**
 * Convert a sealed YearArchive into a Stats-compatible object when raw
 * completions for that year are no longer in local state.
 */
export function hydrateStatsFromArchive(archive, exercises = []) {
  if (!archive) return null;
  const exerciseMap = Object.fromEntries((archive.exerciseStats || []).map(e => [e.id, e]));
  const exerciseStats = exercises.map(ex => {
    const saved = exerciseMap[ex.id];
    return {
      ...ex,
      totalReps: saved?.totalReps || 0,
      daysCompleted: saved?.daysCompleted || 0,
      streak: 0,
      streakActive: false,
      streakLevel: 0,
      levelStreaks: [],
      maxStreak: saved?.maxStreak || 0,
      completionRate: saved?.completionRate || 0,
    };
  });

  const globalTotalReps = exerciseStats.reduce((sum, e) => sum + e.totalReps, 0);
  const maxExReps = Math.max(...exerciseStats.map(e => e.totalReps), 100);
  const radarData = exerciseStats.map(ex => ({
    subject: ex.label,
    exId: ex.id,
    reps: ex.totalReps,
    fullMark: maxExReps,
  }));
  const champion = exerciseStats.length > 0
    ? exerciseStats.reduce((best, ex) => (ex.totalReps > (best?.totalReps || 0) ? ex : best), exerciseStats[0])
    : null;

  const monthlyActivityByExercise = exercises.map(ex =>
    archive.monthlyActivityByExercise?.[ex.id] || Array(12).fill(0)
  );

  const pieData = [
    { name: 'Matin', id: 'morning', value: archive.timeOfDay?.morning || 0, color: '#f59e0b' },
    { name: 'Après-midi', id: 'afternoon', value: archive.timeOfDay?.afternoon || 0, color: '#0ea5e9' },
    { name: 'Soir', id: 'evening', value: archive.timeOfDay?.evening || 0, color: '#8b5cf6' },
  ];

  return {
    totalDays: archive.summary?.totalDays || 0,
    maxStreak: archive.summary?.maxStreak || 0,
    currentStreak: 0,
    yesterdayStreak: 0,
    displayStreak: archive.summary?.maxStreak || 0,
    streakLevel: 0,
    levelStreaks: [],
    streakActive: false,
    streakFrozen: false,
    todayDone: false,
    globalTotalReps,
    perfectDays: archive.summary?.perfectDays || 0,
    totalExerciseCompletions: archive.summary?.totalExerciseCompletions || 0,
    successRate: archive.summary?.successRate || 0,
    firstActiveDate: archive.firstActiveDate || null,
    exerciseStats,
    radarData,
    champion: champion && champion.totalReps > 0 ? champion : null,
    monthlyActivityByExercise,
    monthlyActivityTotal: archive.monthlyActivityTotal || Array(12).fill(0),
    pieData,
    trackedCount: archive.timeOfDay?.trackedCount || 0,
    bestDayDate: archive.bestDay?.date || null,
    bestDayReps: archive.bestDay?.reps || 0,
    bestDayExCount: archive.bestDay?.exerciseCount || 0,
    bestDayExReps: archive.bestDay?.exerciseReps || {},
    dailyRepsData: archive.dailyRepsData || [],
    badgeCount: archive.summary?.badgeCount || 0,
    totalRepsAll: globalTotalReps,
  };
}

/**
 * Helper to resolve the active year for previewing Wrapped on live data.
 */
export function getActiveSeasonYear(startDate, fallbackDate = new Date()) {
  return getYearFromDateStr(startDate) || fallbackDate.getFullYear();
}
