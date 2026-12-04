import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { dateFormats, timeDisplays, type SyncedSettings } from '@clarity/core';
import {
  useSettingsStore,
  editorFontSizes,
  editorFonts,
  type TouchSize,
} from '../../stores/settings';
import { uiScaleMax, uiScaleMin, uiScaleStep } from '../../ui/uiScale';
import { phoneQuery, touchQuery, useMedia } from '../../ui/useMedia';
import { themePreferences, type ThemePreference } from '../../ui/theme';
import { exactDate, formatDate } from '../../services/format/date';
import { settingLabels, syncStatusText, themeLabels, valueLabel } from './labels';
import { SettingsChoice } from './SettingsChoice';
import { useAuthStore } from '../../stores/auth';
import { MySnippets } from '../snippets/MySnippets';
import { AiKeys } from './AiKeys';
import styles from './Settings.module.scss';

const example = '2023-02-12T20:12:00Z';

let zoneList: string[] | undefined;
/** The browser's time zones, listed once per page: the list never changes while it runs. */
function timeZones(): string[] {
  if (zoneList) return zoneList;
  try {
    zoneList = Intl.supportedValuesOf('timeZone').filter((zone) => zone !== 'UTC');
  } catch {
    zoneList = ['Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles'];
  }
  return zoneList;
}

/**
 * Interface scale slider. Scaling resizes the popover (and this very control), so applying every
 * step while the thumb is held would move it away from the pointer and feed back into the drag.
 * A pointer drag therefore only previews the number and applies once on release; keyboard steps
 * (and anything else that is not a drag) apply immediately.
 */
export function ScaleControl({
  value,
  onCommit,
}: {
  value: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const slider = useRef<HTMLInputElement>(null);
  const dragging = useRef(false);
  const latest = useRef(value);
  useEffect(() => {
    const release = () => {
      if (!dragging.current) return;
      dragging.current = false;
      const next = latest.current;
      setDraft(null);
      onCommit(next);
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  });
  const shown = draft ?? value;
  return (
    <span className={styles.scale}>
      <input
        ref={slider}
        type="range"
        min={uiScaleMin}
        max={uiScaleMax}
        step={uiScaleStep}
        value={shown}
        aria-label="Interface size"
        aria-valuetext={`${shown} percent`}
        onPointerDown={() => {
          dragging.current = true;
          latest.current = value;
        }}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (dragging.current) {
            latest.current = next;
            setDraft(next);
          } else onCommit(next);
        }}
      />
      <output>{shown}%</output>
      <button
        type="button"
        aria-label="Reset interface size to 100%"
        disabled={shown === 100}
        onClick={() => {
          slider.current?.focus({ preventScroll: true });
          onCommit(100);
        }}
      >
        100%
      </button>
    </span>
  );
}

/**
 * The time zone select. Its ~450 zones are options only once it is focused or pressed (a closed
 * select shows just its value, at a fixed width): building and styling them all made opening
 * Settings the slowest part of the popover. Pressing it fills the list before the picker opens.
 */
function ZoneSelect({ value, onChange }: { value: string; onChange: (zone: string) => void }) {
  const [listed, setListed] = useState(false);
  // The browser's list is read only once listed: its first read is itself a few milliseconds.
  const shown = useMemo(() => {
    if (!listed) return value === 'auto' || value === 'UTC' ? [] : [value];
    const zones = timeZones();
    return value === 'auto' || value === 'UTC' || zones.includes(value) ? zones : [value, ...zones];
  }, [listed, value]);
  return (
    <select
      value={value}
      onFocus={() => setListed(true)}
      onPointerDown={() => {
        if (!listed) flushSync(() => setListed(true));
      }}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="auto">{valueLabel('timeZone', 'auto')}</option>
      <option value="UTC">UTC</option>
      {shown.map((zone) => (
        <option key={zone} value={zone}>
          {zone.replaceAll('_', ' ')}
        </option>
      ))}
    </select>
  );
}

export function SettingsContent() {
  const state = useSettingsStore();
  const { settings, device, update, updateDevice, remember, retry, resetPaneWidths } = state;
  const [panesReset, setPanesReset] = useState(false);
  // Every editor role has personal snippets (partners read as no role).
  const snippets = useAuthStore((auth) => Boolean(auth.user?.role));
  // Only people with AI access (maintainers, and anyone ticked on the Team page) see AI keys.
  const ai = useAuthStore((auth) => auth.user?.ai === 'own-key' && Boolean(auth.user.role));
  // The owner's drafts, notes, and saved English are stored for style-guide updates (S6).
  const aiArchive = useAuthStore((auth) => auth.user?.aiArchive === true);
  // The size setting only does something where the touch sizes apply.
  const touch = useMedia(touchQuery);
  // Phones: a setting whose value is long (over 24 characters) takes the full line under its label.
  // Once one control in a group sits under its name (long value, or no room at a large interface
  // scale), every control in that group does, so their edges line up (data-stack on the fieldset).
  const root = useRef<HTMLDivElement>(null);
  const phone = useMedia(phoneQuery);
  useLayoutEffect(() => {
    const page = root.current;
    if (!page) return;
    const layout = () => {
      for (const label of page.querySelectorAll('fieldset > label')) {
        const select = label.querySelector('select');
        // The selected option by index: `selectedOptions` walks every option (~450 time zones).
        const text = select ? (select.options[select.selectedIndex]?.textContent ?? '') : '';
        label.toggleAttribute('data-wide', !select || text.length > 24);
      }
      for (const fieldset of page.querySelectorAll('fieldset'))
        fieldset.removeAttribute('data-stack');
      // Desktop never stacks. Reading styles or geometry here would flush the style and layout of
      // the whole page in the open commit; the stacking check below needs it only on phones.
      if (!phone) return;
      // A control squeezed below its 11.5rem width by a long name has no room beside it either.
      const basis = parseFloat(getComputedStyle(document.documentElement).fontSize) * 11.5 - 1;
      for (const fieldset of page.querySelectorAll('fieldset')) {
        const stacked = [...fieldset.querySelectorAll(':scope > label')].some((label) => {
          const select = label.querySelector('select');
          if (!select) return false;
          if (label.hasAttribute('data-wide')) return true;
          const box = select.getBoundingClientRect();
          return box.width < basis || box.top - label.getBoundingClientRect().top > 4;
        });
        fieldset.toggleAttribute('data-stack', stacked);
      }
    };
    layout();
    if (!phone || typeof ResizeObserver === 'undefined') return;
    let width = page.clientWidth;
    const observer = new ResizeObserver(() => {
      if (page.clientWidth === width) return;
      width = page.clientWidth;
      layout();
    });
    observer.observe(page);
    return () => observer.disconnect();
  });
  const select = <K extends keyof SyncedSettings>(
    key: K,
    values: readonly SyncedSettings[K][],
    title?: string,
  ) => (
    <select
      title={title}
      value={String(settings[key])}
      onChange={(event) => {
        const patch = { [key]: event.target.value } as Partial<SyncedSettings>;
        update(patch);
        // A default chosen on this device also replaces this device's remembered toggle.
        if (key === 'englishSource') remember(patch);
      }}
    >
      {values.map((value) => (
        <option key={String(value)} value={String(value)}>
          {valueLabel(key, value)}
        </option>
      ))}
    </select>
  );
  return (
    <div ref={root} className={styles.page}>
      <p
        role="status"
        className={styles.status}
        title={state.errorDetail || state.error || undefined}
      >
        {syncStatusText(state)}{' '}
        {state.status === 'error' && (
          <button type="button" onClick={() => void retry()}>
            Try again
          </button>
        )}
      </p>
      {state.notice && <p role="alert">{state.notice}</p>}
      <SettingsChoice />
      <fieldset>
        <legend>Dates and times</legend>
        <p className={styles.hint}>These choices sync when you sign in with editing access.</p>
        <label>
          {settingLabels.dateFormat}
          {select('dateFormat', dateFormats)}
        </label>
        <label>
          {settingLabels.timeDisplay}
          {select(
            'timeDisplay',
            timeDisplays,
            'Point at a time like “3 days ago” to see the exact date and time.',
          )}
        </label>
        <label>
          {settingLabels.timeZone}
          <ZoneSelect value={settings.timeZone} onChange={(timeZone) => update({ timeZone })} />
        </label>
        <p className={styles.example}>
          Example: {formatDate(example, settings)}
          {settings.timeDisplay === 'relative' &&
            ` (${exactDate(example, { ...settings, timeDisplay: 'datetime' })})`}
        </p>
      </fieldset>
      <fieldset>
        <legend>Editor views</legend>
        <p className={styles.hint}>
          Both views are remembered on this device. Your English source choice also sets the default
          on new devices when you sign in with editing access.
        </p>
        <label>
          {settingLabels.markupToolbar}
          <select
            title="Show the row of formatting and symbol buttons in the editor."
            value={device.remembered.markupToolbar ?? 'open'}
            onChange={(event) =>
              remember({ markupToolbar: event.target.value as 'open' | 'closed' })
            }
          >
            <option value="open">{valueLabel('markupToolbar', 'open')}</option>
            <option value="closed">{valueLabel('markupToolbar', 'closed')}</option>
          </select>
        </label>
        <label>
          {settingLabels.englishSource}
          {select('englishSource', ['changes', 'current'] as const)}
        </label>
      </fieldset>
      <fieldset>
        <legend>Editor and navigation</legend>
        <p className={styles.hint}>These choices sync when you sign in with editing access.</p>
        <label>
          {settingLabels.editorFont}
          {select('editorFont', editorFonts, 'Characters stay separate in every font.')}
        </label>
        <label>
          {settingLabels.suggestAccept}
          {select(
            'suggestAccept',
            ['enter', 'tab'],
            'Use Shift+Enter for a new line while this suggestion is visible. In the suggestion menu, either key accepts the highlighted choice.',
          )}
        </label>
        <label>
          {settingLabels.symbolReveal}
          {select(
            'symbolReveal',
            ['popover', 'caret'],
            'Pointing at a symbol shows its code in a small box. Moving the text cursor to it shows the code in the editor.',
          )}
        </label>
        <label>
          {settingLabels.finderWheel}
          {select(
            'finderWheel',
            ['entries', 'groups'],
            'With the list closed, hold Shift and scroll. Add Alt to switch between tooltips and groups when the category has groups. Both shortcuts follow the active worklist if worklist navigation is on.',
          )}
        </label>
        <label>
          {settingLabels.worklistStepping}
          <select
            title="Choose where the arrow keys and Shift+scroll take you while you work through a list."
            value={settings.worklistStepping ? 'on' : 'off'}
            onChange={(event) => update({ worklistStepping: event.target.value === 'on' })}
          >
            <option value="on">{valueLabel('worklistStepping', true)}</option>
            <option value="off">{valueLabel('worklistStepping', false)}</option>
          </select>
        </label>
      </fieldset>
      {snippets && (
        <fieldset>
          <legend>Personal snippets</legend>
          <p className={styles.hint}>
            These are private to your account. Look for Mine in suggestions as you type or press
            Ctrl+Space. To save a snippet, select text and press Ctrl+Space.
          </p>
          <MySnippets />
        </fieldset>
      )}
      {ai && (
        <fieldset>
          <legend>AI drafting</legend>
          <p className={styles.hint}>
            Use your own provider key. Drafting sends public data and your unsaved text to the
            provider you choose.
          </p>
          {aiArchive && (
            <p className={styles.hint}>
              AI drafts, your notes, and the text you save are stored for style-guide updates.
            </p>
          )}
          <AiKeys />
        </fieldset>
      )}
      <fieldset>
        <legend>This device</legend>
        <p className={styles.hint}>These choices apply only in this browser.</p>
        <label>
          Theme
          <select
            value={device.theme}
            onChange={(event) => updateDevice({ theme: event.target.value as ThemePreference })}
          >
            {themePreferences.map((theme) => (
              <option key={theme} value={theme}>
                {themeLabels[theme]}
              </option>
            ))}
          </select>
        </label>
        {touch && (
          <label>
            Touch control size
            <select
              title="Choose Large to make buttons and fields easier to tap."
              value={device.touchSize}
              onChange={(event) => updateDevice({ touchSize: event.target.value as TouchSize })}
            >
              <option value="compact">Compact</option>
              <option value="large">Large</option>
            </select>
          </label>
        )}
        <label>
          Editor text size
          <select
            value={device.editorFontSize ?? ''}
            onChange={(event) =>
              updateDevice({
                editorFontSize: event.target.value === '' ? null : Number(event.target.value),
              })
            }
          >
            <option value="">Match interface size</option>
            {editorFontSizes.map((size) => (
              <option key={size} value={size}>
                {size} px
              </option>
            ))}
          </select>
        </label>
        <p className={styles.hint}>
          A fixed size keeps the text you edit the same size when you change the interface size. On
          iPhone and iPad, this text is at least 16 px.
        </p>
        <label>
          Interface size
          <ScaleControl value={device.uiScale} onCommit={(uiScale) => updateDevice({ uiScale })} />
        </label>
        <p className={styles.hint}>
          Resize the app from {uiScaleMin}% to {uiScaleMax}%. The app may use a smaller size to fit
          a narrow window.
        </p>
        <div className={styles.actions}>
          <button
            type="button"
            title="Restore the editor panel widths and the sheet zoom in the Compendium panel."
            onClick={() => {
              setPanesReset(resetPaneWidths());
            }}
          >
            Reset panels and sheet zoom
          </button>
          {panesReset && <span role="status">Panel widths and sheet zoom restored.</span>}
        </div>
      </fieldset>
    </div>
  );
}
