import React, { useState, useCallback, useRef, useDeferredValue, useMemo, Suspense, lazy } from 'react';
import { Award, Sparkles, History } from '@utils/icons';
import { Button, ModalHeader, ModalContainer } from '@components/ui';
import { SegmentedControl } from '@components/ui/SegmentedControl';
import { useTranslation } from 'react-i18next';
import { computeAllStats } from '@hooks/useComputedStats';
import { useExerciseConfig } from '@hooks/useExerciseConfig';
import { canAccessFeature, FEATURES } from '@utils/entitlements';
import { BADGE_DEFINITIONS } from '@config/badgeDefinitions';
import { useBackHandler } from '@hooks/useBackHandler';
import { getSessionHistory, removeSession } from '@features/share/services/sessionHistoryService';
import { getExerciseLabel } from '@utils/exerciseLabel';
import { SharePanel } from '@features/share/components/SharePanel';
import { useProgressStore } from '@store/useProgressStore';
import { useSettingsStore } from '@store/useSettingsStore';
import { useComputedStatsFromStore } from '@hooks/useComputedStatsFromStore';
import { useAuth } from '@contexts/AuthContext';
import { useSubscription } from '@contexts/SubscriptionContext';
import { useSwipe } from '@hooks/useSwipe';
import { useExercises } from '@contexts/ExercisesContext';
import { useCardio } from '@features/cardio/useCardio';
import { CATEGORIES, buildFullCategoryOrder, buildFullCategoryColors, isUserCategory } from '@config/categories';
import { getArchivedYears, getDayOfYear, getYearFromDateStr } from '@shared/yearArchive.js';
import { hasRawCompletionsForYear, hydrateStatsFromArchive } from '@features/newYear';
import { StatsFilters } from './components/StatsFilters';
import { StatsOverviewCards } from './components/StatsOverviewCards';
import { StatsHighlights } from './components/StatsHighlights';
import { MonthlyActivityChart } from './components/MonthlyActivityChart';
import { ExerciseBreakdown } from './components/ExerciseBreakdown';
import { SessionHistoryList } from './components/SessionHistoryList';
import { AchievementsShowcase } from './components/AchievementsShowcase';

// Lazy load Recharts components
const RadarChartPanel = lazy(() => import('./components/RadarChartPanel'));
const ConsistencyPieChart = lazy(() => import('./components/ConsistencyPieChart'));
const DailyRepsChart = lazy(() => import('./components/DailyRepsChart'));
const WeightEvolutionChart = lazy(() => import('./components/WeightEvolutionChart'));
const LevelEvolutionChart = lazy(() => import('./components/LevelEvolutionChart'));
const CardioStatsPanel = lazy(() => import('@features/cardio/CardioStatsPanel').then(m => ({ default: m.CardioStatsPanel })));
const SessionDetailModal = lazy(() => import('@features/share/components/SessionDetailModal').then(m => ({ default: m.SessionDetailModal })));
const WrappedOverlay = lazy(() => import('@features/newYear/components/WrappedOverlay').then(m => ({ default: m.WrappedOverlay })));

export function Stats({ initialCategory, onClose, onOpenAchievements, onOpenStore }) {

    // ── Store consumption ──
    const auth = useAuth();
    const completions = useProgressStore(s => s.completions);
    const startDate = useProgressStore(s => s.startDate);
    const yearArchives = useProgressStore(s => s.yearArchives);
    const getDayNumber = useProgressStore(s => s.getDayNumber);
    const settings = useSettingsStore(s => s.settings);
    const globalStats = useComputedStatsFromStore();
    const { isPro, hadPro } = useSubscription();
    // For stats viewing, previously having pro is enough
    const hasProAccess = isPro || hadPro;
    const { exercisesByCategory: exercisesList, customCategories, exercisesByUserCategory } = useExercises();
    const fullCategoryOrder = buildFullCategoryOrder(customCategories);
    const fullCategoryColors = buildFullCategoryColors(customCategories);
    const { getConfig } = useExerciseConfig();
    const { t } = useTranslation();

    const currentSeasonYear = getYearFromDateStr(startDate) || new Date().getFullYear();
    const archivedYears = useMemo(() => getArchivedYears(yearArchives), [yearArchives]);
    const availableYears = useMemo(
        () => [currentSeasonYear, ...archivedYears.filter(y => y !== currentSeasonYear)],
        [currentSeasonYear, archivedYears]
    );

    const [selectedYear, setSelectedYear] = useState(currentSeasonYear);
    const [wrappedArchiveToShow, setWrappedArchiveToShow] = useState(null);
    const isViewingArchive = selectedYear !== currentSeasonYear;
    const activeArchive = yearArchives?.[String(selectedYear)] || null;
    const latestArchiveYear = archivedYears[0] || null;
    const latestArchive = latestArchiveYear ? yearArchives?.[String(latestArchiveYear)] : null;

    const [activeTab, setActiveTab] = useState('overview');
    const [selectedSession, setSelectedSession] = useState(null);
    const [activeCategories, setActiveCategories] = useState(() => {
        if (initialCategory === 'global') return ['standard', 'weights', 'custom'];
        if (initialCategory === 'cardio') return ['cardio'];
        if (isUserCategory(initialCategory)) return [initialCategory];
        return [initialCategory || 'standard'];
    });
    const [showFilters, setShowFilters] = useState(false);
    const isClosingRef = useRef(false);

    // Deferred copy of the selected categories: the filter chips toggle
    // instantly (urgent state), while the heavy stats recompute below reads
    // this deferred value so it never blocks the toggle interaction.
    const deferredCategories = useDeferredValue(activeCategories);
    // useDeferredValue returns the previous (stale) reference while a recompute
    // is pending, so this is true exactly while the stats are catching up.
    const statsPending = activeCategories !== deferredCategories;

    const hasCardio = activeCategories.includes('cardio');
    const onlyCardio = hasCardio && activeCategories.length === 1;
    const cardioData = useCardio();
    const yearCardioSessions = useMemo(() => {
        const prefix = `${selectedYear}-`;
        return (cardioData.allSessions || []).filter(s => {
            const d = s.date || (s.startTime ? new Date(s.startTime).toISOString().slice(0, 10) : '');
            return d.startsWith(prefix);
        });
    }, [cardioData.allSessions, selectedYear]);
    let cardioKm = null;
    if (onlyCardio) {
        if (yearCardioSessions.length > 0) {
            cardioKm = yearCardioSessions.reduce((sum, s) => sum + (s.distance || 0), 0) / 1000;
        } else {
            cardioKm = isViewingArchive ? (activeArchive?.summary?.cardioKm || 0) : 0;
        }
    }
    let cardioSessionsCount = yearCardioSessions.length;
    if (cardioSessionsCount === 0 && isViewingArchive) {
        cardioSessionsCount = activeArchive?.summary?.cardioSessionsCount || 0;
    }

    const handleClose = useCallback(() => {
        if (isClosingRef.current) return;
        isClosingRef.current = true;
        onClose();
    }, [onClose]);

    // Touch gesture handlers for mobile swipe category switching
    const { handleTouchStart, handleTouchEnd } = useSwipe({
        onSwipeLeft: () => {
            const tabs = ['overview', 'charts', 'details'];
            const currentIndex = tabs.indexOf(activeTab);
            if (currentIndex < tabs.length - 1) {
                setActiveTab(tabs[currentIndex + 1]);
            }
        },
        onSwipeRight: () => {
            const tabs = ['overview', 'charts', 'details'];
            const currentIndex = tabs.indexOf(activeTab);
            if (currentIndex > 0) {
                setActiveTab(tabs[currentIndex - 1]);
            }
        }
    });

    // Handle back button
    useBackHandler(() => {
        if (wrappedArchiveToShow) {
            setWrappedArchiveToShow(null);
            return true;
        }
        if (selectedSession) {
            setSelectedSession(null);
            return true;
        }
        if (showFilters) {
            setShowFilters(false);
            return true;
        }
        handleClose();
        return true;
    }, true);

    const exercises = React.useMemo(() => {
        let list = [];
        if (deferredCategories.includes('standard')) list.push(...(exercisesList.standard || []).map(e => ({ ...e, categoryId: CATEGORIES.BODYWEIGHT })));
        if (deferredCategories.includes('weights')) list.push(...(exercisesList.weights || []).map(e => ({ ...e, categoryId: CATEGORIES.WEIGHTS })));
        if (deferredCategories.includes('custom')) list.push(...(exercisesList.custom || []).map(e => ({ ...e, categoryId: CATEGORIES.CUSTOM })));
        if (deferredCategories.includes('cardio')) list.push(...(exercisesList.cardio || []).map(e => ({ ...e, categoryId: CATEGORIES.CARDIO })));
        // User-created categories
        customCategories.forEach(cat => {
            if (deferredCategories.includes(cat.id)) {
                list.push(...(exercisesByUserCategory[cat.id] || []).map(e => ({ ...e, categoryId: cat.id })));
            }
        });
        return list;
    }, [deferredCategories, exercisesList, customCategories, exercisesByUserCategory]);

    const userStartDate = useProgressStore(s => s.userStartDate);
    const frozenDays = useProgressStore(s => s.frozenDays);

    const computedStats = React.useMemo(() => {
        if (!isViewingArchive && canAccessFeature(FEATURES.MERGED_STATS, { isPro: hasProAccess }) && deferredCategories.length === 4) {
            return globalStats;
        }
        if (isViewingArchive && activeArchive && !hasRawCompletionsForYear(completions, selectedYear)) {
            return hydrateStatsFromArchive(activeArchive, exercises);
        }
        const dayNumFn = isViewingArchive ? getDayOfYear : getDayNumber;
        return computeAllStats(
            completions,
            settings,
            dayNumFn,
            exercises,
            false,
            {},
            getConfig,
            isViewingArchive ? (activeArchive?.userStartDate || `${selectedYear}-01-01`) : userStartDate,
            frozenDays,
            null,
            { seasonYear: selectedYear, isArchiveView: isViewingArchive, yearArchives }
        );
    }, [
        isViewingArchive, activeArchive, selectedYear, deferredCategories, completions, settings,
        getDayNumber, exercises, globalStats, hasProAccess, getConfig, userStartDate, frozenDays, yearArchives
    ]);

    const yearScopedCompletions = useMemo(() => {
        const prefix = `${selectedYear}-`;
        const filtered = {};
        for (const [dateStr, val] of Object.entries(completions || {})) {
            if (dateStr.startsWith(prefix)) filtered[dateStr] = val;
        }
        return filtered;
    }, [completions, selectedYear]);

    // All values come from computedStats
    const {
        totalDays, maxStreak, displayStreak, streakActive, successRate,
        perfectDays, totalExerciseCompletions, globalTotalReps,
        exerciseStats, radarData, champion,
        monthlyActivityByExercise, monthlyActivityTotal,
        pieData, trackedCount,
        bestDayDate, bestDayReps, bestDayExReps,
        dailyRepsData
    } = computedStats;

    const exercisesMapForStats = React.useMemo(() => {
        const map = {};
        exercises.forEach(e => { map[e.id] = e; });
        return map;
    }, [exercises]);

    const enrichedExerciseStats = React.useMemo(() => {
        return exerciseStats.map(ex => {
            const found = exercisesMapForStats[ex.id];
            return { ...ex, categoryId: found?.categoryId || ex.categoryId };
        }).filter(ex => ex.categoryId); // Only keep exercises that are in the active categories
    }, [exerciseStats, exercisesMapForStats]);

    const activeData = pieData.filter(d => d.value > 0).map(d => ({
        ...d,
        name: t('stats.pieLabels.' + d.id)
    }));
    const translatedRadarData = radarData.map(d => {
        const ex = exercisesMapForStats[d.exId];
        return {
            ...d,
            subject: getExerciseLabel(ex, t)
        };
    });

    const [sessionHistory, setSessionHistory] = useState(() => getSessionHistory());

    const handleDeleteSession = useCallback((sessionId) => {
        const updated = removeSession(sessionId);
        setSessionHistory(updated);
    }, []);

    const handleSessionNameChange = useCallback((sessionId, newName) => {
        setSessionHistory(prev => prev.map(s => s.id === sessionId ? { ...s, name: newName } : s));
    }, []);

    // Share button reused at the bottom of every tab (consistent spacing).
    const shareBlock = (
        <SharePanel
            sessionData={{ date: new Date().toISOString(), exercises: [], duration: 0, name: t('stats.title') }}
            stats={globalStats}
            variant="stats"
            mode="global"
            activeCategories={activeCategories}
        />
    );

    const achievementsButton = (
        <Button
            variant="ghost"
            onClick={onOpenAchievements}
            style={{
                background: 'linear-gradient(135deg, rgba(251,191,36,0.2), rgba(251,191,36,0.1))',
                border: '1px solid rgba(251,191,36,0.3)', borderRadius: '12px',
                padding: '8px 12px', display: 'flex', alignItems: 'center',
                gap: '8px', color: '#fbbf24', cursor: 'pointer',
                minHeight: 'var(--touch-min)'
            }}
        >
            <Award size={18} />
            <span style={{ fontSize: '0.8rem', fontWeight: '700' }}>
                {globalStats.badgeCount}/{BADGE_DEFINITIONS.length}
            </span>
        </Button>
    );

    return (
        <>
        <ModalContainer open={true} onClose={onClose} ambientGlow onTouchStart={handleTouchStart} onTouchEnd={handleTouchEnd}>
                {/* ── Header ──────────────────────────────────────────────── */}
                <ModalHeader title={t('stats.title')} onClose={onClose} actions={achievementsButton} />

                {/* ── Season / Archive Year Selector ─────────────────────── */}
                {availableYears.length > 1 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <SegmentedControl
                            options={availableYears.map((yr) => ({
                                id: String(yr),
                                label: yr === currentSeasonYear ? String(yr) : `${yr} · ${t('stats.archiveLabel')}`,
                                activeBg: yr === currentSeasonYear ? undefined : 'linear-gradient(135deg, #fbbf24, #f59e0b)',
                                activeColor: yr === currentSeasonYear ? undefined : '#0f1120',
                            }))}
                            value={String(selectedYear)}
                            onChange={(val) => setSelectedYear(Number(val))}
                            variant="tabs"
                            style={{ width: '100%' }}
                        />
                    </div>
                )}

                <StatsFilters
                    showFilters={showFilters} setShowFilters={setShowFilters}
                    activeCategories={activeCategories} setActiveCategories={setActiveCategories}
                    fullCategoryOrder={fullCategoryOrder} fullCategoryColors={fullCategoryColors}
                    customCategories={customCategories}
                    hasProAccess={hasProAccess} onOpenStore={onOpenStore}
                />

                {/* ── Section tabs: keep each view short, no endless scroll ── */}
                <div>
                    <SegmentedControl
                        options={[
                            { id: 'overview', label: t('common.overview') },
                            { id: 'charts', label: t('stats.tabCharts') },
                            { id: 'details', label: t('stats.tabDetails') },
                        ]}
                        value={activeTab}
                        onChange={setActiveTab}
                        variant="tabs"
                        style={{ width: '100%' }}
                    />
                </div>

                {/* ── Tab: Overview ─────────────────────────────────────── */}
                {activeTab === 'overview' && (
                    <div className="section-stack">
                        {(isViewingArchive ? activeArchive : latestArchive) && (
                            <button
                                type="button"
                                onClick={() => setWrappedArchiveToShow(isViewingArchive ? activeArchive : latestArchive)}
                                style={{
                                    width: '100%',
                                    padding: '12px 16px',
                                    borderRadius: 'var(--radius-lg)',
                                    border: '1px solid rgba(251, 191, 36, 0.42)',
                                    background: 'linear-gradient(135deg, rgba(251, 191, 36, 0.2), rgba(245, 158, 11, 0.08))',
                                    color: '#fef08a',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: '10px',
                                    cursor: 'pointer',
                                    textAlign: 'left',
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                                    {isViewingArchive ? <History size={18} color="#fbbf24" /> : <Sparkles size={18} color="#fbbf24" />}
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                        <span style={{ fontSize: '0.88rem', fontWeight: '800', color: '#fff' }}>
                                            {t('stats.replayWrappedTitle', { year: isViewingArchive ? selectedYear : latestArchiveYear })}
                                        </span>
                                        <span style={{ fontSize: '0.72rem', color: 'rgba(254, 240, 138, 0.85)' }}>
                                            {t('stats.replayWrappedSub')}
                                        </span>
                                    </div>
                                </div>
                                <Sparkles size={16} color="#fbbf24" style={{ flexShrink: 0 }} />
                            </button>
                        )}

                        {!isViewingArchive && <AchievementsShowcase stats={globalStats} onOpen={onOpenAchievements} />}

                        <StatsOverviewCards
                            streakLevel={computedStats.streakLevel}
                            levelStreaks={computedStats.levelStreaks}
                            onlyCardio={onlyCardio} cardioKm={cardioKm} cardioSessionsCount={cardioSessionsCount}
                            globalTotalReps={globalTotalReps} exercisesCount={exercises?.length || 0} totalDays={totalDays}
                            displayStreak={displayStreak} streakActive={streakActive} maxStreak={maxStreak} successRate={successRate}
                            totalExerciseCompletions={totalExerciseCompletions} perfectDays={perfectDays}
                            pending={statsPending}
                        />

                        <StatsHighlights
                            champion={champion}
                            bestDayDate={bestDayDate} bestDayReps={bestDayReps} bestDayExReps={bestDayExReps}
                            exercises={exercises}
                            pending={statsPending}
                        />

                        {shareBlock}

                        {/* ── Motivational footer ───────────────────────── */}
                        <div className="glass slide-up" style={{
                            padding: 'var(--space-4) var(--space-6)',
                            borderRadius: 'var(--radius-lg)', textAlign: 'center',
                            background: 'linear-gradient(135deg, rgba(14,165,233,0.1), rgba(6,182,212,0.1))'
                        }}>
                            <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                                💪 <strong style={{ color: '#0ea5e9' }}>{t('stats.quote')}</strong>
                            </p>
                            <p style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', marginTop: '2px', opacity: 0.7 }}>
                                {t('stats.quoteSub')}
                            </p>
                        </div>
                    </div>
                )}

                {/* ── Tab: Charts (heavy Recharts only mount on demand) ── */}
                {activeTab === 'charts' && (
                    <div className="section-stack">
                        <Suspense fallback={
                            <div className="glass-premium" style={{
                                padding: 'var(--space-6)', borderRadius: 'var(--radius-lg)',
                                display: 'flex', justifyContent: 'center', alignItems: 'center',
                                height: '200px'
                            }}>
                                <div style={{ color: 'var(--text-secondary)' }}>{t('stats.loadingCharts')}</div>
                            </div>
                        }>
                            <MonthlyActivityChart
                                monthlyActivityTotal={monthlyActivityTotal}
                                monthlyActivityByExercise={monthlyActivityByExercise}
                                exercises={exercises}
                            />
                            <DailyRepsChart
                                dailyRepsData={dailyRepsData}
                                title={t('stats.dailyReps')}
                                t={t}
                            />
                            {activeCategories.includes('weights') && hasProAccess && (
                                <WeightEvolutionChart
                                    title={t('weight.title')}
                                    t={t}
                                    getConfig={getConfig}
                                    completions={yearScopedCompletions}
                                />
                            )}
                            <LevelEvolutionChart
                                weekStartDay={settings.weekStartDay || 'monday'}
                                title={t('stats.levelEvolution')}
                                t={t}
                                completions={yearScopedCompletions}
                                exercises={exercises}
                            />
                            <RadarChartPanel
                                radarData={translatedRadarData}
                                globalTotalReps={globalTotalReps}
                                title={t('stats.muscleBalance')}
                            />
                            <ConsistencyPieChart
                                activeData={activeData}
                                trackedCount={trackedCount}
                                title={t('stats.consistency')}
                                subTitle={t('stats.basedOnManual', { count: trackedCount })}
                                emptyTitle={t('stats.notEnoughData')}
                                emptySub={t('stats.completeForHabits')}
                            />
                            {hasCardio && <CardioStatsPanel />}
                        </Suspense>
                        {shareBlock}
                    </div>
                )}

                {/* ── Tab: Details (per-exercise breakdown + history) ──── */}
                {activeTab === 'details' && (
                    <div className="section-stack">
                        <ExerciseBreakdown
                            enrichedExerciseStats={enrichedExerciseStats}
                            fullCategoryOrder={fullCategoryOrder} fullCategoryColors={fullCategoryColors}
                            customCategories={customCategories}
                            hasCardio={hasCardio} cardioSessions={yearCardioSessions}
                            settings={settings}
                        />

                        {/* ── Session History ──────────────────────────── */}
                        <SessionHistoryList
                            sessionHistory={sessionHistory}
                            onSelectSession={setSelectedSession}
                        />

                        {shareBlock}
                    </div>
                )}
        </ModalContainer>

        {/* ── Session Detail Modal (lazy) ──────────────────────────── */}
        <Suspense fallback={null}>
            {selectedSession && (
                <SessionDetailModal
                    session={selectedSession}
                    onClose={() => setSelectedSession(null)}
                    onDelete={handleDeleteSession}
                    onNameChange={handleSessionNameChange}
                    stats={globalStats}
                    isPro={hasProAccess}
                />
            )}
            {wrappedArchiveToShow && (
                <WrappedOverlay
                    open={true}
                    archive={wrappedArchiveToShow}
                    userName={settings?.leaderboardPseudo || auth?.user?.displayName || ''}
                    onClose={() => setWrappedArchiveToShow(null)}
                />
            )}
        </Suspense>
        </>
    );
}
