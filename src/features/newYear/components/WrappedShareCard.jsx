import React from 'react';
import { useTranslation } from 'react-i18next';
import { Sparkles, Trophy, DynamicIcon } from '@utils/icons';
import { getExerciseLabel } from '@utils/exerciseLabel';
import { APP_URL_DISPLAY } from '@config/app';
import styles from './WrappedShareCard.module.css';

/**
 * Self-contained 9:16-friendly Wrapped recap card designed for clean
 * `html-to-image` PNG capture and social sharing.
 */
export function WrappedShareCard({ cardRef, archive, userName = '' }) {
  const { t } = useTranslation();
  if (!archive) return null;

  const { year, summary = {}, topExercises = [], wrapped = {} } = archive;
  const archetypeId = wrapped.archetypeId || 'rising_spark';

  return (
    <div ref={cardRef} className={styles.card}>
      <div className={styles.header}>
        <div className={styles.brand}>
          <Sparkles size={16} color="#fbbf24" />
          <span className={styles.brandName}>OneUp Wrapped</span>
        </div>
        <span className={styles.yearBadge}>{year}</span>
      </div>

      <div className={styles.heroBlock}>
        <span className={styles.heroLabel}>{t('wrapped.shareCard.totalVolume')}</span>
        <span className={styles.heroValue}>
          {(summary.globalTotalReps || 0).toLocaleString()}
        </span>
      </div>

      <div className={styles.kpiGrid}>
        <div className={styles.kpiCell}>
          <span className={styles.kpiVal}>{summary.totalDays || 0}</span>
          <span className={styles.kpiLbl}>{t('wrapped.shareCard.activeDays')}</span>
        </div>
        <div className={styles.kpiCell}>
          <span className={styles.kpiVal}>{summary.maxStreak || 0}</span>
          <span className={styles.kpiLbl}>{t('wrapped.shareCard.bestStreak')}</span>
        </div>
        <div className={styles.kpiCell}>
          <span className={styles.kpiVal}>{summary.perfectDays || 0}</span>
          <span className={styles.kpiLbl}>{t('wrapped.shareCard.perfectDays')}</span>
        </div>
      </div>

      {topExercises.length > 0 && (
        <div className={styles.topList}>
          {topExercises.slice(0, 3).map((ex, idx) => (
            <div key={ex.id} className={styles.topRow}>
              <div className={styles.topLeft}>
                <span className={styles.topRank}>#{idx + 1}</span>
                <DynamicIcon icon={ex.icon || 'Dumbbell'} size={14} color={ex.color || '#fbbf24'} />
                <span className={styles.topName}>{getExerciseLabel(ex, t)}</span>
              </div>
              <span className={styles.topReps}>{(ex.totalReps || 0).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}

      <div className={styles.archetypeBar}>
        <div className={styles.archetypeMeta}>
          <span className={styles.archetypeTag}>{t('wrapped.archetype.label')}</span>
          <span className={styles.archetypeName}>
            {t(`wrapped.archetypes.${archetypeId}.title`)}
          </span>
        </div>
        <Trophy size={20} color="#fbbf24" />
      </div>

      <div className={styles.footer}>
        <span>{userName || 'OneUp'}</span>
        <span>{APP_URL_DISPLAY || 'OneUp'}</span>
      </div>
    </div>
  );
}
