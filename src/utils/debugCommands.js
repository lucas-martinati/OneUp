import { Preferences } from '@capacitor/preferences';
import { cloudSync } from '@services/cloudSync';
import { BADGE_DEFINITIONS, getBadgeById } from '@config/badgeDefinitions';
import { useUIStore } from '@store/useUIStore';
import { useCloudSyncStore } from '@store/useCloudSyncStore';
import { getLocalDateStr } from '@shared/dateUtils';
import i18n from '../i18n';

/**
 * OneUp debug commands — available via window.oneupDebug (also aliased as the
 * lowercase window.oneupdebug) in the browser console.
 * Extracted from App.jsx to keep the root component clean.
 */
export function installDebugCommands() {
  if (typeof window === 'undefined') return;

  const getActiveKey = (baseKey) => {
    const uid = cloudSync.getCurrentUserId();
    return uid ? `${baseKey}_${uid}` : baseKey;
  };

  const badgeTitle = (id) => i18n?.t?.(`achievements.badges.${id}.title`, id) ?? id;

  // Progress lives in Capacitor Preferences (SharedPreferences on Android,
  // `CapacitorStorage.<key>` in localStorage on web) since useProgressStore
  // migrated off raw localStorage — fall back to the legacy key for old data.
  const readProgress = async (key) => {
    const { value } = await Preferences.get({ key });
    return value ?? localStorage.getItem(key);
  };

  const debug = {
    // ── Data inspection ────────────────────────────────────────────────
    async showData() {
      const pKey = getActiveKey('pushup_challenge_data');
      const hKey = 'oneup_session_history'; // sessionHistoryService key is not uid-scoped
      const sKey = getActiveKey('oneup_settings');
      const progress = await readProgress(pKey);
      const history = localStorage.getItem(hKey);
      const settings = localStorage.getItem(sKey);
      console.log(`[OneUp Debug] Current UID: ${cloudSync.getCurrentUserId() || 'Anonymous'}`);
      console.log(`[OneUp Debug] Progress (${pKey}):`, progress ? JSON.parse(progress) : null);
      console.log(`[OneUp Debug] History (${hKey}):`, history ? JSON.parse(history) : null);
      console.log(`[OneUp Debug] Settings (${sKey}):`, settings ? JSON.parse(settings) : null);
    },

    // ── Achievements ───────────────────────────────────────────────────
    /** Print every badge id + title so you can copy one to use below. */
    listAchievements() {
      const rows = BADGE_DEFINITIONS.map(b => ({
        id: b.id, title: badgeTitle(b.id), category: b.category, secret: !!b.secret,
      }));
      console.table(rows);
      console.log(`[OneUp Debug] ${rows.length} badges. e.g. window.oneupDebug.giveAchievement('${BADGE_DEFINITIONS[0]?.id}')`);
      return rows.map(r => r.id);
    },

    /** Trigger the unlock toast for a badge (and mark it earned). */
    giveAchievement(badgeId) {
      if (!getBadgeById(badgeId)) {
        console.warn(`[OneUp Debug] Unknown badge "${badgeId}". Use .listAchievements() to see all ids.`);
        return;
      }
      window.dispatchEvent(new CustomEvent('show-achievement', { detail: { badgeId } }));
      console.log(`[OneUp Debug] Showed achievement toast for "${badgeId}" (${badgeTitle(badgeId)}).`);
    },

    /** Show a custom achievement toast with arbitrary title/color. */
    showCustomAchievement(title = 'Test Achievement', color = '#fbbf24') {
      window.dispatchEvent(new CustomEvent('show-achievement-custom', { detail: { title, color } }));
      console.log(`[OneUp Debug] Showed custom achievement toast "${title}".`);
    },

    /** Open the achievements panel — optionally scrolled to & highlighting a badge. */
    openAchievements(badgeId = null) {
      if (badgeId && !getBadgeById(badgeId)) {
        console.warn(`[OneUp Debug] Unknown badge "${badgeId}". Opening without highlight.`);
        badgeId = null;
      }
      useUIStore.getState().openAchievements(badgeId);
      const highlightStr = badgeId ? ` highlighting "${badgeId}"` : '';
      console.log(`[OneUp Debug] Opened achievements panel${highlightStr}.`);
    },

    // ── Social ─────────────────────────────────────────────────────────
    /** Inject a fake "poke" toast (no Firestore needed). */
    poke(fromName = 'Coach', message = '👋 Poke de test !') {
      window.dispatchEvent(new CustomEvent('oneup-debug-poke', { detail: { fromName, message } }));
      console.log(`[OneUp Debug] Injected poke from "${fromName}".`);
    },

    // ── Network ────────────────────────────────────────────────────────
    /**
     * Emulate the offline indicator without touching the real network.
     * Pass `false` (default) to drop offline, `true` to come back online.
     * `offline()` / `online()` below are convenience wrappers.
     */
    setOnline(online = false) {
      window.dispatchEvent(new CustomEvent('oneup-debug-network', { detail: { online: !!online } }));
      console.log(`[OneUp Debug] Emulated network ${online ? 'ONLINE' : 'OFFLINE'}.`);
    },
    /** Show the discreet "offline" banner at the top. */
    offline() {
      this.setOnline(false);
    },
    /** Restore the connection — banner flashes green, then slides away. */
    online() {
      this.setOnline(true);
    },
    /** Drop offline, then auto-reconnect after `ms` (default 3s) — full demo. */
    flapNetwork(ms = 3000) {
      this.setOnline(false);
      setTimeout(() => this.setOnline(true), ms);
      console.log(`[OneUp Debug] Offline now, back online in ${ms}ms.`);
    },

    // ── Modals ─────────────────────────────────────────────────────────
    showProModal() {
      window.dispatchEvent(new CustomEvent('debug:showModal', { detail: 'pro' }));
      console.log(`[OneUp Debug] Showing Pro Unlocked modal.`);
    },
    showProExpiredModal() {
      window.dispatchEvent(new CustomEvent('debug:showModal', { detail: 'proExpired' }));
      console.log(`[OneUp Debug] Showing Pro Expired modal.`);
    },
    showSupporterModal() {
      window.dispatchEvent(new CustomEvent('debug:showModal', { detail: 'supporter' }));
      console.log(`[OneUp Debug] Showing Supporter Unlocked modal.`);
    },

    // ── Resets ─────────────────────────────────────────────────────────
    async resetExercises() {
      const key = getActiveKey('pushup_challenge_data');
      const raw = await readProgress(key);
      if (!raw) {
        console.log(`[OneUp Debug] No data found at ${key}`);
        return;
      }
      try {
        const data = JSON.parse(raw);
        const todayStr = getLocalDateStr(new Date());
        const day = data.completions?.[todayStr];
        if (day && typeof day === 'object') {
          for (const exId of Object.keys(day)) {
            if (day[exId] && typeof day[exId] === 'object') {
              day[exId].isCompleted = false;
              delete day[exId].count;
            }
          }
          await Preferences.set({ key, value: JSON.stringify(data) });
          console.log(`[OneUp Debug] Today (${todayStr}) exercises reset in ${key}. Reload to apply.`);
        } else {
          console.log(`[OneUp Debug] No data for today (${todayStr}) in ${key}.`);
        }
      } catch (e) {
        console.error('[OneUp Debug] Error:', e);
      }
    },
    resetHistory() {
      const key = 'oneup_session_history';
      localStorage.removeItem(key);
      console.log(`[OneUp Debug] Session history cleared for ${key}. Reload to apply.`);
    },
    resetSettings() {
      const key = getActiveKey('oneup_settings');
      localStorage.removeItem(key);
      console.log(`[OneUp Debug] Settings reset for ${key}. Reload to apply.`);
    },
    /** Clear progress + history + settings in one go. */
    async resetAll() {
      const pKey = getActiveKey('pushup_challenge_data');
      await Preferences.remove({ key: pKey });
      // Also drop the legacy localStorage copy so the store doesn't re-migrate it.
      localStorage.removeItem(pKey);
      localStorage.removeItem('oneup_session_history');
      localStorage.removeItem(getActiveKey('oneup_settings'));
      console.log('[OneUp Debug] Progress, history and settings cleared. Reload to apply.');
    },
    
    /** Show the data merge conflict overlay for styling/debugging */
    showConflictModal() {
      useCloudSyncStore.getState().setConflictData({
        isAnonymousMerge: true,
        completions: {
          '2026-08-10': {
            pushups: { count: 100, isCompleted: true, timestamp: Date.now() },
            squats: { count: 150, isCompleted: true, timestamp: Date.now() }
          }
        },
        achievements: { first_blood: Date.now() },
        stats: { pushups: 1000 },
        startDate: '2026-08-01'
      });
      console.log('[OneUp Debug] Conflict modal displayed.');
    },

    // ── New Year & Wrapped ─────────────────────────────────────────────
    /** Play the New Year big animation + Wrapped preview on live data (non-destructive). */
    previewNewYear() {
      window.dispatchEvent(new CustomEvent('oneup-debug-preview-new-year'));
      console.log('[OneUp Debug] Launched non-destructive New Year ceremony preview.');
    },
    /** Open Wrapped directly on the current year or an archived year (non-destructive). */
    previewWrapped(year = null) {
      window.dispatchEvent(new CustomEvent('oneup-debug-preview-wrapped', { detail: { year } }));
      const suffix = year ? ` for ${year}` : '';
      console.log(`[OneUp Debug] Launched Wrapped preview${suffix}.`);
    },
    /** Simulate a real local year rollover (archives current year & resets to Jan 1 next year). */
    simulateRollover() {
      window.dispatchEvent(new CustomEvent('oneup-debug-simulate-rollover'));
      console.log('[OneUp Debug] Simulated year rollover. Call undoSimulatedRollover() to restore.');
    },
    /** Restore state backed up before simulateRollover(). */
    undoSimulatedRollover() {
      window.dispatchEvent(new CustomEvent('oneup-debug-undo-rollover'));
      console.log('[OneUp Debug] Restored pre-rollover state.');
    },

    /** Reprint the command list with descriptions. */
    help() {
      printHelp();
    },
  };

  window.oneupDebug = debug;
  window.oneupdebug = debug; // case-insensitivity convenience alias

  const printHelp = () => {
    const lines = [
      ['showData()', 'Dump progress / history / settings for the current user'],
      ['listAchievements()', 'Table of every badge id + title'],
      ["giveAchievement('first_blood')", 'Trigger an unlock toast for a badge'],
      ["showCustomAchievement('Title', '#fbbf24')", 'Show a custom achievement toast'],
      ["openAchievements('first_blood')", 'Open the panel (optionally highlighting a badge)'],
      ["poke('Coach', 'Hello!')", 'Inject a fake poke toast'],
      ['offline()', 'Show the discreet offline banner'],
      ['online()', 'Restore connection (green flash, then hides)'],
      ['flapNetwork(3000)', 'Go offline then auto-reconnect after Nms'],
      ['showProModal()', 'Show the Pro Unlocked modal'],
      ['showProExpiredModal()', 'Show the Pro Expired / Non-Pro modal'],
      ['showSupporterModal()', 'Show the Supporter Unlocked modal'],
      ['resetExercises()', "Reset today's exercises"],
      ['resetHistory()', 'Clear session history'],
      ['resetSettings()', 'Reset settings'],
      ['resetAll()', 'Clear progress + history + settings'],
      ['showConflictModal()', 'Show the Guest Data Merge / Conflict modal'],
      ['previewNewYear()', 'Preview New Year big animation + Wrapped (non-destructive)'],
      ['previewWrapped(2026)', 'Open Wrapped directly (current or archived year)'],
      ['simulateRollover()', 'Simulate a full local year rollover (reversible)'],
      ['undoSimulatedRollover()', 'Undo simulateRollover() and restore state'],
      ['help()', 'Show this list again'],
    ];
    const pad = Math.max(...lines.map(([c]) => c.length));
    console.log(
      '%c[OneUp Debug]%c commands (also on window.oneupdebug):\n' +
      lines.map(([c, d]) => `  window.oneupDebug.${c.padEnd(pad)}  // ${d}`).join('\n'),
      'color:#fbbf24;font-weight:bold', 'color:inherit'
    );
  };

  printHelp();
}
