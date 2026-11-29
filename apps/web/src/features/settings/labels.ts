import type { SyncedSettings } from '@clarity/core';
import type { SettingsState, SyncedKey } from '../../stores/settings';
import { browserTimeZone } from '../../services/format/date';
import type { ThemePreference } from '../../ui/theme';

export const themeLabels: Record<ThemePreference, string> = {
  system: 'Match device',
  light: 'Light',
  dark: 'Dark',
};

export const settingLabels: Record<SyncedKey, string> = {
  editorFont: 'Editor font',
  suggestAccept: 'Key for the suggestion beside your text',
  symbolReveal: 'How to see a symbol’s code',
  finderWheel: 'Scroll between tooltips',
  worklistStepping: 'Worklist navigation',
  dateFormat: 'Date format',
  timeDisplay: 'Time display',
  timeZone: 'Time zone',
  markupToolbar: 'Markup tools',
  englishSource: 'English source view',
};

const valueLabels: { [K in SyncedKey]: Record<string, string> } = {
  editorFont: {
    default: 'Default',
    'fira-code': 'Fira Code',
    'jetbrains-mono': 'JetBrains Mono',
    system: 'Device fixed-width font',
  },
  suggestAccept: { enter: 'Enter', tab: 'Tab' },
  symbolReveal: {
    popover: 'Point at the symbol',
    caret: 'Move the text cursor to it',
  },
  finderWheel: {
    entries: 'Shift scrolls by tooltip',
    groups: 'Shift scrolls by group if available',
  },
  worklistStepping: { true: 'Stay in the worklist', false: 'Browse the tooltip list' },
  dateFormat: {
    auto: 'Match browser',
    dmy: '12 Feb 2023',
    iso: '2023-02-12',
    mdy: '02/12/2023',
  },
  timeDisplay: {
    date: 'Date only',
    datetime: 'Date and time',
    relative: 'Time ago (3 days ago)',
  },
  timeZone: { UTC: 'UTC' },
  markupToolbar: { open: 'Shown', closed: 'Hidden' },
  englishSource: { changes: 'Changes since the translation', current: 'Current English' },
};

export function valueLabel<K extends SyncedKey>(key: K, value: SyncedSettings[K]): string {
  if (key === 'timeZone' && value === 'auto') return `Browser (${browserTimeZone()})`;
  return valueLabels[key][String(value)] ?? String(value);
}

export function syncStatusText(state: Pick<SettingsState, 'status' | 'reason'>): string {
  switch (state.status) {
    case 'device':
      return state.reason === 'signed-out'
        ? 'Saved on this device. Sign in to sync dates and editor settings to your account.'
        : state.reason === 'no-role'
          ? 'Saved on this device. Only accounts with editing access can sync settings.'
          : 'Saved on this device. Account sync is unavailable.';
    case 'loading':
      return 'Saved on this device. Checking your account for changes…';
    case 'synced':
      return 'Saved on this device and synced to your account.';
    case 'unsynced':
      return 'Saved on this device. Changes sync to your account when you close Settings.';
    case 'syncing':
      return 'Saved on this device. Saving to your account…';
    case 'error':
      return 'Could not save to your account. Your changes are saved on this device.';
    case 'choice':
      return 'This device and your account have different settings. Choose which to keep.';
  }
}
