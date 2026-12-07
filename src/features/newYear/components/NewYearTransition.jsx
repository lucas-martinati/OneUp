import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Sparkles, Flame, History, Award } from '@utils/icons';
import { Z_INDEX } from '@utils/zIndex';
import { sounds } from '@utils/soundManager';
import { haptics } from '@utils/hapticsManager';
import { useBackHandler } from '@hooks/useBackHandler';
import { FireworksCanvas } from './FireworksCanvas';
import styles from './NewYearTransition.module.css';

const STAR_COUNT = 34;

function seeded(i, salt = 0) {
  const x = Math.sin((i + 1) * 9301 + salt * 4957) * 49297;
  return x - Math.floor(x);
}

/**
 * 3-act cinematic New Year rollover ceremony:
 *   1. dusk       — Final moments of `fromYear` (Day 365 glowing aura)
 *   2. imploding  — Golden vortex compression before the supernova
 *   3. supernova  — Shockwave + fireworks + 365 → Day 1 & 2026 → 2027 flip
 *   4. dawn       — Happy New Year + preserved streak/archive summary + Wrapped CTA
 */
export function NewYearTransition({
  open,
  fromYear,
  toYear,
  previousDayNumber = 365,
  preservedStreak = 0,
  archivedReps = 0,
  isPreview = false,
  lowPerformance = false,
  onOpenWrapped,
  onContinue,
}) {
  const { t } = useTranslation();
  const [phase, setPhase] = useState('dusk'); // 'dusk' | 'imploding' | 'supernova' | 'dawn'
  const [canSkip, setCanSkip] = useState(false);

  const stars = useMemo(
    () =>
      Array.from({ length: lowPerformance ? 16 : STAR_COUNT }, (_, i) => ({
        id: i,
        left: `${(seeded(i, 1) * 96 + 2).toFixed(1)}%`,
        top: `${(seeded(i, 2) * 92 + 2).toFixed(1)}%`,
        size: `${(1.5 + seeded(i, 3) * 2.5).toFixed(1)}px`,
        delay: `${(seeded(i, 4) * 3.2).toFixed(2)}s`,
      })),
    [lowPerformance]
  );

  const jumpToDawn = useCallback(() => {
    setPhase('dawn');
    setCanSkip(false);
  }, []);

  useBackHandler(() => {
    if (!open) return false;
    if (phase !== 'dawn') {
      jumpToDawn();
      return true;
    }
    onContinue?.();
    return true;
  }, open);

  useEffect(() => {
    if (!open) return undefined;

    const prefersReduced = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReduced) {
      const immediate = setTimeout(() => setPhase('dawn'), 0);
      return () => clearTimeout(immediate);
    }

    const tStart = setTimeout(() => {
      setPhase('dusk');
      setCanSkip(false);
    }, 0);
    haptics.light();

    const tSkip = setTimeout(() => setCanSkip(true), 1100);
    const tImplode = setTimeout(() => {
      setPhase('imploding');
      haptics.medium();
    }, 2000);
    const tSupernova = setTimeout(() => {
      setPhase('supernova');
      sounds.celebrate();
      haptics.celebrate();
    }, 2700);
    const tDawn = setTimeout(() => {
      setPhase('dawn');
      setCanSkip(false);
    }, 4500);

    return () => {
      clearTimeout(tStart);
      clearTimeout(tSkip);
      clearTimeout(tImplode);
      clearTimeout(tSupernova);
      clearTimeout(tDawn);
    };
  }, [open]);

  if (!open) return null;

  const isAfterSwitch = phase === 'supernova' || phase === 'dawn';
  const displayedYear = isAfterSwitch ? toYear : fromYear;
  const displayedDay = isAfterSwitch ? 1 : Math.max(1, previousDayNumber);

  const ringClass = [
    styles.ringShell,
    phase === 'imploding' ? styles.ringImplode : '',
    isAfterSwitch ? styles.ringRebirth : '',
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <div
      className={styles.overlay}
      style={{ zIndex: Z_INDEX.NEW_YEAR }}
      role="dialog"
      aria-modal="true"
      aria-label={t('newYear.happyNewYear', { year: toYear })}
    >
      <div className={styles.starfield} aria-hidden="true">
        {stars.map((s) => (
          <span
            key={s.id}
            className={styles.star}
            style={{ left: s.left, top: s.top, width: s.size, height: s.size, animationDelay: s.delay }}
          />
        ))}
      </div>

      <FireworksCanvas
        active={open}
        burstNow={isAfterSwitch}
        lowPerformance={lowPerformance}
        className={styles.canvas}
      />

      {phase === 'supernova' && (
        <>
          <div className={styles.flash} aria-hidden="true" />
          <div className={styles.shockwave} aria-hidden="true" />
        </>
      )}

      {isPreview && (
        <div className={styles.previewPill}>{t('newYear.previewBadge')}</div>
      )}

      {canSkip && phase !== 'dawn' && (
        <button type="button" className={styles.skipBtn} onClick={jumpToDawn}>
          {t('newYear.skip')}
        </button>
      )}

      <div className={styles.stage}>
        <div className={styles.eyebrow}>
          {isAfterSwitch
            ? t('newYear.newSeasonLabel', { year: toYear })
            : t('newYear.closingYearLabel', { year: fromYear })}
        </div>

        <div className={styles.yearFlipBox}>
          <span key={displayedYear} className={`${styles.yearText} ${styles.yearFlipEnter}`}>
            {displayedYear}
          </span>
        </div>

        <div className={ringClass}>
          <span className={styles.dayTag}>{t('dashboard.day')}</span>
          <span className={styles.dayValue}>{displayedDay}</span>
        </div>

        {!isAfterSwitch && (
          <p className={styles.subtitle}>
            {t('newYear.closingSubtitle', { year: fromYear })}
          </p>
        )}

        {phase === 'supernova' && (
          <h2 className={styles.headline}>
            {t('newYear.happyNewYear', { year: toYear })}
          </h2>
        )}

        {phase === 'dawn' && (
          <>
            <h2 className={styles.headline}>
              {t('newYear.happyNewYear', { year: toYear })}
            </h2>
            <p className={styles.subtitle}>
              {t('newYear.welcomeSubtitle', { fromYear, toYear })}
            </p>

            <div className={styles.chips}>
              <span className={`${styles.chip} ${styles.chipGold}`}>
                <History size={14} />
                {archivedReps > 0
                  ? t('newYear.chipArchivedReps', { year: fromYear, count: archivedReps.toLocaleString() })
                  : t('newYear.chipArchived', { year: fromYear })}
              </span>
              {preservedStreak > 0 && (
                <span className={styles.chip}>
                  <Flame size={14} color="#f97316" />
                  {t('newYear.chipStreakPreserved', { count: preservedStreak })}
                </span>
              )}
              <span className={styles.chip}>
                <Award size={14} color="#fbbf24" />
                {t('newYear.chipVeteranUnlocked')}
              </span>
            </div>

            <div className={styles.actions}>
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={onOpenWrapped}
              >
                <Sparkles size={18} />
                <span>{t('newYear.openWrappedCta', { year: fromYear })}</span>
              </button>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={onContinue}
              >
                {t('newYear.startDayOne', { year: toYear })}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}
