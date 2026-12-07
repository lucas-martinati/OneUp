import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { NewYearTransition } from '../components/NewYearTransition';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key),
  }),
}));

vi.mock('@utils/soundManager', () => ({
  sounds: { celebrate: vi.fn() },
}));

vi.mock('@utils/hapticsManager', () => ({
  haptics: { light: vi.fn(), medium: vi.fn(), celebrate: vi.fn() },
}));

vi.mock('@hooks/useBackHandler', () => ({
  useBackHandler: vi.fn(),
}));

describe('NewYearTransition', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders nothing when closed', () => {
    const { container } = render(
      <NewYearTransition open={false} fromYear={2026} toYear={2027} />
    );
    expect(container.innerHTML).toBe('');
  });

  it('progresses from 2026 Day 365 through supernova to 2027 Day 1 with Wrapped CTA', () => {
    const onOpenWrapped = vi.fn();
    const onContinue = vi.fn();

    render(
      <NewYearTransition
        open={true}
        fromYear={2026}
        toYear={2027}
        preservedStreak={42}
        archivedReps={25000}
        isPreview={true}
        onOpenWrapped={onOpenWrapped}
        onContinue={onContinue}
      />
    );

    // Act I: dusk (2026 / 365)
    expect(screen.getByText('2026')).toBeTruthy();
    expect(screen.getByText('365')).toBeTruthy();
    expect(screen.getByText('newYear.previewBadge')).toBeTruthy();

    // Advance past skip threshold + supernova + dawn
    act(() => { vi.advanceTimersByTime(4600); });

    expect(screen.getByText('2027')).toBeTruthy();
    expect(screen.getByText('1')).toBeTruthy();

    const wrappedBtn = screen.getByText(/newYear\.openWrappedCta/);
    fireEvent.click(wrappedBtn);
    expect(onOpenWrapped).toHaveBeenCalledTimes(1);

    const continueBtn = screen.getByText(/newYear\.startDayOne/);
    fireEvent.click(continueBtn);
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it('allows skipping directly to the dawn phase', () => {
    render(
      <NewYearTransition open={true} fromYear={2026} toYear={2027} />
    );

    act(() => { vi.advanceTimersByTime(1200); });
    fireEvent.click(screen.getByText('newYear.skip'));

    expect(screen.getByText('2027')).toBeTruthy();
    expect(screen.getByText(/newYear\.openWrappedCta/)).toBeTruthy();
  });
});
