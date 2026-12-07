import { useState, useEffect, useRef } from 'react';
import { getLocalDateStr } from '@shared/dateUtils';
import { useProgressStore } from '@store/useProgressStore';
import { useSettingsStore } from '@store/useSettingsStore';
import { useNotificationManager } from './useNotificationManager';

export function useDashboardState() {
    const getDayNumber = useProgressStore(s => s.getDayNumber);
    const isDayDone = useProgressStore(s => s.isDayDone);
    const settings = useSettingsStore(s => s.settings);
    const { scheduleNotification } = useNotificationManager({ isDayDone, getDayNumber });

    const [today, setToday] = useState(getLocalDateStr(new Date()));
    const [isCounterTransitioning, setIsCounterTransitioning] = useState(false);
    const [prevDayNumber, setPrevDayNumber] = useState(null);
    const [showDayConfetti, setShowDayConfetti] = useState(false);

    // The 800ms transition timer must survive the effect re-run triggered by
    // `today` changing (the transition is exactly what changes it), so it lives
    // in a ref and is only superseded by the next day change — never by cleanup.
    const transitionTimerRef = useRef(null);

    useEffect(() => {
        const handleDayChange = () => {
            const currentDateStr = getLocalDateStr(new Date());
            if (currentDateStr !== today) {
                const isYearBoundary = currentDateStr.slice(0, 4) !== today.slice(0, 4);
                const previousDayNumber = getDayNumber(today);
                const newDayNumber = getDayNumber(currentDateStr);
                if (!isYearBoundary && newDayNumber > previousDayNumber) {
                    setPrevDayNumber(previousDayNumber);
                    setIsCounterTransitioning(true);
                    setShowDayConfetti(true);
                    clearTimeout(transitionTimerRef.current);
                    transitionTimerRef.current = setTimeout(() => { setIsCounterTransitioning(false); setPrevDayNumber(null); }, 800);
                }
                setToday(currentDateStr);
                if (scheduleNotification) scheduleNotification(settings);
            }
        };
        handleDayChange();
        const interval = setInterval(() => {
            if (!document.hidden) handleDayChange();
        }, 10000);
        const handleVisibility = () => {
            if (!document.hidden) handleDayChange();
        };
        document.addEventListener('visibilitychange', handleVisibility);
        return () => {
            clearInterval(interval);
            document.removeEventListener('visibilitychange', handleVisibility);
        };
    }, [today, getDayNumber, settings, scheduleNotification]);

    return {
        today,
        isCounterTransitioning,
        prevDayNumber,
        showDayConfetti,
        setShowDayConfetti
    };
}
