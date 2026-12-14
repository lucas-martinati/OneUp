import { describe, it, expect } from 'vitest';
import { sanitizeForCloud, mergeData } from '../syncUtils';

describe('syncUtils', () => {
  describe('sanitizeForCloud', () => {
    it('returns falsy or object without completions as is', () => {
      expect(sanitizeForCloud(null)).toBeNull();
      expect(sanitizeForCloud({ foo: 'bar' })).toEqual({ foo: 'bar' });
    });

    it('strips non-cloud fields and formats completions', () => {
      const data = {
        achievements: { ghost: true },
        hasShared: true,
        cardio: { sessions: {} },
        startDate: '2026-01-01',
        completions: {
          '2026-01-01': {
            squats: {
              isCompleted: true,
              timestamp: 12345,
              localHour: 10,
              weight: 50,
              difficulty: 3,
              ignoredField: 'should disappear'
            },
            pushups: null // invalid object
          },
          '2026-01-02': null // invalid day
        }
      };

      const result = sanitizeForCloud(data);

      expect(result.achievements).toBeUndefined();
      expect(result.hasShared).toBeUndefined();
      expect(result.cardio).toBeUndefined();
      expect(result.startDate).toBe('2026-01-01');

      expect(result.completions['2026-01-01'].squats).toEqual({
        isCompleted: true,
        timestamp: 12345,
        localHour: 10,
        weight: 50,
        difficulty: 3
      });
      expect(result.completions['2026-01-01'].squats.ignoredField).toBeUndefined();
      expect(result.completions['2026-01-01'].pushups).toBeUndefined();
      expect(result.completions['2026-01-02']).toBeUndefined();
    });

    it('handles defaults for completions', () => {
      const result = sanitizeForCloud({ completions: { '2026-01-01': { foo: {} } } });
      expect(result.completions['2026-01-01'].foo).toEqual({
        isCompleted: false,
        timestamp: null
      });
    });

    it('resolves stale serverTimestamp placeholders on past dates using _clientTimestamp (or noon UTC estimate) and strips _clientTimestamp', () => {
      const placeholder = { '.sv': 'timestamp' };
      const recordedMs = Date.parse('2020-05-10T18:00:00.000Z');
      const result = sanitizeForCloud({
        completions: {
          '2020-05-10': {
            pushups: { isCompleted: true, timestamp: placeholder, completedAt: placeholder, _clientTimestamp: recordedMs },
            squats: { isCompleted: true, timestamp: placeholder },
          },
          '2099-01-01': {
            pushups: { isCompleted: true, timestamp: placeholder, completedAt: placeholder, _clientTimestamp: recordedMs },
          },
        },
      });

      expect(result.completions['2020-05-10'].pushups).toEqual({
        isCompleted: true,
        timestamp: recordedMs,
        completedAt: recordedMs,
      });
      expect(result.completions['2020-05-10'].pushups._clientTimestamp).toBeUndefined();
      expect(result.completions['2020-05-10'].squats).toEqual({
        isCompleted: true,
        timestamp: Date.parse('2020-05-10T12:00:00.000Z'),
        timestampEstimated: true,
      });
      // Current/future dates keep the Firebase server placeholder intact for server-side verification
      expect(result.completions['2099-01-01'].pushups.timestamp).toEqual(placeholder);
      expect(result.completions['2099-01-01'].pushups.completedAt).toEqual(placeholder);
    });
  });

  describe('mergeData', () => {
    it('returns local if cloud is missing, cloud if local is missing', () => {
      const local = { foo: 'bar' };
      const cloud = { baz: 'qux' };
      expect(mergeData(local, null)).toBe(local);
      expect(mergeData(null, cloud)).toBe(cloud);
    });

    it('prioritizes cloud if cloud timestamp is strictly newer and local is not placeholder', () => {
      const local = {
        lastCompletionChange: 1000,
        completions: {
          '2026-01-01': {
            squats: { isCompleted: true, count: 10 }
          }
        },
        cardio: null,
        streakFreezes: null,
        notes: null
      };
      const cloud = {
        lastCompletionChange: 2000,
        startDate: '2026-01-01',
        completions: {
          '2026-01-01': {
            squats: { isCompleted: true } // Missing count, should reattach
          }
        },
        cardio: { sessions: { a: 1 } }
      };

      const result = mergeData(local, cloud);
      expect(result.lastCompletionChange).toBe(2000);
      expect(result.startDate).toBe('2026-01-01');
      // Should reattach count
      expect(result.completions['2026-01-01'].squats.count).toBe(10);
      expect(result.cardio.sessions.a).toBe(1);
    });

    it('reattachLocalCounts handles missing objects gracefully', () => {
      // cloud newer
      const local = { lastCompletionChange: 1000, completions: null };
      const cloud = { lastCompletionChange: 2000, completions: null };
      const result = mergeData(local, cloud);
      expect(result.completions).toEqual({});
    });

    it('merges day by day if cloud is not strictly newer (or local has placeholder)', () => {
      const localPlaceholder = { '.sv': 'timestamp' };
      const local = {
        lastCompletionChange: localPlaceholder,
        completions: {
          '2026-01-01': {
            squats: { isCompleted: true, timestamp: 1000 },
            localOnly: { isCompleted: true, timestamp: 1000 } // Should be preserved
          },
          '2026-01-02': {
            bench: { isCompleted: true, timestamp: localPlaceholder, count: 5 }
          }
        }
      };
      const cloud = {
        lastCompletionChange: 1500, // strictly newer, but local is placeholder, so we fall through
        completions: {
          '2026-01-01': {
            squats: { isCompleted: true, timestamp: 2000, weight: 10 }, // cloud newer
            pushups: { isCompleted: true } // cloud new exercise
          },
          '2026-01-02': {
            bench: { isCompleted: true, timestamp: 2000, count: 5 } // replaces placeholder
          },
          '2026-01-03': {
            deadlift: { isCompleted: true } // completely new day
          }
        }
      };

      const result = mergeData(local, cloud);
      // Local placeholder write is kept: the pending server timestamp must win
      // over the stale cloud LCC, otherwise the next save regresses it.
      expect(result.lastCompletionChange).toEqual(localPlaceholder);
      
      expect(result.completions['2026-01-01'].squats.timestamp).toBe(2000); // cloud newer
      expect(result.completions['2026-01-01'].squats.weight).toBe(10); 
      expect(result.completions['2026-01-01'].pushups.isCompleted).toBe(true);
      expect(result.completions['2026-01-01'].localOnly.isCompleted).toBe(true); // preserved

      expect(result.completions['2026-01-02'].bench.timestamp).toBe(2000); // replaced placeholder

      expect(result.completions['2026-01-03'].deadlift.isCompleted).toBe(true);
    });

    it('keeps the local placeholder LCC when cloud has a real timestamp (no regression)', () => {
      const localPlaceholder = { '.sv': 'timestamp' };
      const local = {
        lastCompletionChange: localPlaceholder,
        completions: {
          '2026-01-01': { squats: { isCompleted: true, timestamp: 1000 } }
        }
      };
      const cloud = {
        lastCompletionChange: 900, // older real timestamp
        completions: {
          '2026-01-01': { pushups: { isCompleted: true, timestamp: 1000 } }
        }
      };

      const result = mergeData(local, cloud);
      // The pending local write is kept so the next save writes a fresh server
      // timestamp instead of regressing to the stale cloud LCC.
      expect(result.lastCompletionChange).toEqual(localPlaceholder);
      // Cloud-newer overwrite branch NOT taken: the local-only exercise survives.
      expect(result.completions['2026-01-01'].squats.isCompleted).toBe(true);
      expect(result.completions['2026-01-01'].pushups.isCompleted).toBe(true);
    });

    it('retains local properties if cloud is older', () => {
      const local = {
        lastCompletionChange: 2000,
        completions: {
          '2026-01-01': { squats: { isCompleted: true, timestamp: 2000 } }
        }
      };
      const cloud = {
        lastCompletionChange: 1000,
        completions: {
          '2026-01-01': { squats: { isCompleted: false, timestamp: 1000 } }
        }
      };

      const result = mergeData(local, cloud);
      expect(result.completions['2026-01-01'].squats.isCompleted).toBe(true); // local wins
    });
    
    it('uses cloud if local has no timestamp and cloud does', () => {
      const local = {
        lastCompletionChange: 1000,
        completions: {
          '2026-01-01': { squats: { isCompleted: true } }
        }
      };
      const cloud = {
        lastCompletionChange: 1000,
        completions: {
          '2026-01-01': { squats: { isCompleted: false, timestamp: 1000 } }
        }
      };

      const result = mergeData(local, cloud);
      expect(result.completions['2026-01-01'].squats.timestamp).toBe(1000);
    });

    describe('mergeStreakFreeze', () => {
      it('picks cloud if local is null', () => {
        const local = { completions: {}, streakFreezes: null };
        const cloud = { completions: {}, streakFreezes: { count: 2, lastRefill: '2026-01' } };
        const result = mergeData(local, cloud);
        expect(result.streakFreezes).toEqual(cloud.streakFreezes);
      });

      it('picks local if cloud is null', () => {
        const local = { completions: {}, streakFreezes: { count: 1, lastRefill: '2026-01' } };
        const cloud = { completions: {}, streakFreezes: null };
        const result = mergeData(local, cloud);
        expect(result.streakFreezes).toEqual(local.streakFreezes);
      });

      it('picks newer refill date', () => {
        const local = { completions: {}, streakFreezes: { count: 1, lastRefill: '2026-01' } };
        const cloud = { completions: {}, streakFreezes: { count: 1, lastRefill: '2026-02' } };
        const result = mergeData(local, cloud);
        expect(result.streakFreezes.lastRefill).toBe('2026-02');
      });

      it('picks the cloud inventory when refill date is the same (server-authoritative)', () => {
        const local = { completions: {}, streakFreezes: { count: 1, lastRefill: '2026-01' } };
        const cloud = { completions: {}, streakFreezes: { count: 2, lastRefill: '2026-01' } };
        const result = mergeData(local, cloud);
        expect(result.streakFreezes.count).toBe(2);
      });

      it('keeps the local inventory when its refill is strictly newer', () => {
        const local = { completions: {}, streakFreezes: { count: 1, lastRefill: '2026-02' } };
        const cloud = { completions: {}, streakFreezes: { count: 5, lastRefill: '2026-01' } };
        const result = mergeData(local, cloud);
        expect(result.streakFreezes).toEqual({ count: 1, lastRefill: '2026-02' });
      });

      it('handles undefined counts gracefully when tied on refill', () => {
        const local = { completions: {}, streakFreezes: { count: undefined, lastRefill: '2026-01' } };
        const cloud = { completions: {}, streakFreezes: { count: undefined, lastRefill: '2026-01' } };
        const result = mergeData(local, cloud);
        expect(result.streakFreezes.count).toBe(0);
      });
    });
  });
});

describe('level progress sync', () => {
  it('retains level, full-goal snapshot and exact validated volume in cloud payloads', () => {
    const data = { progressVersion: 1, completions: { '2026-04-10': { pushups: { count: 53, goal: 100, level: 5, isCompleted: true } } } };
    expect(sanitizeForCloud(data)).toMatchObject(data);
  });

  it('allows a newer explicit reset to replace a validated level', () => {
    const local = { completions: { '2026-04-10': { pushups: { count: 53, goal: 100, level: 5, isCompleted: true, timestamp: 100 } } }, lastCompletionChange: 100 };
    const cloud = { progressVersion: 1, completions: { '2026-04-10': { pushups: { count: 0, goal: 100, level: 0, isCompleted: false, timestamp: 200 } } }, lastCompletionChange: 200 };
    expect(mergeData(local, cloud).completions['2026-04-10'].pushups).toEqual(cloud.completions['2026-04-10'].pushups);
  });

  it('preserves earliest resolved completedAt when local has a pending placeholder rep edit on an already-completed cloud entry', () => {
    const placeholder = { '.sv': 'timestamp' };
    const local = {
      lastCompletionChange: placeholder,
      completions: {
        '2026-04-10': {
          pushups: { count: 100, goal: 100, level: 10, isCompleted: true, timestamp: placeholder, completedAt: placeholder },
        },
      },
    };
    const cloud = {
      lastCompletionChange: 1000,
      completions: {
        '2026-04-10': {
          pushups: { count: 50, goal: 100, level: 5, isCompleted: true, timestamp: 1000 },
        },
      },
    };
    const merged = mergeData(local, cloud).completions['2026-04-10'].pushups;
    expect(merged.count).toBe(100);
    expect(merged.completedAt).toBe(1000);
  });
});
