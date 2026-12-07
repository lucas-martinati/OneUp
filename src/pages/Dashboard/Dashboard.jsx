import React, { useEffect, useLayoutEffect, useState, useMemo, useRef, useCallback, Suspense, lazy } from 'react';
import { useTranslation } from 'react-i18next';
import { CSSConfetti } from '@components/feedback/CSSConfetti';
import { OfflineBanner } from '@components/feedback/OfflineBanner';
import { MigrationBanner } from '@components/feedback/MigrationBanner';
import { GuestCloudBackupBanner } from '@components/feedback/GuestCloudBackupBanner';
import { NotificationManager } from '@components/social/NotificationManager';
import { GuestDataMergeOverlay } from '@components/feedback/GuestDataMergeOverlay';
import { ConfirmDialog } from '@components/ui/ConfirmDialog';
import { DashboardHeader } from './components/DashboardHeader';
import { DashboardNavBar } from './components/DashboardNavBar';
import { ActiveWorkoutIndicator } from './components/ActiveWorkoutIndicator';
import { CategoryNav } from './components/CategoryNav';
import { DashboardEvents, EventHud } from '@features/events';
import { useNewYearRollover } from '@features/newYear';

const NewYearTransition = lazy(() =>
    import('@features/newYear/components/NewYearTransition').then(m => ({ default: m.NewYearTransition }))
);
const WrappedOverlay = lazy(() =>
    import('@features/newYear/components/WrappedOverlay').then(m => ({ default: m.WrappedOverlay }))
);
import { useAchievementToast } from '@hooks/useAchievementToast';
import { CATEGORIES, buildFullCategoryOrder, buildFullCategoryColors, isUserCategory } from '@config/categories';
import { useBackHandler } from '@hooks/useBackHandler';
import { useNewAchievement } from '@hooks/useNewAchievement';
import { useAnnouncement } from '@features/announcements/useAnnouncement';
import { AnnouncementOverlay } from '@features/announcements/AnnouncementOverlay';

import { useDashboardState } from '@hooks/useDashboardState';
import { useDashboardSelection } from '@hooks/useDashboardSelection';
import { CategoryViewSwiper } from './components/CategoryViewSwiper';
import { DashboardModals } from './components/DashboardModals';
import { isPerfectDay } from '@utils/statUtils';
import { EXERCISES as BODYWEIGHT_EXERCISES } from '@config/exercises';
import { WEIGHT_EXERCISES } from '@config/weights';

// Contexts
import { useAuth } from '@contexts/AuthContext';
import { useProgressStore } from '@store/useProgressStore';
import { useSettingsStore } from '@store/useSettingsStore';
import { useCloudSyncStore } from '@store/useCloudSyncStore';
import { useComputedStatsStore } from '@store/useComputedStatsStore';
import { useUIStore } from '@store/useUIStore';
import { useSubscription } from '@contexts/SubscriptionContext';
import { useExercises } from '@contexts/ExercisesContext';
import { useExerciseConfig } from '@hooks/useExerciseConfig';

import { setSoundSettingsGetter } from '@utils/soundManager';
import { setHapticsSettingsGetter } from '@utils/hapticsManager';
import { clearWorkoutSession } from '@utils/workoutSessionStorage';
import { getProgressGoal } from '@shared/exerciseLevels.js';
import { canAccessFeature, FEATURES } from '@utils/entitlements';
import { isAdminEmail } from '@config/admin';

export function Dashboard() {
    const { t } = useTranslation();
    const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);

    const handleDiscardSession = useCallback(() => {
        setShowDiscardConfirm(true);
    }, []);

    const auth = useAuth();
    const isAdmin = isAdminEmail(auth?.user?.email);

    // ── Stores ──
    const getDayNumber = useProgressStore(s => s.getDayNumber);
    const completions = useProgressStore(s => s.completions);
    const startDate = useProgressStore(s => s.startDate);
    const userStartDate = useProgressStore(s => s.userStartDate);
    const getExerciseCount = useProgressStore(s => s.getExerciseCount);
    const loadFromCloud = useProgressStore(s => s.loadFromCloud);
    const syncWithCloud = useProgressStore(s => s.syncWithCloud);
    const hasGuestData = useProgressStore(s => s.hasGuestData);
    const clearAnonymousData = useProgressStore(s => s.clearAnonymousData);
    const mergeWithAnonymousData = useProgressStore(s => s.mergeWithAnonymousData);
    const settings = useSettingsStore(s => s.settings);
    const updateSettings = useSettingsStore(s => s.updateSettings);
    const conflictData = useCloudSyncStore(s => s.conflictData);
    const rawResolveConflict = useCloudSyncStore(s => s.onResolveConflict);
    const computedStats = useComputedStatsStore(s => s.stats);
    const { getConfig } = useExerciseConfig();
    const { isPro } = useSubscription();
    const { customExercises, customExercisesMap, customCategories, exercisesByUserCategory } = useExercises();

    // ── UI store (modals + session UI) ──
    const openModal = useUIStore(s => s.openModal);
    const openAchievements = useUIStore(s => s.openAchievements);
    const closeTopModal = useUIStore(s => s.closeTopModal);
    const anyModalOpen = useUIStore(s => s.modalStack.length > 0);
    const sessionInProgress = useUIStore(s => s.sessionInProgress);
    const setSessionInProgress = useUIStore(s => s.setSessionInProgress);
    const openSession = useUIStore(s => s.openSession);

    const confirmDiscard = useCallback(() => {
        clearWorkoutSession();
        setSessionInProgress(false);
        setShowDiscardConfirm(false);
    }, [setSessionInProgress]);

    const onResolveConflict = useCallback((action) => rawResolveConflict(action, {
      loadFromCloud, syncWithCloud, hasGuestData, clearAnonymousData, mergeWithAnonymousData, updateSettings,
    }), [rawResolveConflict, loadFromCloud, syncWithCloud, hasGuestData, clearAnonymousData, mergeWithAnonymousData, updateSettings]);

    const { showAnnouncement, announcement, dismissAnnouncement, confirmAnnouncement } = useAnnouncement();

    // ── Slides State ──
    const fullCategoryOrder = useMemo(() => buildFullCategoryOrder(customCategories), [customCategories]);
    const fullCategoryColors = useMemo(() => buildFullCategoryColors(customCategories), [customCategories]);
    const defaultSlide = fullCategoryOrder.indexOf(CATEGORIES.BODYWEIGHT);
    const [activeSlide, setActiveSlide] = useState(defaultSlide);
    const [swiperTouched, setSwiperTouched] = useState(false);
    const initialScrollDoneRef = useRef(false);
    const enableSwiperNeighbors = useCallback(() => {
        setSwiperTouched(prev => (prev ? prev : true));
    }, []);
    const renderedSlides = useMemo(() => {
        const set = new Set();
        set.add(activeSlide);
        // Defer mounting off-screen neighbor slides (especially Cardio + Leaflet map
        // and secondary CategoryProgressView blobs) until the user first interacts
        // with the vertical swiper or switches slides.
        if (swiperTouched || activeSlide !== defaultSlide) {
            if (activeSlide > 0) set.add(activeSlide - 1);
            if (activeSlide < fullCategoryOrder.length - 1) set.add(activeSlide + 1);
        }
        return set;
    }, [activeSlide, defaultSlide, fullCategoryOrder.length, swiperTouched]);
    const scrollContainerRef = useRef(null);
    const handleIntersection = useCallback((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                const slideIndex = parseInt(entry.target.getAttribute('data-slide-index'), 10);
                if (!isNaN(slideIndex)) {
                    setActiveSlide(slideIndex);
                }
            }
        });
    }, []);

    // Use IntersectionObserver to track the active slide (more performant than onScroll)
    useEffect(() => {
        const container = scrollContainerRef.current;
        if (!container) return;

        const observer = new IntersectionObserver(handleIntersection, {
            root: container,
            threshold: 0.5
        });

        const observeChildren = () => {
            Array.from(container.children).forEach(child => {
                if (child.classList.contains('dashboard-slide-container')) {
                    observer.observe(child);
                }
            });
        };

        observeChildren();
        return () => observer.disconnect();
    }, [fullCategoryOrder, renderedSlides, handleIntersection]);

    // Scroll to default slide (bodyweight) on mount.
    // useLayoutEffect fires synchronously before the browser paints, so the
    // user never sees the scroll from index 0 (Cardio) to the default slide.
    useLayoutEffect(() => {
        const el = scrollContainerRef.current;
        if (el) {
            const targetChild = el.querySelector(`[data-slide-index="${defaultSlide}"]`) || el.children[defaultSlide];
            if (targetChild && typeof targetChild.offsetTop === 'number') {
                el.scrollTo({ top: targetChild.offsetTop, behavior: 'instant' });
            } else {
                el.scrollTo({ top: el.clientHeight * defaultSlide, behavior: 'instant' });
            }
        }
        const raf = requestAnimationFrame(() => {
            initialScrollDoneRef.current = true;
        });
        return () => cancelAnimationFrame(raf);
    }, [defaultSlide]);

    const isCatAccessible = (catKey) => {
        if (catKey === CATEGORIES.WEIGHTS) return canAccessFeature(FEATURES.WEIGHTS, { isPro });
        if (catKey === CATEGORIES.CUSTOM) return canAccessFeature(FEATURES.CUSTOM_EXERCISES, { isPro });
        if (isUserCategory(catKey)) return canAccessFeature(FEATURES.CUSTOM_CATEGORIES, { isPro });
        return true;
    };

    const requestedCatKey = fullCategoryOrder[activeSlide];
    const effectiveSlide = isCatAccessible(requestedCatKey) ? activeSlide : defaultSlide;
    const currentCatKey = fullCategoryOrder[effectiveSlide];

    // ── Extracted Hooks ──
    const {
        today, isCounterTransitioning, prevDayNumber, showDayConfetti, setShowDayConfetti
    } = useDashboardState();

    const {
        ceremony: newYearCeremony,
        wrappedArchive,
        handleOpenWrappedFromCeremony,
        handleCloseCeremony,
        handleCloseWrapped,
    } = useNewYearRollover(today);

    const {
        classicSelected, weightsSelected, customSelected, userCatSelected,
        globalSelectedId, selectedExercise, handleSelectExercise
    } = useDashboardSelection(currentCatKey, customExercises, customExercisesMap, exercisesByUserCategory);

    useEffect(() => {
        setSoundSettingsGetter(() => settings);
        setHapticsSettingsGetter(() => settings);
    }, [settings]);

    const { showAchievement, AchievementToast: AchievementToastComponent } = useAchievementToast((badgeId) => {
        openModal('stats');
        setTimeout(() => openAchievements(badgeId), 100);
    });

    const { achievement: detectedAchievement, clearAchievement } = useNewAchievement(computedStats, t);
    useEffect(() => {
        if (detectedAchievement?.id) {
            showAchievement(detectedAchievement.id);
            clearAchievement();
        }
    }, [detectedAchievement, showAchievement, clearAchievement]);

    const dayNumber = useMemo(() => (startDate ? getDayNumber(today) : 0), [getDayNumber, today, startDate]);

    const defaultCustomExercises = useMemo(
        () => customExercises.filter(ex => !ex.categoryId || ex.categoryId === 'custom'),
        [customExercises]
    );

    const currentCategoryExercises = useMemo(() => {
        if (currentCatKey === CATEGORIES.BODYWEIGHT) return BODYWEIGHT_EXERCISES;
        if (currentCatKey === CATEGORIES.WEIGHTS) return WEIGHT_EXERCISES;
        if (currentCatKey === CATEGORIES.CUSTOM) return defaultCustomExercises;
        if (isUserCategory(currentCatKey)) return exercisesByUserCategory[currentCatKey] || [];
        return [];
    }, [currentCatKey, defaultCustomExercises, exercisesByUserCategory]);

    const isDayPerfect = useMemo(
        () => isPerfectDay(completions[today], currentCategoryExercises),
        [completions, today, currentCategoryExercises]
    );

    const isExerciseDone = completions[today]?.[globalSelectedId]?.isCompleted || false;
    const currentCount = getExerciseCount(today, globalSelectedId);
    const dailyGoal = getProgressGoal(selectedExercise, dayNumber, completions[today]?.[globalSelectedId]);

    // For Cardio slide, compute total from running and cycling stats, else use computedStats
    const totalReps = currentCatKey === CATEGORIES.CARDIO
        ? ((computedStats.exerciseReps?.['running'] || 0) + (computedStats.exerciseReps?.['cycling'] || 0))
        : (computedStats.exerciseReps?.[globalSelectedId] || 0);

    const effectiveStart = userStartDate || startDate;
    const isFuture = today < effectiveStart;

    useBackHandler(closeTopModal, anyModalOpen);

    useEffect(() => {
        const root = document.documentElement;
        let occludeTimer = null;
        if (anyModalOpen) {
            document.body.style.overflow = 'hidden';
            document.body.style.touchAction = 'none';
            root.style.overflow = 'hidden';
            root.setAttribute('data-modal-open', 'true');
            // Wait for the 90ms modal-overlay fade-in to become fully opaque
            // before hiding the Dashboard from WebView paint/compositing.
            occludeTimer = setTimeout(() => {
                root.setAttribute('data-modal-occluded', 'true');
            }, 130);
        } else {
            document.body.style.overflow = '';
            document.body.style.touchAction = '';
            root.style.overflow = '';
            root.removeAttribute('data-modal-open');
            root.removeAttribute('data-modal-occluded');
        }
        return () => {
            clearTimeout(occludeTimer);
            document.body.style.overflow = '';
            document.body.style.touchAction = '';
            root.style.overflow = '';
            root.removeAttribute('data-modal-open');
            root.removeAttribute('data-modal-occluded');
        };
    }, [anyModalOpen]);

    return (
        <>
            <GuestDataMergeOverlay conflictData={conflictData} onResolveConflict={onResolveConflict} />
            {showAnnouncement && <AnnouncementOverlay announcement={announcement} onDismiss={dismissAnnouncement} onConfirm={confirmAnnouncement} />}
            <NotificationManager />
            <CSSConfetti
                active={showDayConfetti}
                colors={['#6d28d9', '#8b5cf6', '#0ea5e9', '#f093fb', '#fbbf24', '#10b981']}
                onDone={() => setShowDayConfetti(false)}
                reducedParticles={settings?.performanceMode === 'low'}
            />
            {AchievementToastComponent}
            <DashboardEvents
                dayNumber={dayNumber}
                today={today}
                getExerciseCount={getExerciseCount}
                getConfig={getConfig}
                completions={completions}
            />

            <div className="flex-col full-height fade-in gap-responsive dashboard-wrapper">
                <MigrationBanner />
                <OfflineBanner />
                <GuestCloudBackupBanner displayStreak={computedStats.displayStreak} totalReps={totalReps} />


                <DashboardHeader
                    isAdmin={isAdmin}
                    streakActive={computedStats.streakActive}
                    streakFrozen={computedStats.streakFrozen}
                    displayStreak={computedStats.displayStreak}
                    streakLevel={computedStats.streakLevel}
                    levelStreaks={computedStats.levelStreaks}
                    selectedExercise={selectedExercise}
                    totalReps={totalReps}
                    dayNumber={dayNumber}
                    prevDayNumber={prevDayNumber}
                    isCounterTransitioning={isCounterTransitioning}
                    isDayPerfect={isDayPerfect}
                    isFuture={isFuture}
                    effectiveStart={effectiveStart}
                    currentCatKey={currentCatKey}
                />

                {sessionInProgress && (
                    <ActiveWorkoutIndicator
                        anyModalOpen={anyModalOpen}
                        onResume={() => openSession('running')}
                        onDiscard={handleDiscardSession}
                    />
                )}

                {/* HUD d'événement intégré (thermomètre / constellation), masqué en douceur
                    quand une modale est ouverte — l'ExercisePanel affiche le sien. */}
                <EventHud hidden={anyModalOpen} />

                <main
                    className="flex-1 flex-col pos-relative dashboard-main"
                    onPointerDown={enableSwiperNeighbors}
                    onTouchStart={enableSwiperNeighbors}
                    onWheel={enableSwiperNeighbors}
                >
                    <div
                        ref={scrollContainerRef}
                        className="no-scrollbar"
                        onScroll={() => {
                            if (initialScrollDoneRef.current) enableSwiperNeighbors();
                        }}
                        style={{
                            flex: 1, overflowY: anyModalOpen ? 'hidden' : 'auto', overflowX: 'hidden',
                            scrollSnapType: 'y mandatory',
                            display: 'flex', flexDirection: 'column', width: '100%',
                            scrollbarWidth: 'none', msOverflowStyle: 'none',
                            WebkitMaskImage: 'linear-gradient(to bottom, transparent 0px, black 12px, black calc(100% - 12px), transparent 100%)',
                            maskImage: 'linear-gradient(to bottom, transparent 0px, black 12px, black calc(100% - 12px), transparent 100%)'
                        }}
                    >
                        <CategoryViewSwiper
                            fullCategoryOrder={fullCategoryOrder}
                            activeSlide={activeSlide}
                            renderedSlides={renderedSlides}
                            isFuture={isFuture} effectiveStart={effectiveStart} dayNumber={dayNumber} today={today}
                            isCounterTransitioning={isCounterTransitioning} prevDayNumber={prevDayNumber}
                            classicSelected={classicSelected} weightsSelected={weightsSelected} customSelected={customSelected} userCatSelected={userCatSelected} handleSelectExercise={handleSelectExercise}
                            customCategories={customCategories}
                        />
                    </div>

                    <CategoryNav
                        fullCategoryOrder={fullCategoryOrder}
                        activeSlide={activeSlide}
                        customCategories={customCategories}
                        scrollContainerRef={scrollContainerRef}
                        anyModalOpen={anyModalOpen}
                    />
                </main>

                <DashboardNavBar
                    selectedExercise={selectedExercise}
                    activeCategoryColor={fullCategoryColors[fullCategoryOrder[effectiveSlide]]}
                />

                <ConfirmDialog
                    open={showDiscardConfirm}
                    message={t('dashboard.discardConfirm')}
                    onConfirm={confirmDiscard}
                    onCancel={() => setShowDiscardConfirm(false)}
                    destructive
                    confirmLabel={t('dashboard.discard')}
                />
            </div>

            <DashboardModals
                currentCatKey={currentCatKey} effectiveSlide={effectiveSlide}
                selectedExercise={selectedExercise} selectedExerciseId={globalSelectedId}
                dailyGoal={dailyGoal} currentCount={currentCount} isExerciseDone={isExerciseDone}
                dayNumber={dayNumber} today={today}
            />

            {newYearCeremony && (
                <Suspense fallback={null}>
                    <NewYearTransition
                        open={true}
                        fromYear={newYearCeremony.fromYear}
                        toYear={newYearCeremony.toYear}
                        previousDayNumber={newYearCeremony.previousDayNumber}
                        preservedStreak={newYearCeremony.preservedStreak}
                        archivedReps={newYearCeremony.archive?.summary?.globalTotalReps || 0}
                        isPreview={newYearCeremony.isPreview}
                        lowPerformance={settings?.performanceMode === 'low'}
                        onOpenWrapped={handleOpenWrappedFromCeremony}
                        onContinue={handleCloseCeremony}
                    />
                </Suspense>
            )}

            {wrappedArchive && (
                <Suspense fallback={null}>
                    <WrappedOverlay
                        open={true}
                        archive={wrappedArchive}
                        userName={settings?.leaderboardPseudo || auth?.user?.displayName || ''}
                        onClose={handleCloseWrapped}
                    />
                </Suspense>
            )}
        </>
    );
}
