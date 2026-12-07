import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '@contexts/AuthContext';
import { useProgressStore } from '@store/useProgressStore';
import { useSettingsStore } from '@store/useSettingsStore';
import { useCloudSyncStore } from '@store/useCloudSyncStore';
import { useComputedStatsStore } from '@store/useComputedStatsStore';
import { useExercises } from '@contexts/ExercisesContext';
import { useExerciseConfig } from '@hooks/useExerciseConfig';
import { BADGE_DEFINITIONS, isBadgeUnlocked } from '@config/badgeDefinitions';
import { getDayOfYear, getPendingYearRollover } from '@shared/yearArchive.js';
import { buildYearArchive, getActiveSeasonYear } from '../services/buildYearArchive';

const SIM_BACKUP_KEY = 'oneup_debug_rollover_backup';
const getSeenKey = (year) => `oneup_new_year_seen_${year}`;

/**
 * Orchestrates automatic New Year season rollovers (first launch of the new year
 * AND live midnight transitions), plus non-destructive preview & simulation tools
 * exposed via `window.oneupDebug`.
 */
export function useNewYearRollover(today) {
  const auth = useAuth();
  const isStoreInitialized = useProgressStore(s => s.isStoreInitialized);
  const isSetup = useProgressStore(s => s.isSetup);
  const startDate = useProgressStore(s => s.startDate);
  const userStartDate = useProgressStore(s => s.userStartDate);
  const completions = useProgressStore(s => s.completions);
  const cardio = useProgressStore(s => s.cardio);
  const frozenDays = useProgressStore(s => s.frozenDays);
  const achievements = useProgressStore(s => s.achievements);
  const hasShared = useProgressStore(s => s.hasShared);
  const yearArchives = useProgressStore(s => s.yearArchives);
  const performYearRollover = useProgressStore(s => s.performYearRollover);
  const isInitialSyncDone = useCloudSyncStore(s => s.isInitialSyncDone);
  const settings = useSettingsStore(s => s.settings);
  const computedStats = useComputedStatsStore(s => s.stats);
  const { customExercises } = useExercises();
  const { getConfig } = useExerciseConfig();

  const [ceremony, setCeremony] = useState(null); // { fromYear, toYear, previousDayNumber, preservedStreak, archive, isPreview }
  const [wrappedArchive, setWrappedArchive] = useState(null);

  const rolloverRanForRef = useRef(null);

  const isReadyForRollover = isStoreInitialized && isSetup && (!auth.isSignedIn || isInitialSyncDone);

  const buildArchiveForYear = useCallback((year) => buildYearArchive({
    year,
    completions,
    cardioSessions: cardio?.sessions ? Object.values(cardio.sessions) : [],
    customExercises,
    settings,
    frozenDays,
    achievements,
    hasShared,
    getConfig,
    startDate,
    userStartDate,
    yearArchives,
  }), [
    completions, cardio, customExercises, settings, frozenDays,
    achievements, hasShared, getConfig, startDate, userStartDate, yearArchives,
  ]);

  // Automatic New Year rollover detection (first launch in new year OR live midnight crossing)
  useEffect(() => {
    if (!isReadyForRollover) return;
    const pending = getPendingYearRollover({ isSetup, startDate }, today);
    if (!pending) return;

    const rolloverKey = `${pending.fromYear}->${pending.toYear}`;
    if (rolloverRanForRef.current === rolloverKey) return;
    rolloverRanForRef.current = rolloverKey;

    const archive = yearArchives?.[String(pending.fromYear)] || buildArchiveForYear(pending.fromYear);

    // Collect every badge currently unlocked so they are permanently locked into achievements
    const badgeStats = computedStats?.badgeStats || {};
    const unlockedBadgeIds = BADGE_DEFINITIONS
      .filter(b => isBadgeUnlocked(b.id, badgeStats, achievements))
      .map(b => b.id);

    const sealedArchive = performYearRollover({
      fromYear: pending.fromYear,
      toYear: pending.toYear,
      archive,
      unlockedBadgeIds,
    });

    const seenKey = getSeenKey(pending.toYear);
    const alreadySeen = typeof localStorage !== 'undefined' && !!localStorage.getItem(seenKey);
    if (!alreadySeen) {
      try { localStorage.setItem(seenKey, '1'); } catch { /* ignore */ }
      const nextCeremony = {
        fromYear: pending.fromYear,
        toYear: pending.toYear,
        previousDayNumber: sealedArchive?.daysInYear || 365,
        preservedStreak: computedStats?.displayStreak || 0,
        archive: sealedArchive,
        isPreview: false,
      };
      queueMicrotask(() => setCeremony(nextCeremony));
    }
  }, [
    isReadyForRollover, isSetup, startDate, today, yearArchives,
    buildArchiveForYear, computedStats, achievements, performYearRollover,
  ]);

  // Debug & preview listeners (`window.oneupDebug.previewNewYear`, `previewWrapped`, `simulateRollover`, `undoSimulatedRollover`)
  useEffect(() => {
    const onPreviewNewYear = () => {
      const fromYear = getActiveSeasonYear(startDate);
      const archive = buildArchiveForYear(fromYear);
      setCeremony({
        fromYear,
        toYear: fromYear + 1,
        previousDayNumber: getDayOfYear(today),
        preservedStreak: computedStats?.displayStreak || 0,
        archive,
        isPreview: true,
      });
    };

    const onPreviewWrapped = (e) => {
      const requestedYear = e?.detail?.year;
      if (requestedYear && yearArchives?.[String(requestedYear)]) {
        setWrappedArchive(yearArchives[String(requestedYear)]);
        return;
      }
      const targetYear = requestedYear || getActiveSeasonYear(startDate);
      setWrappedArchive(buildArchiveForYear(targetYear));
    };

    const onSimulateRollover = () => {
      const state = useProgressStore.getState();
      const fromYear = getActiveSeasonYear(state.startDate);
      const toYear = fromYear + 1;

      // Snapshot current state into sessionStorage so undoSimulatedRollover can restore cleanly
      try {
        if (!sessionStorage.getItem(SIM_BACKUP_KEY)) {
          sessionStorage.setItem(SIM_BACKUP_KEY, JSON.stringify({
            startDate: state.startDate,
            originalStartDate: state.originalStartDate,
            yearArchives: state.yearArchives,
            achievements: state.achievements,
          }));
        }
      } catch { /* ignore */ }

      const archive = buildArchiveForYear(fromYear);
      const badgeStats = computedStats?.badgeStats || {};
      const unlockedBadgeIds = BADGE_DEFINITIONS
        .filter(b => isBadgeUnlocked(b.id, badgeStats, state.achievements))
        .map(b => b.id);

      const sealedArchive = state.performYearRollover({
        fromYear,
        toYear,
        archive,
        unlockedBadgeIds,
      });

      setCeremony({
        fromYear,
        toYear,
        previousDayNumber: getDayOfYear(today),
        preservedStreak: computedStats?.displayStreak || 0,
        archive: sealedArchive,
        isPreview: true,
      });
    };

    const onUndoRollover = () => {
      try {
        const raw = sessionStorage.getItem(SIM_BACKUP_KEY);
        if (!raw) return;
        const backup = JSON.parse(raw);
        useProgressStore.setState({
          startDate: backup.startDate,
          originalStartDate: backup.originalStartDate ?? null,
          yearArchives: backup.yearArchives || {},
          achievements: backup.achievements || {},
        });
        useProgressStore.getState()._persist();
        sessionStorage.removeItem(SIM_BACKUP_KEY);
        rolloverRanForRef.current = null;
        setCeremony(null);
        setWrappedArchive(null);
      } catch { /* ignore */ }
    };

    window.addEventListener('oneup-debug-preview-new-year', onPreviewNewYear);
    window.addEventListener('oneup-debug-preview-wrapped', onPreviewWrapped);
    window.addEventListener('oneup-debug-simulate-rollover', onSimulateRollover);
    window.addEventListener('oneup-debug-undo-rollover', onUndoRollover);
    return () => {
      window.removeEventListener('oneup-debug-preview-new-year', onPreviewNewYear);
      window.removeEventListener('oneup-debug-preview-wrapped', onPreviewWrapped);
      window.removeEventListener('oneup-debug-simulate-rollover', onSimulateRollover);
      window.removeEventListener('oneup-debug-undo-rollover', onUndoRollover);
    };
  }, [startDate, today, yearArchives, buildArchiveForYear, computedStats]);

  const handleOpenWrappedFromCeremony = useCallback(() => {
    if (ceremony?.archive) {
      setWrappedArchive(ceremony.archive);
    }
    setCeremony(null);
  }, [ceremony]);

  const handleCloseCeremony = useCallback(() => {
    setCeremony(null);
  }, []);

  const handleCloseWrapped = useCallback(() => {
    setWrappedArchive(null);
  }, []);

  const openWrappedForArchive = useCallback((archive) => {
    if (archive) setWrappedArchive(archive);
  }, []);

  return {
    ceremony,
    wrappedArchive,
    handleOpenWrappedFromCeremony,
    handleCloseCeremony,
    handleCloseWrapped,
    openWrappedForArchive,
  };
}
