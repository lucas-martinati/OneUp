/**
 * Shared New Year rollover & season archive helpers.
 * Consumed by both the React frontend and Firebase Cloud Functions.
 * Keep this module pure (no React, no DOM, no Firebase SDK imports).
 */

/**
 * Extract the 4-digit integer year from a YYYY-MM-DD date string.
 * Returns null if the input is not a valid date string.
 */
export function getYearFromDateStr(dateStr) {
  if (typeof dateStr !== 'string' || dateStr.length < 4) return null;
  const year = parseInt(dateStr.slice(0, 4), 10);
  return Number.isFinite(year) && year >= 2000 && year <= 3000 ? year : null;
}

/**
 * Returns true if the given calendar year is a leap year (366 days).
 */
export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || (year % 400 === 0);
}

/**
 * Total calendar days in the given year (365 or 366).
 */
export function getDaysInYear(year) {
  return isLeapYear(year) ? 366 : 365;
}

/**
 * Calendar day-of-year (1..365/366) for any YYYY-MM-DD date string.
 * Jan 1 → 1, Dec 31 → 365 (or 366 in a leap year).
 */
export function getDayOfYear(dateStr) {
  if (typeof dateStr !== 'string') return 1;
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return 1;
  const [year, month, day] = parts;
  const utcJan1 = Date.UTC(year, 0, 1);
  const utcDate = Date.UTC(year, month - 1, day);
  return Math.max(1, Math.floor((utcDate - utcJan1) / 86400000) + 1);
}

/**
 * Canonical season date boundaries for a calendar year.
 */
export function getSeasonBounds(year) {
  return {
    start: `${year}-01-01`,
    end: `${year}-12-31`,
  };
}

/**
 * Check whether an account needs a New Year season rollover.
 * Returns `{ fromYear, toYear }` when `isSetup` is true and `startDate`
 * belongs to a strictly earlier calendar year than `todayStr`, else `null`.
 */
export function getPendingYearRollover(progress, todayStr) {
  if (!progress?.isSetup || !progress.startDate || !todayStr) return null;
  const startYear = getYearFromDateStr(progress.startDate);
  const currentYear = getYearFromDateStr(todayStr);
  if (!startYear || !currentYear || startYear >= currentYear) return null;
  return { fromYear: startYear, toYear: currentYear };
}

/**
 * Sum historical reps stored in sealed yearArchives, optionally excluding
 * a specific year (e.g. the currently active year to avoid double counting).
 */
export function getArchivedLifetimeReps(yearArchives, excludeYear = null) {
  if (!yearArchives || typeof yearArchives !== 'object') return 0;
  let total = 0;
  for (const [yearKey, archive] of Object.entries(yearArchives)) {
    if (!archive || typeof archive !== 'object') continue;
    const yr = parseInt(yearKey, 10);
    if (excludeYear !== null && yr === excludeYear) continue;
    const reps = archive.summary?.globalTotalReps ?? archive.totalRepsAll ?? 0;
    if (Number.isFinite(reps) && reps > 0) {
      total += reps;
    }
  }
  return total;
}

/**
 * True if the user has at least one sealed archived season with activity.
 */
export function hasArchivedSeason(yearArchives) {
  if (!yearArchives || typeof yearArchives !== 'object') return false;
  return Object.values(yearArchives).some(
    archive => archive && typeof archive === 'object' && (archive.summary?.totalDays > 0 || archive.summary?.globalTotalReps > 0)
  );
}

/**
 * Return the list of archived years sorted newest-first as numbers.
 */
export function getArchivedYears(yearArchives) {
  if (!yearArchives || typeof yearArchives !== 'object') return [];
  return Object.keys(yearArchives)
    .map(k => parseInt(k, 10))
    .filter(y => Number.isFinite(y) && yearArchives[String(y)])
    .sort((a, b) => b - a);
}
