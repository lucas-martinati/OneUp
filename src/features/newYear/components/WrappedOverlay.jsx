import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  X, ChevronLeft, ChevronRight, Sparkles, Flame, Trophy, Share2, Download,
  Rocket, Crown, Sun, Moon, Target, Footprints, Dumbbell, Calendar, Loader2, DynamicIcon,
} from '@utils/icons';
import { LevelEmblem } from '@components/ui/LevelEmblem';
import { CSSConfetti } from '@components/feedback/CSSConfetti';
import { Z_INDEX } from '@utils/zIndex';
import { getExerciseLabel } from '@utils/exerciseLabel';
import { captureElement, shareImage, downloadImage, canShareNatively } from '@features/share/services/shareService';
import { useBackHandler } from '@hooks/useBackHandler';
import { useSwipe } from '@hooks/useSwipe';
import { useProgressStore } from '@store/useProgressStore';
import { useSettingsStore } from '@store/useSettingsStore';
import { WrappedShareCard } from './WrappedShareCard';
import styles from './WrappedOverlay.module.css';

const AUTO_ADVANCE_MS = 6500;

/** Smoothly counts up from 0 to `value` on mount with localized formatting. */
function CountUpNumber({ value, duration = 850 }) {
  const target = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  const reduced = typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [display, setDisplay] = useState(reduced ? target : 0);

  useEffect(() => {
    if (reduced || target === 0) return undefined;
    const start = performance.now();
    let frameId = null;

    const step = (now) => {
      const progress = Math.min(1, Math.max(0, (now - start) / duration));
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(Math.round(target * eased));
      if (progress < 1) {
        frameId = requestAnimationFrame(step);
      }
    };

    frameId = requestAnimationFrame(step);
    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
    };
  }, [target, duration, reduced]);

  const shown = reduced ? target : display;
  return <span aria-label={String(target)}>{shown.toLocaleString()}</span>;
}

const ARCHETYPE_VISUALS = {
  perfectionist: { icon: Crown, color: '#fbbf24' },
  metronome: { icon: Flame, color: '#f97316' },
  volume_titan: { icon: Dumbbell, color: '#ec4899' },
  horizon_runner: { icon: Footprints, color: '#10b981' },
  night_owl: { icon: Moon, color: '#8b5cf6' },
  dawn_blade: { icon: Sun, color: '#f59e0b' },
  polyvalent: { icon: Target, color: '#0ea5e9' },
  weekend_warrior: { icon: Calendar, color: '#6366f1' },
  rising_spark: { icon: Rocket, color: '#38bdf8' },
};

const BG_BY_SLIDE = {
  intro: styles.bgGold,
  volume: styles.bgViolet,
  champion: styles.bgCoral,
  records: styles.bgGold,
  rhythm: styles.bgCyan,
  levels: styles.bgViolet,
  cardio: styles.bgEmerald,
  archetype: styles.bgCoral,
  share: styles.bgGold,
};

/**
 * Interactive Spotify-Wrapped-style annual recap story deck.
 * Supports tap navigation, swipe gestures, press-to-pause, keyboard navigation,
 * Android hardware back button, and native/web share card export.
 */
export function WrappedOverlay({ open, archive, userName = '', onClose }) {
  const { t, i18n } = useTranslation();
  const setHasShared = useProgressStore(s => s.setHasShared);
  const lowPerformance = useSettingsStore(s => s.settings?.performanceMode === 'low');
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareFeedback, setShareFeedback] = useState(null);
  const [showFinaleConfetti, setShowFinaleConfetti] = useState(false);
  const shareCardRef = useRef(null);

  const slides = useMemo(() => {
    if (!archive) return [];
    const { summary = {}, topExercises = [], wrapped = {} } = archive;
    const list = ['intro', 'volume'];
    if (topExercises.length > 0) list.push('champion');
    list.push('records', 'rhythm');
    if ((summary.totalLevels || 0) > 0) list.push('levels');
    if ((summary.cardioKm || 0) > 0 || wrapped.heaviestLift) list.push('cardio');
    list.push('archetype', 'share');
    return list;
  }, [archive]);

  const totalSlides = slides.length;
  const currentSlide = slides[index] || 'intro';
  const isLastSlide = index >= totalSlides - 1;

  // Reset slide index whenever opened with a new archive
  useEffect(() => {
    if (open) {
      setIndex(0);
      setPaused(false);
      setShareFeedback(null);
      setShowFinaleConfetti(false);
    }
  }, [open, archive?.year]);

  // Celebratory confetti burst on reaching the final Wrapped share card
  useEffect(() => {
    if (!open || !isLastSlide) return undefined;
    const tConfetti = setTimeout(() => setShowFinaleConfetti(true), 120);
    return () => clearTimeout(tConfetti);
  }, [open, isLastSlide]);

  const goNext = useCallback(() => {
    setIndex(prev => (prev < totalSlides - 1 ? prev + 1 : prev));
  }, [totalSlides]);

  const goPrev = useCallback(() => {
    setIndex(prev => (prev > 0 ? prev - 1 : 0));
  }, []);

  // Auto-advance stories (disabled on final share slide or when paused)
  useEffect(() => {
    if (!open || paused || isLastSlide || totalSlides === 0) return undefined;
    const timer = setTimeout(goNext, AUTO_ADVANCE_MS);
    return () => clearTimeout(timer);
  }, [open, paused, isLastSlide, index, totalSlides, goNext]);

  // Keyboard navigation
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
      else if (e.key === 'ArrowRight' || e.key === ' ') goNext();
      else if (e.key === 'ArrowLeft') goPrev();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, goNext, goPrev]);

  useBackHandler(() => {
    if (!open) return false;
    onClose?.();
    return true;
  }, open);

  const swipeHandlers = useSwipe({
    onSwipeLeft: goNext,
    onSwipeRight: goPrev,
  });

  const handleStageClick = (e) => {
    if (isLastSlide) return;
    if (e.target.closest('button')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(rect.width, 1);
    if (relX < 0.33) goPrev();
    else goNext();
  };

  const handleShare = async (mode) => {
    if (!shareCardRef.current || sharing) return;
    setSharing(true);
    setShareFeedback(null);
    try {
      const dataUrl = await captureElement(shareCardRef.current, { pixelRatio: 2 });
      const filename = `oneup-wrapped-${archive.year}.png`;
      if (mode === 'share' && canShareNatively()) {
        const res = await shareImage(dataUrl, {
          title: `OneUp Wrapped ${archive.year}`,
          text: t('wrapped.shareText', {
            year: archive.year,
            reps: (archive.summary?.globalTotalReps || 0).toLocaleString(),
          }),
        });
        if (res.success) {
          setHasShared();
          setShareFeedback(t('wrapped.sharedSuccess'));
        }
      } else {
        await downloadImage(dataUrl, filename);
        setHasShared();
        setShareFeedback(t('wrapped.downloadedSuccess'));
      }
    } catch {
      setShareFeedback(t('wrapped.shareError'));
    } finally {
      setSharing(false);
    }
  };

  if (!open || !archive) return null;

  const { year, daysInYear = 365, summary = {}, topExercises = [], monthlyActivityTotal = [], bestDay, timeOfDay = {}, wrapped = {} } = archive;
  const nextYear = year + 1;

  const monthNames = t('calendar.months', { returnObjects: true });
  const safeMonths = Array.isArray(monthNames) ? monthNames : [];
  const weekdayNames = t('wrapped.weekdays', { returnObjects: true });
  const safeWeekdays = Array.isArray(weekdayNames) ? weekdayNames : [];

  const formatDate = (dateStr) => {
    if (!dateStr) return '—';
    const [y, m, d] = dateStr.split('-').map(Number);
    if (!y || !m || !d) return dateStr;
    return new Date(y, m - 1, d).toLocaleDateString(i18n.language || undefined, {
      day: 'numeric',
      month: 'long',
    });
  };

  const categoryBars = [
    { id: 'bodyweight', label: t('common.bodyweight'), reps: summary.classicReps || 0, color: '#0ea5e9' },
    { id: 'weights', label: t('common.weights'), reps: summary.weightsReps || 0, color: '#8b5cf6' },
    { id: 'cardio', label: t('common.cardio'), reps: summary.cardioReps || 0, color: '#10b981' },
    { id: 'custom', label: t('workout.custom'), reps: summary.customReps || 0, color: '#f59e0b' },
  ].filter(c => c.reps > 0);
  const maxCatReps = Math.max(...categoryBars.map(c => c.reps), 1);

  const daysPerMonth = Array.from({ length: 12 }, (_, mIdx) => new Date(year, mIdx + 1, 0).getDate());
  const maxMonthVal = Math.max(...monthlyActivityTotal, 1);
  const useRatioBars = !!wrapped.hasFullMonth;
  const peakMonthName = wrapped.bestMonthIdx !== null && wrapped.bestMonthIdx !== undefined
    ? (safeMonths[wrapped.bestMonthIdx] || '')
    : '';

  const archetypeId = wrapped.archetypeId || 'rising_spark';
  const archetypeVis = ARCHETYPE_VISUALS[archetypeId] || ARCHETYPE_VISUALS.rising_spark;
  const ArchetypeIcon = archetypeVis.icon;

  const favSlot = (() => {
    const slots = [
      { id: 'morning', v: timeOfDay.morning || 0 },
      { id: 'afternoon', v: timeOfDay.afternoon || 0 },
      { id: 'evening', v: timeOfDay.evening || 0 },
    ];
    slots.sort((a, b) => b.v - a.v);
    return slots[0].v > 0 ? t(`stats.pieLabels.${slots[0].id}`) : null;
  })();

  const favDayLabel = Number.isInteger(timeOfDay.favoriteWeekday)
    ? safeWeekdays[timeOfDay.favoriteWeekday] || null
    : null;

  const renderSlide = () => {
    switch (currentSlide) {
      case 'intro':
        return (
          <div key="intro" className={styles.slideContent}>
            <div className={styles.kicker}>{t('wrapped.intro.kicker', { year })}</div>
            <div className={styles.bigNumber}>
              <CountUpNumber value={summary.totalDays || 0} />
            </div>
            <h2 className={styles.title}>{t('wrapped.intro.title', { year })}</h2>
            <div className={styles.yearProgressBox}>
              <div className={styles.yearProgressMeta}>
                <span>{summary.totalDays || 0} / {daysInYear}</span>
                <span>{summary.successRate || 0}%</span>
              </div>
              <div className={styles.yearProgressTrack}>
                <div
                  className={styles.yearProgressFill}
                  style={{ width: `${Math.min(100, Math.max(2, summary.successRate || 0))}%` }}
                />
              </div>
            </div>
            <p className={styles.desc}>
              {t('wrapped.intro.subtitle', {
                days: summary.totalDays || 0,
                total: daysInYear,
                rate: summary.successRate || 0,
              })}
            </p>
            {archive.firstActiveDate && (
              <div className={styles.highlightBanner}>
                {t('wrapped.intro.firstDay', { date: formatDate(archive.firstActiveDate) })}
              </div>
            )}
          </div>
        );

      case 'volume':
        return (
          <div key="volume" className={styles.slideContent}>
            <div className={styles.kicker}>{t('wrapped.volume.kicker')}</div>
            <div className={styles.bigNumber}>
              <CountUpNumber value={summary.globalTotalReps || 0} />
            </div>
            <h2 className={styles.title}>{t('wrapped.volume.title')}</h2>
            <p className={styles.desc}>
              {t('wrapped.volume.avgPerDay', { count: (summary.avgRepsPerActiveDay || 0).toLocaleString() })}
            </p>
            {categoryBars.length > 0 && (
              <div className={styles.breakdownList}>
                {categoryBars.map((cat) => (
                  <div key={cat.id} className={styles.breakdownItem}>
                    <div className={styles.breakdownHead}>
                      <span>{cat.label}</span>
                      <span>{cat.reps.toLocaleString()}</span>
                    </div>
                    <div className={styles.barTrack}>
                      <div
                        className={styles.barFill}
                        style={{
                          width: `${Math.max(6, Math.round((cat.reps / maxCatReps) * 100))}%`,
                          background: cat.color,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );

      case 'champion': {
        const mvp = topExercises[0];
        return (
          <div key="champion" className={styles.slideContent}>
            <div className={styles.kicker}>{t('wrapped.champion.kicker')}</div>
            <div
              className={styles.heroOrb}
              style={{
                borderColor: `${mvp.color || '#fbbf24'}88`,
                boxShadow: `0 0 36px ${mvp.color || '#fbbf24'}44`,
              }}
            >
              <DynamicIcon icon={mvp.icon || 'Trophy'} size={44} color={mvp.color || '#fbbf24'} />
            </div>
            <h2 className={styles.title}>{getExerciseLabel(mvp, t)}</h2>
            <p className={styles.desc}>
              {t('wrapped.champion.subtitle', {
                reps: (mvp.totalReps || 0).toLocaleString(),
                days: mvp.daysCompleted || 0,
              })}
            </p>
            {topExercises.length > 1 && (
              <div className={styles.podiumList}>
                {topExercises.slice(0, 3).map((ex, idx) => (
                  <div key={ex.id} className={styles.podiumItem}>
                    <div className={styles.podiumLeft}>
                      <span className={styles.podiumRank}>#{idx + 1}</span>
                      <DynamicIcon icon={ex.icon || 'Dumbbell'} size={18} color={ex.color || '#fbbf24'} />
                      <span className={styles.podiumName}>{getExerciseLabel(ex, t)}</span>
                    </div>
                    <span className={styles.podiumVal}>{(ex.totalReps || 0).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      }

      case 'records':
        return (
          <div key="records" className={styles.slideContent}>
            <div className={styles.kicker}>{t('wrapped.records.kicker')}</div>
            <h2 className={styles.title}>{t('wrapped.records.title')}</h2>
            <div className={styles.statGrid}>
              <div className={styles.statTile}>
                <Flame size={22} color="#f97316" />
                <span className={styles.statTileVal}>{summary.maxStreak || 0}</span>
                <span className={styles.statTileLbl}>{t('wrapped.records.maxStreak')}</span>
              </div>
              <div className={styles.statTile}>
                <Trophy size={22} color="#fbbf24" />
                <span className={styles.statTileVal}>{summary.perfectDays || 0}</span>
                <span className={styles.statTileLbl}>{t('wrapped.records.perfectDays')}</span>
              </div>
            </div>
            {bestDay && bestDay.reps > 0 && (
              <div className={styles.highlightBanner}>
                {t('wrapped.records.bestDay', {
                  date: formatDate(bestDay.date),
                  reps: bestDay.reps.toLocaleString(),
                })}
              </div>
            )}
          </div>
        );

      case 'rhythm':
        return (
          <div key="rhythm" className={styles.slideContent}>
            <div className={styles.kicker}>{t('wrapped.rhythm.kicker', { year })}</div>
            <h2 className={styles.title}>
              {peakMonthName
                ? t('wrapped.rhythm.peakTitle', { month: peakMonthName })
                : t('wrapped.rhythm.fallbackTitle')}
            </h2>
            <div className={styles.monthBars} aria-hidden="true">
              {Array.from({ length: 12 }, (_, mIdx) => {
                const val = monthlyActivityTotal[mIdx] || 0;
                const pct = useRatioBars
                  ? Math.max(4, Math.min(100, Math.round((val / daysPerMonth[mIdx]) * 100)))
                  : Math.max(4, Math.round((val / maxMonthVal) * 100));
                const isPeak = mIdx === wrapped.bestMonthIdx && val > 0;
                const label = (safeMonths[mIdx] || String(mIdx + 1)).slice(0, 3);
                return (
                  <div key={mIdx} className={styles.monthCol}>
                    <span className={`${styles.monthVal} ${isPeak ? styles.monthValPeak : ''}`}>
                      {val > 0 ? val : ''}
                    </span>
                    <div className={styles.monthBarTrack}>
                      <div
                        className={`${styles.monthBar} ${isPeak ? styles.monthBarPeak : ''}`}
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                    <span className={styles.monthLbl}>{label}</span>
                  </div>
                );
              })}
            </div>
            {peakMonthName && wrapped.bestMonthDays > 0 && (
              <p className={styles.desc}>
                {t('wrapped.rhythm.peakDesc', { month: peakMonthName, days: wrapped.bestMonthDays })}
              </p>
            )}
          </div>
        );

      case 'levels':
        return (
          <div key="levels" className={styles.slideContent}>
            <div className={styles.kicker}>{t('wrapped.levels.kicker')}</div>
            <LevelEmblem level={10} size={74} />
            <div className={styles.bigNumber}>
              <CountUpNumber value={summary.totalLevels || 0} />
            </div>
            <h2 className={styles.title}>{t('wrapped.levels.title')}</h2>
            <p className={styles.desc}>
              {t('wrapped.levels.subtitle', { perfect: summary.perfectLevelEntries || 0 })}
            </p>
          </div>
        );

      case 'cardio':
        return (
          <div key="cardio" className={styles.slideContent}>
            <div className={styles.kicker}>{t('wrapped.cardio.kicker')}</div>
            <h2 className={styles.title}>{t('wrapped.cardio.title')}</h2>
            <div className={styles.statGrid}>
              {(summary.cardioKm || 0) > 0 && (
                <div className={styles.statTile}>
                  <Footprints size={22} color="#10b981" />
                  <span className={styles.statTileVal}>{summary.cardioKm} km</span>
                  <span className={styles.statTileLbl}>
                    {t('wrapped.cardio.sessions', { count: summary.cardioSessionsCount || 0 })}
                  </span>
                </div>
              )}
              {wrapped.heaviestLift && (
                <div className={styles.statTile}>
                  <Dumbbell size={22} color="#a78bfa" />
                  <span className={styles.statTileVal}>{wrapped.heaviestLift.weight} kg</span>
                  <span className={styles.statTileLbl}>{t('wrapped.cardio.heaviestLift')}</span>
                </div>
              )}
            </div>
          </div>
        );

      case 'archetype':
        return (
          <div key="archetype" className={styles.slideContent}>
            <div className={styles.kicker}>{t('wrapped.archetype.label')}</div>
            <div
              className={styles.heroOrb}
              style={{
                borderColor: `${archetypeVis.color}88`,
                boxShadow: `0 0 38px ${archetypeVis.color}44`,
              }}
            >
              <ArchetypeIcon size={44} color={archetypeVis.color} />
            </div>
            <h2 className={styles.title}>{t(`wrapped.archetypes.${archetypeId}.title`)}</h2>
            <p className={styles.desc}>{t(`wrapped.archetypes.${archetypeId}.desc`)}</p>
            {(favSlot || favDayLabel) && (
              <div className={styles.highlightBanner}>
                {[
                  favSlot ? t('wrapped.archetype.favSlot', { slot: favSlot }) : null,
                  favDayLabel ? t('wrapped.archetype.favDay', { day: favDayLabel }) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            )}
          </div>
        );

      case 'share':
      default:
        return (
          <div key="share" className={styles.slideContent}>
            <WrappedShareCard cardRef={shareCardRef} archive={archive} userName={userName} />
            <div className={styles.shareActions}>
              <div className={styles.shareRow}>
                <button
                  type="button"
                  className={styles.actionBtn}
                  onClick={() => handleShare('share')}
                  disabled={sharing}
                >
                  {sharing ? <Loader2 size={16} /> : <Share2 size={16} />}
                  <span>{t('common.share')}</span>
                </button>
                <button
                  type="button"
                  className={styles.actionBtn}
                  onClick={() => handleShare('download')}
                  disabled={sharing}
                >
                  <Download size={16} />
                  <span>{t('wrapped.saveImage')}</span>
                </button>
              </div>
              {shareFeedback && <div className={styles.desc}>{shareFeedback}</div>}
              <button type="button" className={styles.ctaGold} onClick={onClose}>
                <Rocket size={18} />
                <span>{t('wrapped.letsGoNextYear', { year: nextYear })}</span>
              </button>
            </div>
          </div>
        );
    }
  };

  const overlay = (
    <div
      className={`${styles.overlay} ${BG_BY_SLIDE[currentSlide] || styles.bgGold}`}
      style={{ zIndex: Z_INDEX.WRAPPED }}
      role="dialog"
      aria-modal="true"
      aria-label={`OneUp Wrapped ${year}`}
      onPointerDown={() => setPaused(true)}
      onPointerUp={() => setPaused(false)}
      onPointerCancel={() => setPaused(false)}
      {...swipeHandlers}
    >
      <CSSConfetti
        active={showFinaleConfetti}
        colors={['#fbbf24', '#f59e0b', '#fef08a', '#8b5cf6', '#0ea5e9', '#ec4899']}
        onDone={() => setShowFinaleConfetti(false)}
        reducedParticles={lowPerformance}
      />
      <div className={styles.topBar}>
        <div className={styles.progressRow} aria-hidden="true">
          {slides.map((id, i) => (
            <div key={id} className={styles.progressTrack}>
              <div
                key={`${id}-${i === index ? 'active' : 'static'}`}
                className={[
                  styles.progressFill,
                  (i < index || (i === index && isLastSlide)) ? styles.progressDone : '',
                  i === index && !isLastSlide ? styles.progressActive : '',
                  paused ? styles.progressPaused : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              />
            </div>
          ))}
        </div>

        <div className={styles.headerRow}>
          <div className={styles.brandPill}>
            <Sparkles size={14} color="#fbbf24" />
            <span>OneUp Wrapped {year}</span>
          </div>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <X size={18} />
          </button>
        </div>
      </div>

      <div className={styles.slideHost} onClick={handleStageClick}>
        {renderSlide()}
      </div>

      <div className={styles.navFooter}>
        <button
          type="button"
          className={styles.navBtn}
          onClick={goPrev}
          disabled={index === 0}
          aria-label={t('onboarding.back')}
        >
          <ChevronLeft size={16} />
          <span>{t('onboarding.back')}</span>
        </button>

        <span className={styles.slideCounter}>
          {index + 1} / {totalSlides}
        </span>

        {!isLastSlide ? (
          <button
            type="button"
            className={styles.navBtn}
            onClick={goNext}
            aria-label={t('common.next')}
          >
            <span>{t('common.next')}</span>
            <ChevronRight size={16} />
          </button>
        ) : (
          <button type="button" className={styles.navBtn} onClick={onClose}>
            <span>{t('common.close')}</span>
          </button>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(overlay, document.body) : overlay;
}
