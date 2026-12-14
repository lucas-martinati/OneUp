import { reduceWearOperation } from '@features/wear/wearProtocol';
import { getLevelForCount, migrateLevelProgress, getRecordedReps, mergeLevelMetadata, PROGRESS_VERSION } from '@shared/exerciseLevels.js';
import { create } from 'zustand';
import { Preferences } from '@capacitor/preferences';
import { serverTimestamp } from '@utils/firebaseTimestamp';
import { EXERCISES } from '@config/exercises';
import { createLogger } from '@utils/logger';
import { getLocalDateStr, parseLocalDate, isDayDoneFromCompletions } from '@shared/dateUtils';
import { getDayOfYear, getYearFromDateStr } from '@shared/yearArchive.js';
import { STORAGE_KEY_BASE, getDefaultState, parseProgressData, validateProgressData } from '@hooks/useProgressStorage';
import { cloudSync } from '@services/cloudSync';
import { reconcileStreakFreezeState } from '@shared/streakFreeze';
import { mergeData, areCompletionsEqual } from '@utils/syncUtils';

const logger = createLogger('ProgressStore');

// ── Preferences helpers ──────────────────────────────────────────────

function getStorageKey(userId) {
  return userId ? `${STORAGE_KEY_BASE}_${userId}` : STORAGE_KEY_BASE;
}

function isServerTimestampPlaceholder(t) {
  return !!t && typeof t === 'object' && !!t['.sv'];
}

function getTsMs(t) {
  if (!t || isServerTimestampPlaceholder(t)) return 0;
  return typeof t === 'number' ? t : new Date(t).getTime();
}

function resolveGuestPlaceholder(ex, dateStr, todayStr) {
  if (!ex || typeof ex !== 'object') return ex;
  const tsIsPlaceholder = isServerTimestampPlaceholder(ex.timestamp);
  const completedAtIsPlaceholder = isServerTimestampPlaceholder(ex.completedAt);
  if (!tsIsPlaceholder && !completedAtIsPlaceholder) return ex;
  if (dateStr >= todayStr) return ex;

  const fallbackMs = Number.isFinite(ex._clientTimestamp)
    ? ex._clientTimestamp
    : Date.parse(`${dateStr}T12:00:00.000Z`);
  const estimated = !Number.isFinite(ex._clientTimestamp) && Number.isFinite(fallbackMs);
  const resolved = Number.isFinite(fallbackMs) ? fallbackMs : null;

  return {
    ...ex,
    ...(tsIsPlaceholder ? { timestamp: resolved } : {}),
    ...(completedAtIsPlaceholder ? { completedAt: resolved } : {}),
    ...(estimated ? { timestampEstimated: true } : {}),
  };
}

async function loadFromStorage(userId) {
  try {
    const key = getStorageKey(userId);
    const { value: saved } = await Preferences.get({ key });
    const localSaved = localStorage.getItem(key);
    
    let prefParsed = null;
    let localParsed = null;

    if (saved) {
      try { prefParsed = JSON.parse(saved); } catch { /* ignore */ }
    }
    if (localSaved) {
      try { localParsed = JSON.parse(localSaved); } catch { /* ignore */ }
    }
    
    let bestParsed = null;

    if (prefParsed && localParsed) {
      const prefTs = prefParsed._localUpdatedTs || 0;
      const localTs = localParsed._localUpdatedTs || 0;
      
      bestParsed = localTs > prefTs ? localParsed : prefParsed;
      
      // If local is fresher, sync it back to Preferences
      if (localTs > prefTs) {
         Preferences.set({ key, value: localSaved }).catch(() => {});
      }
    } else {
      bestParsed = prefParsed || localParsed;
      if (localParsed && !prefParsed) {
        logger.info(`Migrating/recovering storage to Preferences for ${key}`);
        Preferences.set({ key, value: localSaved }).catch(() => {});
      }
    }

    if (!bestParsed) {
      return getDefaultState();
    }

    const validated = parseProgressData(bestParsed);
    return validated ?? getDefaultState();
  } catch (err) {
    logger.error('Failed to load progress from Preferences:', err);
    return getDefaultState();
  }
}

let preferenceWriteChain = Promise.resolve();
let lastStorageTimestamp = 0;

async function saveToStorage(userId, state) {
  try {
    const key = getStorageKey(userId);
    // Add a local timestamp to determine which storage is fresher on reload
    // This is crucial for surviving sudden app kills where async Preferences.set might not finish
    lastStorageTimestamp = Math.max(Date.now(), lastStorageTimestamp + 1);
    const stateToSave = { ...state, _localUpdatedTs: lastStorageTimestamp };
    const serialized = JSON.stringify(stateToSave);
    
    // High-speed synchronous fallback buffer
    try {
      localStorage.setItem(key, serialized);
    } catch { /* ignore */ }

    const write = preferenceWriteChain.catch(() => {}).then(() => Preferences.set({ key, value: serialized }));
    preferenceWriteChain = write;
    await write;
  } catch (e) {
    logger.error('Failed to persist progress:', e);
    throw e;
  }
}

/** Build a "day done" object for all exercises (used in backfill) */
function makeAllDone(selectedExercises = null, difficulties = {}, includeTimestamp = true, isGuest = false) {
  const entry = {};
  const exercisesToComplete = selectedExercises
    ? EXERCISES.filter(ex => selectedExercises.includes(ex.id))
    : EXERCISES;

  const rawTs = includeTimestamp ? serverTimestamp() : null;
  let resolvedTs = null;
  if (includeTimestamp) {
    resolvedTs = isGuest && isServerTimestampPlaceholder(rawTs) ? Date.now() : rawTs;
  }
  const clientTs = includeTimestamp && isServerTimestampPlaceholder(resolvedTs) ? Date.now() : undefined;

  for (const ex of exercisesToComplete) {
    const diff = difficulties[ex.id];
    entry[ex.id] = {
      isCompleted: true,
      // Capture the device's local hour at completion time. Time-of-day badges
      // (morning/afternoon/evening + the 3-4am "ghost") need the real wall-clock
      // hour, which can't be recovered from the stored UTC timestamp server-side.
      // Both the client and the Cloud Function read this field — see
      // @shared/achievementStats.js — falling back to a UTC approximation only for
      // legacy entries that predate it.
      ...(includeTimestamp ? {
        timestamp: resolvedTs,
        completedAt: resolvedTs,
        ...(Number.isFinite(clientTs) ? { _clientTimestamp: clientTs } : {}),
        localHour: new Date().getHours(),
      } : {}),
      // Lock a non-default completion difficulty onto the day so a later global
      // change can't retroactively alter it. 1.0 is the max (full reps) and needs
      // no lock — lowering the goal later still leaves the day done — so it is
      // left unsaved to keep the cloud payload clean.
      ...((diff !== undefined && diff !== null && diff !== 1.0) ? { difficulty: diff } : {}),
    };
  }
  return entry;
}

/**
 * Zustand store for user progress data.
 *
 * Replaces the old useProgress hook + the progress slice of ProgressContext.
 * Handles completions, achievements, day numbers, and exercise counts.
 */
export const useProgressStore = create((set, get) => ({
  // ── State ────────────────────────────────────────────────────────────
  startDate: getDefaultState().startDate,
  userStartDate: getDefaultState().userStartDate,
  originalStartDate: null,
  completions: {},
  wearReceipts: {},
  progressVersion: PROGRESS_VERSION,
  isSetup: false,
  achievements: {},
  cardio: {},
  frozenDays: {},
  streakFreezes: { count: 0, lastRefill: null },
  notes: getDefaultState().notes,
  yearArchives: {},
  hasShared: false,
  lastCompletionChange: null,
  isStoreInitialized: false,
  _userId: null,
  _achievementsLoaded: false,
  _yearArchivesLoaded: false,
  _isSaving: false,
  _saveChain: Promise.resolve(),
  _initRequestId: null,

  // ── Initialisation ───────────────────────────────────────────────────

  /**
   * Initialise the store for a given user.
   * Loads progress from localStorage and achievements from cloud.
   */
  initForUser: async (userId) => {
    const requestId = Symbol('init');
    const defaults = getDefaultState();
    set({
      ...defaults,
      hasShared: false,
      lastCompletionChange: null,
      _userId: userId,
      _achievementsLoaded: false,
      _yearArchivesLoaded: false,
      isStoreInitialized: false,
      _initRequestId: requestId,
    });

    const loaded = await loadFromStorage(userId);
    if (get()._initRequestId !== requestId) return;

    const finalAch = { ...(loaded.achievements || {}) };
    if (!userId) {
      finalAch.first_share = false;
      finalAch.white_hat = false;
    }
    set({
      startDate: loaded.startDate,
      userStartDate: loaded.userStartDate || loaded.startDate,
      originalStartDate: loaded.originalStartDate || null,
      completions: loaded.completions || {},
      wearReceipts: loaded.wearReceipts || {},
      progressVersion: loaded.progressVersion,
      isSetup: loaded.isSetup || false,
      achievements: finalAch,
      cardio: loaded.cardio || {},
      frozenDays: loaded.frozenDays || {},
      streakFreezes: loaded.streakFreezes || { count: 0, lastRefill: null },
      notes: loaded.notes || {},
      yearArchives: loaded.yearArchives || {},
      hasShared: !!finalAch.first_share,
      lastCompletionChange: loaded.lastCompletionChange || null,
      isStoreInitialized: true,
    });

    get()._persist();

    // Load achievements and year archives from cloud (async, non-blocking)
    if (userId) {
      cloudSync.loadAchievementsFromCloud(userId).then(cloudAch => {
        if (get()._initRequestId !== requestId) return;

        // Union merge: local keys win over the cloud snapshot so offline
        // unlocks are never wiped by a stale cloud read.
        const finalAch = { ...(cloudAch || {}), ...(get().achievements || {}) };
        let changed = false;

        if (finalAch.first_share === undefined) { finalAch.first_share = false; changed = true; }
        if (finalAch.white_hat === undefined) { finalAch.white_hat = false; changed = true; }

        if (changed) {
          cloudSync.saveAchievementsToCloud(finalAch, userId).catch(() => {});
        }

        set({
          achievements: finalAch,
          hasShared: !!finalAch.first_share,
          _achievementsLoaded: true,
        });
      }).catch(err => {
        logger.error('Failed to load achievements:', err);
        if (get()._initRequestId === requestId) {
          set({ _achievementsLoaded: true });
        }
      });

      if (typeof cloudSync.loadYearArchivesFromCloud === 'function') {
        cloudSync.loadYearArchivesFromCloud(userId).then(cloudArchives => {
          if (get()._initRequestId !== requestId) return;
          const localArchives = get().yearArchives || {};
          const mergedArchives = { ...(cloudArchives || {}), ...localArchives };

          // Push any local-only sealed archives up to the cloud
          if (typeof cloudSync.saveYearArchiveToCloud === 'function') {
            for (const [yr, archive] of Object.entries(localArchives)) {
              if (!cloudArchives?.[yr] && archive) {
                cloudSync.saveYearArchiveToCloud(yr, archive, userId).catch(() => {});
              }
            }
          }

          set({
            yearArchives: mergedArchives,
            _yearArchivesLoaded: true,
          });
          get()._persist();
        }).catch(err => {
          logger.error('Failed to load year archives:', err);
          if (get()._initRequestId === requestId) {
            set({ _yearArchivesLoaded: true });
          }
        });
      } else {
        set({ _yearArchivesLoaded: true });
      }
    }
  },

  /**
   * Reset to defaults (e.g. on sign-out).
   */
  reset: () => {
    const defaults = getDefaultState();
    set({
      ...defaults,
      hasShared: false,
      lastCompletionChange: null,
      _userId: null,
      _achievementsLoaded: false,
      _yearArchivesLoaded: false,
      isStoreInitialized: false,
      _initRequestId: null,
    });
  },

  // ── Persistence helper ──────────────────────────────────────────────

  /** Persist the current state to Preferences. Called after every mutation. */
  _persist: () => {
    const s = get();
    saveToStorage(s._userId, {
      startDate: s.startDate,
      userStartDate: s.userStartDate,
      originalStartDate: s.originalStartDate,
      completions: s.completions,
      wearReceipts: s.wearReceipts,
      progressVersion: s.progressVersion,
      isSetup: s.isSetup,
      achievements: s.achievements,
      cardio: s.cardio,
      frozenDays: s.frozenDays,
      streakFreezes: s.streakFreezes,
      notes: s.notes,
      yearArchives: s.yearArchives,
      lastCompletionChange: s.lastCompletionChange,
    }).catch(err => logger.error('Async background persist failed:', err));
  },

  /** Commit progress and its delivery receipt together before acknowledging the watch. */
  applyWearOperation: async (operation, catalog, scope, beforeCommit) => {
    const result = reduceWearOperation(get(), operation, catalog, scope);
    if (result.status !== 'applied' && result.status !== 'duplicate') return result.status;
    if (result.status === 'applied') {
      beforeCommit?.(result.effect, get());
      set({ ...result.state, lastCompletionChange: serverTimestamp() });
    }
    const s = get();
    await saveToStorage(s._userId, {
      startDate: s.startDate, userStartDate: s.userStartDate, originalStartDate: s.originalStartDate,
      completions: s.completions, wearReceipts: s.wearReceipts, progressVersion: s.progressVersion,
      isSetup: s.isSetup, achievements: s.achievements, cardio: s.cardio, frozenDays: s.frozenDays,
      streakFreezes: s.streakFreezes, notes: s.notes, yearArchives: s.yearArchives,
      lastCompletionChange: s.lastCompletionChange,
    });
    return result.status;
  },

  // ── Challenge Setup ─────────────────────────────────────────────────

  startChallenge: (userStartDate, selectedExercises = null, difficulties = {}) => {
    set((state) => {
      const newCompletions = { ...state.completions };
      let userStartStr = state.startDate;

      if (userStartDate) {
        const startYear = userStartDate.getFullYear();
        const startMonth = userStartDate.getMonth();
        const startDay = userStartDate.getDate();

        const start = new Date(startYear, startMonth, startDay);
        userStartStr = getLocalDateStr(start);

        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        const loopDate = new Date(start);
        while (loopDate < today) {
          newCompletions[getLocalDateStr(loopDate)] = makeAllDone(selectedExercises, difficulties, false);
          loopDate.setDate(loopDate.getDate() + 1);
        }
      }
      return {
        completions: newCompletions,
        isSetup: true,
        userStartDate: userStartStr,
      };
    });
    get()._persist();
  },

  migrateLevels: (customExercises = []) => {
    const state = get();
    const migrated = migrateLevelProgress(state, customExercises);
    if (migrated === state) return;
    set({ completions: migrated.completions, progressVersion: migrated.progressVersion, lastCompletionChange: serverTimestamp() });
    get()._persist();
  },

  // ── Day-level helpers ───────────────────────────────────────────────

  isDayDone: (dateStr) => {
    return isDayDoneFromCompletions(get().completions, dateStr);
  },

  toggleCompletion: (dateStr, difficulties = {}) => {
    set((state) => {
      const newCompletions = { ...state.completions };
      const day = newCompletions[dateStr] || {};
      const currentlyDone = isDayDoneFromCompletions(newCompletions, dateStr);

      if (currentlyDone) {
        const updated = {};
        for (const [exId, exData] of Object.entries(day)) {
          const next = { ...exData, count: 0, level: 0, isCompleted: false, timestamp: serverTimestamp() };
          delete next.completedAt;
          updated[exId] = next;
        }
        newCompletions[dateStr] = updated;
      } else {
        newCompletions[dateStr] = makeAllDone(null, difficulties, true, !state._userId);
      }
      return { completions: newCompletions, lastCompletionChange: serverTimestamp() };
    });
    get()._persist();
  },

  // ── Streak Freeze ───────────────────────────────────────────────────

  reconcileStreakFreezes: (isPro = false, todayStr = getLocalDateStr(new Date())) => {
    const state = get();
    if (!state.isSetup) return [];

    const result = reconcileStreakFreezeState({
      frozenDays: state.frozenDays,
      streakFreezes: state.streakFreezes,
      startDate: state.userStartDate || state.startDate,
      isPro,
      todayStr,
      isDayDone: (dateStr) => isDayDoneFromCompletions(state.completions, dateStr),
    });

    if (result.changed) {
      set({
        frozenDays: result.frozenDays,
        streakFreezes: result.streakFreezes,
        lastCompletionChange: serverTimestamp(),
      });
      get()._persist();
    }

    return result.frozeDates;
  },


  // Streak freezes are a signed-in-only feature. When the user is a guest (or
  // signs out) we wipe the local inventory so guests never hold freezes. Cloud
  // data is re-merged on the next sign-in, so this only clears the local view.
  clearStreakFreezes: () => {
    const state = get();
    if (!state.streakFreezes?.count && !state.streakFreezes?.lastRefill) return;
    set({ streakFreezes: { count: 0, lastRefill: null } });
    get()._persist();
  },

  // ── Notes ───────────────────────────────────────────────────────────

  setNote: (dateStr, text) => {
    set((state) => {
      const newNotes = { ...state.notes };
      if (text && text.trim().length > 0) {
        newNotes[dateStr] = text;
      } else {
        delete newNotes[dateStr];
      }
      return { notes: newNotes, lastCompletionChange: serverTimestamp() };
    });
    get()._persist();
  },

  // ── Exercise-level helpers ──────────────────────────────────────────

  getExerciseCount: (dateStr, exerciseId) => {
    return get().completions[dateStr]?.[exerciseId]?.count || 0;
  },

  getExerciseDone: (dateStr, exerciseId) => {
    return get().completions[dateStr]?.[exerciseId]?.isCompleted || false;
  },

  updateExerciseCount: (dateStr, exerciseId, newCount, dailyGoal, weight = null, difficulty = null, options = null) => {
    let changed = false;
    set((state) => {
      const current = state.completions[dateStr]?.[exerciseId] || {};

      const goal = Number.isFinite(current.goal) && current.goal > 0 ? current.goal : Math.max(1, dailyGoal || 1);
      const finalCount = Number.isFinite(newCount) ? Math.max(0, Math.min(Math.floor(newCount), goal)) : 0;
      const level = getLevelForCount(finalCount, goal);
      const isNowDone = level > 0;
      const wasDone = current.isCompleted || false;
      const explicitTs = Number.isFinite(options?.timestamp) ? options.timestamp : null;
      let timestamp = current.timestamp;
      let completedAt = current.completedAt;
      let clientTimestamp = current._clientTimestamp;
      // Every volume edit gets a sync timestamp. Preserve the first validation
      // hour and first validation timestamp so subsequent edits or delayed syncs
      // do not alter time-of-day achievements or caught-up day detection.
      let localHour = current.localHour;

      if (finalCount !== (current.count || 0) || wasDone !== isNowDone) {
        if (explicitTs !== null) {
          timestamp = explicitTs;
          clientTimestamp = undefined;
        } else {
          const nextTs = serverTimestamp();
          // Guest accounts are never synced until sign-in, possibly weeks later:
          // storing a Firebase placeholder would stamp all past guest days with
          // the future sign-in time. Record the real local time instead.
          if (!state._userId && isServerTimestampPlaceholder(nextTs)) {
            timestamp = Date.now();
            clientTimestamp = undefined;
          } else {
            timestamp = nextTs;
            clientTimestamp = isServerTimestampPlaceholder(nextTs) ? Date.now() : undefined;
          }
        }

        if (isNowDone && !wasDone) {
          localHour = explicitTs !== null ? new Date(explicitTs).getHours() : new Date().getHours();
          completedAt = timestamp;
        } else if (isNowDone && wasDone) {
          if (completedAt === undefined) {
            if (current.timestamp !== undefined && current.timestamp !== null && !isServerTimestampPlaceholder(current.timestamp)) {
              completedAt = current.timestamp;
            } else {
              completedAt = timestamp;
            }
          }
        } else {
          completedAt = undefined;
        }
      }

      // Lock the completion-time difficulty onto the day so later global changes
      // can't retroactively alter it; preserve the existing value when none is
      // supplied. 1.0 is the max (full reps) and needs no lock, so it's left
      // unsaved to keep the cloud payload clean.
      const lockedDifficulty = (difficulty !== null && difficulty !== undefined) ? difficulty : current.difficulty;
      const nextEntry = {
        count: finalCount,
        level, goal,
        ...(current.legacyCardio ? { legacyCardio: true } : {}),
        isCompleted: isNowDone,
        timestamp,
        ...(completedAt !== undefined ? { completedAt } : {}),
        ...(Number.isFinite(clientTimestamp) ? { _clientTimestamp: clientTimestamp } : {}),
        ...(current.timestampEstimated && timestamp === current.timestamp ? { timestampEstimated: true } : {}),
        ...(Number.isInteger(localHour) ? { localHour } : {}),
        ...((weight !== null && weight !== undefined) ? { weight } : {}),
        ...((lockedDifficulty !== null && lockedDifficulty !== undefined && lockedDifficulty !== 1.0) ? { difficulty: lockedDifficulty } : {}),
      };
      // Preserve reference identity and skip persistence for a real no-op,
      // while still writing missing level/goal metadata on legacy entries.
      const keys = Object.keys(nextEntry);
      if (keys.length === Object.keys(current).length
          && keys.every(key => Object.hasOwn(current, key) && Object.is(current[key], nextEntry[key]))) return state;
      changed = true;
      const newCompletions = {
        ...state.completions,
        [dateStr]: { ...state.completions[dateStr], [exerciseId]: nextEntry },
      };

      const completionChanged = wasDone !== isNowDone;
      const countChanged = finalCount !== (current.count || 0);
      const weightChanged = weight !== null && weight !== (current.weight ?? null);
      const difficultyChanged = difficulty !== null && difficulty !== (current.difficulty ?? null);
      const needsCloudSync = completionChanged || countChanged || weightChanged || difficultyChanged;
      
      return {
        completions: newCompletions,
        ...(needsCloudSync ? { lastCompletionChange: serverTimestamp() } : {}),
      };
    });
    if (changed) get()._persist();
  },

  // ── Day Number ──────────────────────────────────────────────────────

  getDayNumber: (dateStr) => {
    const { startDate, yearArchives } = get();
    if (!startDate) return 0;

    // For dates belonging to a sealed archived year, return their true day-of-year (1..365/366)
    // so historical stats & calculations remain accurate after startDate advances to the new year.
    const dateYear = getYearFromDateStr(dateStr);
    const startYear = getYearFromDateStr(startDate);
    if (dateYear && startYear && dateYear < startYear && yearArchives?.[String(dateYear)]) {
      return getDayOfYear(dateStr);
    }

    const start = parseLocalDate(startDate);
    const current = parseLocalDate(dateStr);

    const utcStart = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
    const utcCurrent = Date.UTC(current.getFullYear(), current.getMonth(), current.getDate());

    const diffTime = utcCurrent - utcStart;
    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
    return diffDays + 1;
  },

  // ── New Year Season Rollover ────────────────────────────────────────

  /**
   * Archive a completed calendar year and advance the active challenge season
   * to `targetYear-01-01` (Day 1) while preserving streak history and locking
   * lifetime achievements.
   *
   * Idempotent: never overwrites an already-sealed archive for `fromYear`.
   */
  performYearRollover: ({ fromYear, toYear, archive, unlockedBadgeIds = [] }) => {
    const { _userId } = get();
    const fromKey = String(fromYear);
    const nextStartDate = `${toYear}-01-01`;
    let savedArchive = null;
    let nextAchievements = null;

    set((state) => {
      const existingArchive = state.yearArchives?.[fromKey];
      savedArchive = existingArchive || archive;

      const updatedArchives = savedArchive
        ? { ...(state.yearArchives || {}), [fromKey]: savedArchive }
        : (state.yearArchives || {});

      const lockedAchievements = { ...(state.achievements || {}) };
      for (const badgeId of unlockedBadgeIds) {
        if (lockedAchievements[badgeId] !== false) {
          lockedAchievements[badgeId] = true;
        }
      }
      if (savedArchive && (savedArchive.summary?.totalDays > 0 || savedArchive.summary?.globalTotalReps > 0)) {
        lockedAchievements.season_veteran = true;
      }
      nextAchievements = lockedAchievements;

      const originalStartDate = state.originalStartDate || state.userStartDate || state.startDate;

      return {
        startDate: nextStartDate,
        originalStartDate,
        yearArchives: updatedArchives,
        achievements: lockedAchievements,
        lastCompletionChange: serverTimestamp(),
      };
    });

    get()._persist();

    if (_userId) {
      if (savedArchive && typeof cloudSync.saveYearArchiveToCloud === 'function') {
        cloudSync.saveYearArchiveToCloud(fromKey, savedArchive, _userId).catch(err =>
          logger.error(`Failed to save year archive ${fromKey} to cloud:`, err)
        );
      }
      if (nextAchievements && typeof cloudSync.saveAchievementsToCloud === 'function') {
        cloudSync.saveAchievementsToCloud(nextAchievements, _userId).catch(err =>
          logger.error('Failed to save locked achievements to cloud:', err)
        );
      }
    }

    return savedArchive;
  },

  // ── Total Reps ──────────────────────────────────────────────────────

  getTotalReps: (exerciseId, difficultyMultiplier = 1.0) => {
    const state = get();
    const exercise = EXERCISES.find(e => e.id === exerciseId);
    if (!exercise || !state.startDate) return 0;
    const start = parseLocalDate(state.startDate);
    const utcStart = Date.UTC(start.getFullYear(), start.getMonth(), start.getDate());
    return Object.keys(state.completions).reduce((total, dateStr) => {
      if (dateStr < state.startDate) return total;
      const ex = state.completions[dateStr]?.[exerciseId];
      if (!ex) return total;
      const current = parseLocalDate(dateStr);
      const utcCurrent = Date.UTC(current.getFullYear(), current.getMonth(), current.getDate());
      const dayNum = Math.floor((utcCurrent - utcStart) / (1000 * 60 * 60 * 24)) + 1;
      return total + getRecordedReps(ex, exercise, dayNum, difficultyMultiplier);
    }, 0);
  },

  // ── Delete Exercise Data ────────────────────────────────────────────

  deleteExerciseHistory: (exId) => {
    let changed = false;
    set((state) => {
      const nextCompletions = { ...state.completions };
      for (const date in nextCompletions) {
        if (nextCompletions[date]?.[exId]) {
          const newDay = { ...nextCompletions[date] };
          delete newDay[exId];
          nextCompletions[date] = newDay;
          changed = true;
        }
      }
      if (!changed) return state;
      return { completions: nextCompletions, lastCompletionChange: serverTimestamp() };
    });
    if (changed) get()._persist();
  },

  // ── Achievements ────────────────────────────────────────────────────

  setHasShared: () => {
    const { _userId } = get();
    set((state) => {
      const newAch = { ...state.achievements, first_share: true };
      if (_userId) cloudSync.saveAchievementsToCloud(newAch, _userId).catch(() => {});
      return { achievements: newAch, hasShared: true };
    });
    get()._persist();
  },

  setManualBadge: (badgeId, value) => {
    const { _userId } = get();
    set((state) => {
      const newAch = { ...state.achievements, [badgeId]: value };
      if (_userId) cloudSync.saveAchievementsToCloud(newAch, _userId).catch(() => {});
      return { achievements: newAch };
    });
    get()._persist();
  },

  validateBadge: (badgeId) => {
    const { _userId } = get();
    set((state) => {
      const newAch = { ...state.achievements, [badgeId]: true };
      if (_userId) cloudSync.saveAchievementsToCloud(newAch, _userId).catch(() => {});
      return { achievements: newAch };
    });
    get()._persist();
  },

  invalidateBadge: (badgeId) => {
    const { _userId } = get();
    set((state) => {
      const newAch = { ...state.achievements, [badgeId]: false };
      if (_userId) cloudSync.saveAchievementsToCloud(newAch, _userId).catch(() => {});
      return { achievements: newAch };
    });
    get()._persist();
  },

  // ── Cardio ──────────────────────────────────────────────────────────

  updateCardioSessions: (sessions) => {
    set((state) => {
      const sessionMap = {};
      if (Array.isArray(sessions)) {
        sessions.forEach(s => { if (s.id) sessionMap[s.id] = s; });
      } else if (sessions && typeof sessions === 'object') {
        Object.entries(sessions).forEach(([id, s]) => { sessionMap[id] = s; });
      }

      const nextCardio = { ...state.cardio, sessions: sessionMap };
      if (JSON.stringify(nextCardio) === JSON.stringify(state.cardio)) return state;
      return { cardio: nextCardio };
    });
    get()._persist();
  },

  // ── Cloud Sync helpers ──────────────────────────────────────────────

  /** Apply data loaded from cloud (loadFromCloud). */
  applyCloudData: (cloudData) => {
    if (!cloudData) return;
    const validated = validateProgressData(cloudData);
    set((state) => ({
      startDate: validated.startDate,
      userStartDate: validated.userStartDate,
      originalStartDate: validated.originalStartDate || state.originalStartDate || null,
      completions: validated.completions,
      progressVersion: validated.progressVersion,
      isSetup: validated.isSetup,
      cardio: validated.cardio,
      frozenDays: validated.frozenDays,
      streakFreezes: validated.streakFreezes,
      notes: validated.notes,
      yearArchives: { ...(state.yearArchives || {}), ...(validated.yearArchives || {}) },
    }));
    get()._persist();
  },

  /** Apply merged data from syncWithCloud. */
  applySyncedData: (mergedData) => {
    if (!mergedData) return;
    const validated = validateProgressData(mergedData);
    set((state) => ({
      ...validated,
      originalStartDate: validated.originalStartDate || state.originalStartDate || null,
      yearArchives: { ...(state.yearArchives || {}), ...(validated.yearArchives || {}) },
      achievements: state.achievements, // preserve local achievements
    }));
    get()._persist();
  },

  /** Apply incoming real-time cloud data. */
  applyRealtimeUpdate: (cloudData) => {
    if (!cloudData) return;
    const validated = validateProgressData(cloudData);
    set((state) => {
      const completionsMatch = areCompletionsEqual(validated.completions, state.completions);

      const nextSessions = { ...(state.cardio?.sessions || {}), ...(validated.cardio?.sessions || {}) };
      const cardioChanged = JSON.stringify(state.cardio?.sessions) !== JSON.stringify(nextSessions);

      // The freeze inventory / frozen days / notes are owned server-side (the
      // client never writes them), so a cloud change on those fields must be
      // applied even when the completions are untouched.
      const serverFieldsChanged =
        JSON.stringify(validated.streakFreezes ?? null) !== JSON.stringify(state.streakFreezes ?? null) ||
        JSON.stringify(validated.frozenDays ?? null) !== JSON.stringify(state.frozenDays ?? null) ||
        JSON.stringify(validated.notes ?? null) !== JSON.stringify(state.notes ?? null) ||
        validated.startDate !== state.startDate ||
        validated.userStartDate !== state.userStartDate ||
        validated.originalStartDate !== state.originalStartDate ||
        validated.isSetup !== state.isSetup;

      if (completionsMatch && !cardioChanged && !serverFieldsChanged) return state;

      logger.info('[Real-time sync] Incoming cloud update applied');
      const merged = cloudSync.mergeData(state, validated);
      return {
        startDate: merged.startDate,
        userStartDate: merged.userStartDate,
        originalStartDate: merged.originalStartDate || state.originalStartDate || null,
        completions: merged.completions,
        progressVersion: merged.progressVersion,
        isSetup: merged.isSetup,
        lastCompletionChange: merged.lastCompletionChange,
        cardio: { ...state.cardio, sessions: nextSessions },
        frozenDays: merged.frozenDays,
        streakFreezes: merged.streakFreezes,
        notes: merged.notes,
        yearArchives: { ...(state.yearArchives || {}), ...(merged.yearArchives || {}) },
      };
    });
    get()._persist();
  },

  /** Merge guest (anonymous) data into the current user. */
  mergeWithAnonymousData: async () => {
    try {
      // Try to load guest data from Preferences, fallback to legacy localStorage
      const { value: saved } = await Preferences.get({ key: STORAGE_KEY_BASE });
      const legacySaved = localStorage.getItem(STORAGE_KEY_BASE);
      const raw = saved || legacySaved;
      
      if (!raw) return { success: false, error: 'No guest data found' };
      const guestData = JSON.parse(raw);
      const validated = validateProgressData(guestData);
      if (!validated) return { success: false, error: 'Invalid guest data' };

      set((state) => {
        const todayStr = getLocalDateStr(new Date());
        const mergedCompletions = { ...state.completions };
        Object.keys(validated.completions).forEach(dateStr => {
          const rawGuestDay = validated.completions[dateStr];
          const guestDay = {};
          for (const [exId, ex] of Object.entries(rawGuestDay || {})) {
            guestDay[exId] = resolveGuestPlaceholder(ex, dateStr, todayStr);
          }

          if (!mergedCompletions[dateStr]) {
            mergedCompletions[dateStr] = { ...guestDay };
          } else {
            const userDay = { ...mergedCompletions[dateStr] };
            
            const allExIds = new Set([...Object.keys(guestDay), ...Object.keys(userDay)]);
            for (const exId of allExIds) {
              const guestEx = guestDay[exId];
              const userEx = userDay[exId];
              
              if (!userEx) {
                userDay[exId] = guestEx;
              } else if (guestEx) {
                // Conflict resolution:
                // 1. Prefer completed state
                const isCompleted = !!userEx.isCompleted || !!guestEx.isCompleted;
                
                // 2. Prefer higher rep count
                const count = Math.max(userEx.count || 0, guestEx.count || 0);
                
                // 3. Prefer weight and difficulty if present
                const weight = guestEx.weight !== undefined && guestEx.weight !== null ? guestEx.weight : userEx.weight;
                const difficulty = guestEx.difficulty !== undefined && guestEx.difficulty !== null ? guestEx.difficulty : userEx.difficulty;
                
                // 4. Prefer newer timestamp — and keep the localHour that was
                // captured alongside it so time-of-day badges stay coherent.
                const userTs = getTsMs(userEx.timestamp);
                const guestTs = getTsMs(guestEx.timestamp);
                const preferGuest = guestTs > userTs;
                const timestamp = preferGuest ? guestEx.timestamp : userEx.timestamp;
                const primaryLocalHour = preferGuest ? guestEx.localHour : userEx.localHour;
                const fallbackLocalHour = preferGuest ? userEx.localHour : guestEx.localHour;
                const localHour = Number.isInteger(primaryLocalHour) ? primaryLocalHour : fallbackLocalHour;

                // Preserve earliest known completedAt when merged exercise is completed
                const userCompletedAt = userEx.isCompleted ? (userEx.completedAt ?? userEx.timestamp) : null;
                const guestCompletedAt = guestEx.isCompleted ? (guestEx.completedAt ?? guestEx.timestamp) : null;
                const userCompletedMs = getTsMs(userCompletedAt);
                const guestCompletedMs = getTsMs(guestCompletedAt);
                let completedAt;
                if (isCompleted) {
                  if (userCompletedMs > 0 && guestCompletedMs > 0) {
                    completedAt = userCompletedMs <= guestCompletedMs ? userCompletedAt : guestCompletedAt;
                  } else if (userCompletedMs > 0) {
                    completedAt = userCompletedAt;
                  } else if (guestCompletedMs > 0) {
                    completedAt = guestCompletedAt;
                  }
                }
                const timestampEstimated = (preferGuest ? guestEx.timestampEstimated : userEx.timestampEstimated) || false;

                userDay[exId] = {
                  isCompleted,
                  ...mergeLevelMetadata(userEx, guestEx, count),
                  ...(count > 0 ? { count } : {}),
                  ...(weight !== undefined && weight !== null ? { weight } : {}),
                  ...(difficulty !== undefined && difficulty !== null ? { difficulty } : {}),
                  ...(timestamp ? { timestamp } : {}),
                  ...(completedAt ? { completedAt } : {}),
                  ...(timestampEstimated ? { timestampEstimated: true } : {}),
                  ...(Number.isInteger(localHour) ? { localHour } : {}),
                };
              }
            }
            mergedCompletions[dateStr] = userDay;
          }
        });

        const mergedArchives = { ...(validated.yearArchives || {}), ...(state.yearArchives || {}) };
        const sortedStartDates = [validated.startDate, state.startDate].filter(Boolean).sort();
        const mergedStartDate = Object.keys(mergedArchives).length > 0
          ? sortedStartDates.at(-1)
          : sortedStartDates[0];

        return {
          startDate: mergedStartDate,
          userStartDate: [validated.userStartDate, state.userStartDate].filter(Boolean).sort()[0],
          originalStartDate: [validated.originalStartDate, state.originalStartDate].filter(Boolean).sort()[0] || null,
          completions: mergedCompletions,
          isSetup: validated.isSetup || state.isSetup,
          // Union frozen days; keep the inventory with the most recent refill.
          frozenDays: { ...validated.frozenDays, ...state.frozenDays },
          streakFreezes: (state.streakFreezes.lastRefill || '') >= (validated.streakFreezes.lastRefill || '')
            ? state.streakFreezes
            : validated.streakFreezes,
          notes: { ...state.notes, ...validated.notes },
          yearArchives: mergedArchives,
          lastCompletionChange: serverTimestamp(),
        };
      });
      get()._persist();
      return { success: true };
    } catch (error) {
      logger.error('Failed to merge guest data:', error);
      return { success: false, error: error.message };
    }
  },

  clearAnonymousData: async () => {
    try {
      await Preferences.remove({ key: STORAGE_KEY_BASE });
    } catch (e) {
      logger.error('Failed to clear guest data in Preferences:', e);
    }
    localStorage.removeItem(STORAGE_KEY_BASE);
  },

  hasGuestData: async () => {
    try {
      const { value: saved } = await Preferences.get({ key: STORAGE_KEY_BASE });
      const legacySaved = localStorage.getItem(STORAGE_KEY_BASE);
      const raw = saved || legacySaved;
      if (!raw) return false;
      const data = JSON.parse(raw);
      return data?.completions && Object.keys(data.completions).length > 0;
    } catch {
      return false;
    }
  },

  // ── Cloud save/load/sync (delegates to cloudSync service) ───────────

  saveToCloud: async () => {
    const run = async () => {
      set({ _isSaving: true });
      try {
        const state = get();
        await cloudSync.saveToCloud({
          startDate: state.startDate,
          userStartDate: state.userStartDate,
          ...(state.originalStartDate ? { originalStartDate: state.originalStartDate } : {}),
          completions: state.completions,
          progressVersion: state.progressVersion,
          isSetup: state.isSetup,
          lastCompletionChange: state.lastCompletionChange,
          cardio: state.cardio,
          frozenDays: state.frozenDays,
          streakFreezes: state.streakFreezes,
          notes: state.notes,
        });
        return { success: true };
      } catch (error) {
        logger.error('Failed to save to cloud:', error);
        return { success: false, error: error.message };
      } finally {
        set({ _isSaving: false });
      }
    };
    // Serialize saves on a chain so a concurrent saveToCloud never drops an
    // update (the old _isSaving skip lost writes) and snapshots stay current.
    const prev = get()._saveChain || Promise.resolve();
    const next = prev.then(run, run);
    set({ _saveChain: next });
    return next;
  },

  loadFromCloud: async () => {
    try {
      const cloudData = await cloudSync.loadFromCloud();
      if (cloudData) {
        get().applyCloudData(cloudData);
        return { success: true, data: cloudData };
      }
      return { success: false, error: 'No cloud data found' };
    } catch (error) {
      logger.error('Failed to load from cloud:', error);
      return { success: false, error: error.message };
    }
  },

  syncWithCloud: async () => {
    try {
      if (get()._saveChain) await get()._saveChain;
      const cloudData = await cloudSync.loadFromCloud();
      const state = get();
      const mergedData = mergeData({
        startDate: state.startDate,
        userStartDate: state.userStartDate,
        ...(state.originalStartDate ? { originalStartDate: state.originalStartDate } : {}),
        completions: state.completions,
        progressVersion: state.progressVersion,
        isSetup: state.isSetup,
        lastCompletionChange: state.lastCompletionChange,
        cardio: state.cardio,
        frozenDays: state.frozenDays,
        streakFreezes: state.streakFreezes,
        notes: state.notes,
        yearArchives: state.yearArchives,
      }, cloudData);
      if (mergedData) {
        // Apply first so saveToCloud persists the merged result through the
        // serialized save chain (it snapshots state at execution time).
        get().applySyncedData(mergedData);
        await get().saveToCloud();
      }
      return { success: true, data: mergedData };
    } catch (error) {
      logger.error('Failed to sync with cloud:', error);
      return { success: false, error: error.message };
    }
  },

  startCloudListener: () => {
    return cloudSync.listenToCloudChanges((cloudData) => {
      get().applyRealtimeUpdate(cloudData);
    });
  },

}));
