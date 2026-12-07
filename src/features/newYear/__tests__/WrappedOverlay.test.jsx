import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { WrappedOverlay } from '../components/WrappedOverlay';

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key, opts) => {
      if (key === 'calendar.months' && opts?.returnObjects) {
        return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      }
      if (key === 'wrapped.weekdays' && opts?.returnObjects) {
        return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      }
      return opts ? `${key}:${JSON.stringify(opts)}` : key;
    },
    i18n: { language: 'fr' },
  }),
}));

vi.mock('@hooks/useBackHandler', () => ({ useBackHandler: vi.fn() }));

vi.mock('@features/share/services/shareService', () => ({
  captureElement: vi.fn(async () => 'data:image/png;base64,abc'),
  shareImage: vi.fn(async () => ({ success: true })),
  downloadImage: vi.fn(async () => ({ success: true })),
  canShareNatively: vi.fn(() => false),
}));

vi.mock('@store/useProgressStore', () => ({
  useProgressStore: (selector) => selector({ setHasShared: vi.fn() }),
}));

vi.mock('@store/useSettingsStore', () => ({
  useSettingsStore: (selector) => selector({ settings: { performanceMode: 'normal' } }),
}));

const MOCK_ARCHIVE = {
  year: 2026,
  daysInYear: 365,
  firstActiveDate: '2026-01-01',
  summary: {
    globalTotalReps: 42000,
    classicReps: 35000,
    weightsReps: 7000,
    cardioReps: 0,
    customReps: 0,
    totalDays: 290,
    perfectDays: 45,
    maxStreak: 64,
    successRate: 79,
    totalLevels: 1200,
    perfectLevelEntries: 80,
    avgRepsPerActiveDay: 145,
    cardioKm: 0,
    cardioSessionsCount: 0,
  },
  topExercises: [
    { id: 'pushups', totalReps: 18000, daysCompleted: 240, icon: 'Dumbbell', color: '#0ea5e9' },
    { id: 'squats', totalReps: 12000, daysCompleted: 200, icon: 'Zap', color: '#8b5cf6' },
  ],
  monthlyActivityTotal: [20, 22, 25, 24, 28, 30, 26, 25, 22, 24, 22, 22],
  bestDay: { date: '2026-12-01', reps: 900, exerciseCount: 5 },
  timeOfDay: { morning: 100, afternoon: 40, evening: 20, favoriteWeekday: 1 },
  wrapped: { archetypeId: 'perfectionist', bestMonthIdx: 5, bestMonthDays: 30, heaviestLift: null },
};

describe('WrappedOverlay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('navigates across all slides and omits empty cardio slide', () => {
    const onClose = vi.fn();
    render(<WrappedOverlay open={true} archive={MOCK_ARCHIVE} userName="Lucas" onClose={onClose} />);

    // 8 slides (intro, volume, champion, records, rhythm, levels, archetype, share — cardio omitted)
    expect(screen.getByText('1 / 8')).toBeTruthy();

    const nextBtn = screen.getByLabelText('common.next');
    for (let i = 0; i < 7; i++) {
      fireEvent.click(nextBtn);
    }
    expect(screen.getByText('8 / 8')).toBeTruthy();
    expect(screen.getByText('OneUp Wrapped')).toBeTruthy();
    expect(screen.getByText('Lucas')).toBeTruthy();

    fireEvent.click(screen.getByText(/wrapped\.letsGoNextYear/));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('supports keyboard Escape to close', () => {
    const onClose = vi.fn();
    render(<WrappedOverlay open={true} archive={MOCK_ARCHIVE} onClose={onClose} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
