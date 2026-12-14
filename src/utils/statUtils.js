import { getCardioReps } from '@shared/cardioLevels.js';
import { getRecordedReps, isFullCompletion, getSessionExerciseReps } from '@shared/exerciseLevels.js';
import { isBodyweightExercise, isWeightExercise } from '@config/exercises';

import { getCurrentWeekNumber } from '@shared/dateUtils';

/**
 * Calculates total reps for a day across given exercises.
 * @param {Object} dayCompletions - Completions for a specific day
 * @param {number} dayNumber - Day number since start
 * @param {Array} exercises - List of exercises to sum up
 * @param {Function} getConfig - (exId, dateStr) => config
 * @param {string} dateStr - The date string
 * @param {string} startDate - The start date string (optional, needed for cardio)
 * @returns {number} Total reps
 */
export function calculateRepsForDay(dayCompletions, dayNumber, exercises, getConfig, dateStr, startDate = null) {
    if (!dayCompletions || !exercises) return 0;
    return exercises.reduce((sum, ex) => {
        const exData = dayCompletions[ex.id];
        if (!exData) return sum;
        const exDiff = getConfig(ex.id, dateStr).difficulty;
        
        const isCardio = ex.id === 'running' || ex.id === 'cycling';
        const num = isCardio ? getCurrentWeekNumber(startDate || dateStr, new Date(dateStr)) : dayNumber;
        
        if (isCardio) return sum + getCardioReps(exData, ex.id, num);
        return sum + getRecordedReps(exData, ex, num, exDiff);
    }, 0);
}

/**
 * Checks if a set of exercises is "perfect" (all done).
 * @param {Object} dayCompletions - Completions for a specific day
 * @param {Array} exercises - List of exercises to check
 * @returns {boolean} True if all exercises are completed
 */
export function isPerfectDay(dayCompletions, exercises = []) {
    if (!dayCompletions || exercises.length === 0) return false;
    
    // Quick bailout: if they haven't completed enough exercises, it can't be perfect
    let completedCount = 0;
    for (const key in dayCompletions) {
        if (dayCompletions[key]?.isCompleted) completedCount++;
    }
    if (completedCount < exercises.length) return false;

    return exercises.every(ex => isFullCompletion(dayCompletions[ex.id]));
}

const CARDIO_EXERCISE_IDS = new Set(['running', 'cycling']);

function parsePrimitiveTimestampMs(ts) {
    if (!ts || typeof ts === 'object') return NaN;
    return typeof ts === 'number' ? ts : new Date(ts).getTime();
}

function isTimestampOutsideNormalWindow(tsMs, localDayStartUTC) {
    const diffHours = (tsMs - localDayStartUTC) / (1000 * 60 * 60);
    return diffHours < -15 || diffHours >= 37;
}

/**
 * Indique si un jour a été "rattrapé" : tous les exercices complétés et datés
 * l'ont été en dehors de la fenêtre normale (avant -15h ou au-delà de +37h par
 * rapport au début du jour local), signe d'une complétion tardive/anticipée.
 *
 * Exclusions anti-faux-positifs :
 * - Le cardio (running/cycling) provient de providers externes (Strava / Health
 *   Connect) agrégés à la semaine sur le premier jour d'activité et synchronisés
 *   rétroactivement jusqu'à 14 jours : une complétion cardio n'est jamais rattrapée.
 * - Les timestamps estimés (`timestampEstimated`) ne prouvent pas un rattrapage.
 * - Si `completedAt` (première validation) ou `timestamp` tombe dans la fenêtre
 *   normale, l'exercice a été validé à temps (même si un edit/sync ultérieur a
 *   avancé `timestamp`).
 *
 * @param {Object} dayCompletions - Completions for a specific day
 * @param {string} dateString - The date string (YYYY-MM-DD)
 * @returns {boolean}
 */
export function isCaughtUpDay(dayCompletions, dateString) {
    if (!dayCompletions || typeof dayCompletions !== 'object' || typeof dateString !== 'string') {
        return false;
    }
    const parts = dateString.split('-');
    if (parts.length !== 3) return false;
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    if (isNaN(year) || isNaN(month) || isNaN(day)) return false;
    const localDayStartUTC = Date.UTC(year, month, day);

    let hasCheckedEntry = false;

    for (const [exId, ex] of Object.entries(dayCompletions)) {
        if (!ex?.isCompleted) continue;
        if (CARDIO_EXERCISE_IDS.has(exId)) return false;
        if (ex.timestampEstimated) return false;

        const completedAtMs = parsePrimitiveTimestampMs(ex.completedAt);
        const timestampMs = parsePrimitiveTimestampMs(ex.timestamp);
        const hasCompletedAt = !isNaN(completedAtMs);
        const hasTimestamp = !isNaN(timestampMs);
        if (!hasCompletedAt && !hasTimestamp) continue;

        hasCheckedEntry = true;

        const completedAtOutside = !hasCompletedAt || isTimestampOutsideNormalWindow(completedAtMs, localDayStartUTC);
        const timestampOutside = !hasTimestamp || isTimestampOutsideNormalWindow(timestampMs, localDayStartUTC);
        if (!completedAtOutside || !timestampOutside) return false;
    }

    return hasCheckedEntry;
}

/**
 * Global perfect day check (Standard OR Weights categories fully completed).
 */
export function isGlobalPerfectDay(dayCompletions, allExercises = []) {
    if (!dayCompletions) return false;

    let completedIds = 0;
    for (const key in dayCompletions) {
        if (dayCompletions[key]?.isCompleted) completedIds++;
    }
    if (completedIds === 0) return false;
    
    let standardTotal = 0;
    let weightsTotal = 0;
    let standardCompleted = 0;
    let weightsCompleted = 0;

    for (let i = 0; i < allExercises.length; i++) {
        const exId = allExercises[i].id;
        if (isBodyweightExercise(exId)) {
            standardTotal++;
            if (isFullCompletion(dayCompletions[exId])) standardCompleted++;
        } else if (isWeightExercise(exId)) {
            weightsTotal++;
            if (isFullCompletion(dayCompletions[exId])) weightsCompleted++;
        }
    }
    
    const isStandardPerfect = standardTotal > 0 && standardCompleted === standardTotal;
    const isWeightsPerfect = weightsTotal > 0 && weightsCompleted === weightsTotal;
    
    return isStandardPerfect || isWeightsPerfect;
}

/**
 * Sum the reps across an array of exercise objects.
 * @param {Array<{reps?: number}>} exercises
 * @returns {number}
 */
export function sumExerciseReps(exercises) {
    if (!Array.isArray(exercises)) return 0;
    return exercises.reduce((sum, ex) => sum + getSessionExerciseReps(ex), 0);
}

