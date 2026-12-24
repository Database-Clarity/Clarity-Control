import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { languages, type Lang, type Permissions } from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import { errorMessage } from '../../services/http';
import { resolveGitHubLogin } from '../../services/permissions';
import { useDataStore } from '../../stores/data';
import { CountList, type CountSection } from '../../ui/CountList';
import { InlineAlert } from '../../ui/InlineAlert';
import { VirtualList } from '../../ui/VirtualList';
import { useElementWidth } from '../../ui/useElementWidth';
import { Popover } from '../../ui/Popover';
import { Segmented } from '../../ui/RightPane';
import { focusOnOpen } from '../../ui/focus';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import { startQueue } from '../queue/start';
import type { TrialGroup } from '../queue/trialChanges';
import type { PermissionsDraft } from './AdminPage';
import {
  changeAccess,
  extraLanguages,
  hasAi,
  maintainerCount,
  roles,
  translatorAccess,
  worksInEnglish,
  type Access,
} from './permissions';
import styles from './Admin.module.scss';

type Role = Access['role'];
export const roleLabels: Record<Role, string> = {
  maintainer: 'Maintainer',
  editor: 'Editor',
  trial: 'Trial editor',
  translator: 'Translator',
};
const roleGroups: Record<Role, string> = {
  maintainer: 'Maintainers',
  editor: 'Editors',
  trial: 'Trial editors',
  translator: 'Translators',
};
const others = languages.filter((lang) => lang !== 'en');

/** What the Languages column says: words, never boxes. */
export function languageWords(access: Access): string {
  if (access.role === 'maintainer') return 'All languages';
  if (access.role === 'translator') {
    const assigned = access.languages ?? [];
    return assigned.length ? assigned.map(languageLabel).join(', ') : 'No languages';
  }
  return ['English', ...extraLanguages(access).map(languageLabel)].join(', ');
}

type LanguageFilter = 'all' | 'english' | Lang;
function matchesLanguage(access: Access, filter: LanguageFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'english')
    return access.role !== 'maintainer' && worksInEnglish(access) && !extraLanguages(access).length;
  return extraLanguages(access).includes(filter);
}

interface Row {
  id: string;
  access: Access;
  state?: 'new' | 'edited' | 'removed';
}

/** Management → Team: who has which role and languages, one line per person. */
export function TeamSection({
  draft,
  saveGroup,
  onError,
}: {
  draft: PermissionsDraft;
  saveGroup: ReactNode;
  onError(message: string): void;
}) {
  const { config, original, grants, originalGrants } = draft;
  const phone = useMedia(phoneQuery);
  // Below 1000px the filter list becomes two selects, so the people keep the width.
  const compact = useMedia('(max-width: 999px)');
  // Role and language narrow the list together.
  const [role, setRole] = useState<Role | 'all'>('all');
  const [lang, setLang] = useState<LanguageFilter>('all');
  const everyone = () => {
    setRole('all');
    setLang('all');
  };
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const update = (id: string, access: Access | undefined) => {
    try {
      draft.set(changeAccess(config, id, access));
    } catch (cause) {
      onError(errorMessage(cause));
    }
  };

  const rows = useMemo(() => {
    const ids = new Set([...Object.keys(original.users), ...Object.keys(config.users)]);
    return [...ids]
      .map((id): Row => {
        const now = config.users[id];
        const was = original.users[id];
        return now
          ? {
              id,
              access: now,
              state: !was
                ? 'new'
                : JSON.stringify(was) !== JSON.stringify(now) ||
                    hasAi(was, id, originalGrants) !== hasAi(now, id, grants)
                  ? 'edited'
                  : undefined,
            }
          : { id, access: was!, state: 'removed' };
      })
      .sort((a, b) => a.access.login.localeCompare(b.access.login));
  }, [config, original, grants, originalGrants]);

  const main = useRef<HTMLDivElement>(null);
  const mainWidth = useElementWidth(main);
  const heightRem = useMemo(() => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    // Before the first measure: a 50rem desktop list, a 22rem phone list.
    const width = mainWidth ? mainWidth / rem : phone ? 22 : 50;
    return phone ? phoneRowHeights(width) : rowHeights(width);
  }, [mainWidth, phone]);
  const people = Object.values(config.users);
  // Accessible names say which number is which ("German: 1 manager, 2 people").
  const plural = (count: number, one: string, many: string) =>
    `${count} ${count === 1 ? one : many}`;
  const peopleCount = (count: number) => plural(count, 'person', 'people');
  const languageRow = (id: string, label: string, managers: number | undefined, count: number) => ({
    id,
    label,
    counts: [managers, count],
    title:
      managers === undefined
        ? `${label}: ${peopleCount(count)}`
        : `${label}: ${plural(managers, 'manager', 'managers')}, ${peopleCount(count)}`,
  });
  const sections: CountSection[] = [
    {
      rows: [
        {
          id: 'all',
          label: 'Everyone',
          counts: [people.length],
          title: `Everyone: ${peopleCount(people.length)}`,
        },
      ],
    },
    {
      title: 'Role',
      captions: ['People'],
      rows: roles.map((role) => {
        const count = people.filter((access) => access.role === role).length;
        return {
          id: role,
          label: roleGroups[role],
          counts: [count],
          title: `${roleGroups[role]}: ${peopleCount(count)}`,
        };
      }),
    },
    {
      title: 'Language',
      captions: ['Managers', 'People'],
      rows: [
        // No managers for English: an empty cell, not a dimmed 0.
        languageRow(
          'english',
          'English only',
          undefined,
          people.filter((access) => matchesLanguage(access, 'english')).length,
        ),
        ...others.map((lang) =>
          languageRow(
            lang,
            languageLabel(lang),
            people.filter((access) => access.manages?.includes(lang)).length,
            people.filter((access) => matchesLanguage(access, lang)).length,
          ),
        ),
      ],
    },
  ];

  const query = search.trim().toLowerCase();
  const shown = rows.filter(
    (row) =>
      (role === 'all' || row.access.role === role) &&
      matchesLanguage(row.access, lang) &&
      (!query || row.access.login.toLowerCase().includes(query) || row.id.includes(query)),
  );
  const language = lang === 'all' || lang === 'english' ? undefined : lang;

  const add = (
    <AddPerson
      config={config}
      language={language}
      disabled={draft.busy}
      onAdd={(id, access) => {
        draft.add(id, access);
        everyone();
        setSearch('');
        setOpen(id);
      }}
      onLookup={draft.lookup}
      onError={onError}
    />
  );
  const searchField = (
    <input
      type="search"
      className={styles.field}
      aria-label="Search login or ID"
      placeholder="Search login or ID"
      value={search}
      onChange={(event) => setSearch(event.target.value)}
    />
  );

  return (
    <div className={styles.split}>
      {compact ? (
        <div className={styles.phoneFilters}>
          <select
            className={styles.field}
            aria-label="Role"
            value={role}
            onChange={(event) => setRole(event.target.value as Role | 'all')}
          >
            <option value="all">All roles ({people.length})</option>
            {sections[1]!.rows.map((row) => (
              <option key={row.id} value={row.id}>
                {row.label} ({row.counts[0]})
              </option>
            ))}
          </select>
          <select
            className={styles.field}
            aria-label="Language"
            value={lang}
            onChange={(event) => setLang(event.target.value as LanguageFilter)}
          >
            <option value="all">All languages</option>
            {sections[2]!.rows.map((row) => (
              <option key={row.id} value={row.id}>
                {row.label} ({row.counts[1]})
              </option>
            ))}
          </select>
        </div>
      ) : (
        // Two lists, so a role and a language can be chosen together; the chosen row again clears it.
        <div className={styles.rail} role="group" aria-label="Filter the team">
          <CountList
            label="Role"
            sections={sections.slice(0, 2)}
            columns={2}
            value={role === 'all' && lang !== 'all' ? null : role}
            onChange={(id) => {
              if (id === 'all') everyone();
              else setRole(id === role ? 'all' : (id as Role));
            }}
          />
          <CountList
            label="Language"
            sections={sections.slice(2)}
            columns={2}
            value={lang}
            onChange={(id) => setLang(id === lang ? 'all' : (id as LanguageFilter))}
          />
        </div>
      )}
      <div ref={main} className={styles.main}>
        <div className={styles.tools}>
          <div className={styles.toolsStart}>
            {searchField}
            {add}
          </div>
          {saveGroup}
        </div>
        {!shown.length ? (
          <p className={styles.empty} role="status">
            No one matches.{' '}
            <button
              type="button"
              className={styles.link}
              onClick={() => {
                everyone();
                setSearch('');
              }}
            >
              Clear filters
            </button>
          </p>
        ) : (
          <div
            className={styles.people}
            role="table"
            aria-label="Team"
            aria-rowcount={shown.length + 1}
          >
            {!phone && (
              <div className={styles.personHead} role="row">
                <span role="columnheader">GitHub account</span>
                <span role="columnheader">Role</span>
                <span role="columnheader">Languages</span>
                <span role="columnheader">Manages</span>
                <span role="columnheader">
                  <span className="sr-only">Edit</span>
                </span>
              </div>
            )}
            {/* One fixed-height row per person in a bounded window (VirtualList); the person
                editor is a popover anchored to its row's button and follows it while scrolling. */}
            <VirtualList
              className={styles.peopleList}
              role="rowgroup"
              label="People"
              items={shown}
              itemKey={(row) => row.id}
              heightRem={heightRem}
              reveal={open ? shown.findIndex((row) => row.id === open) : undefined}
              renderItem={(row) => (
                <PersonRow
                  row={row}
                  phone={phone}
                  open={open === row.id}
                  onOpen={(value) => setOpen(value ? row.id : null)}
                  last={row.access.role === 'maintainer' && maintainerCount(config) === 1}
                  original={original}
                  busy={draft.busy}
                  update={update}
                  ai={grants && { granted: hasAi(row.access, row.id, grants), set: draft.setGrant }}
                />
              )}
            />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Row heights for the virtual list, from the list's measured width (in rem, so the UI scale is
 * included): one 2rem line, or taller when a cell's words need more lines at its column's width
 * (the `--person-cols` template: four fr columns with minimums, a 6rem end column, 0.75rem gaps).
 * About 2.6 characters per rem of column (13px Arial), calibrated on the 100-125 render matrix.
 */
const lines = (text: string, perLine: number) =>
  Math.max(1, Math.ceil(text.length / Math.max(1, perLine)));
const charsPerRem = 2.6;
function rowHeights(widthRem: number) {
  const columns = [
    [1.4, 8],
    [0.7, 5.5],
    [1.3, 6],
    [1, 5],
  ].map(([fr, min]) => Math.max(min!, ((widthRem - 6 - 3 - 1.25) * fr!) / 4.4) * charsPerRem);
  return (row: Row) => {
    const { access, id } = row;
    const needed = Math.max(
      lines(`${access.login} ID ${id}`, columns[0]!),
      lines(languageWords(access), columns[2]!),
      lines((access.manages ?? []).map(languageLabel).join(', '), columns[3]!),
    );
    // One line is the 2rem row; each further line adds the text's own line height (about 1rem).
    return 2 + (needed - 1);
  };
}
function phoneRowHeights(widthRem: number) {
  const perLine = (widthRem - 0.75) * charsPerRem;
  return (row: Row) => {
    const manages = (row.access.manages ?? []).map(languageLabel).join(', ');
    const text = languageWords(row.access) + (manages ? ` · manages ${manages}` : '');
    return 0.625 + 1.375 + lines(text, perLine) * 1.25;
  };
}

function PersonRow({
  row,
  phone,
  open,
  onOpen,
  last,
  original,
  busy,
  update,
  ai,
}: {
  row: Row;
  phone: boolean;
  open: boolean;
  onOpen(open: boolean): void;
  last: boolean;
  original: Permissions;
  busy: boolean;
  update(id: string, access: Access | undefined): void;
  ai?: AiTick;
}) {
  const { id, access, state } = row;
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const manages = (access.manages ?? []).map(languageLabel).join(', ');
  const stateText =
    state === 'new' ? 'New' : state === 'edited' ? 'Edited' : state === 'removed' ? 'Removed' : '';
  const editor = (close: (restoreFocus?: boolean) => void) => (
    <PersonEditor
      id={id}
      access={access}
      last={last}
      ai={ai}
      onChange={(next) => update(id, next)}
      onRemove={() => {
        update(id, undefined);
        close();
      }}
      close={close}
    />
  );
  const undo =
    state === 'removed' ? (
      <button
        type="button"
        className={styles.link}
        disabled={busy}
        onClick={() => update(id, original.users[id])}
      >
        Undo
      </button>
    ) : null;
  if (phone)
    return (
      <div className={styles.personPhone} role="row" data-state={state}>
        {state === 'removed' ? (
          <div className={styles.phoneSummary}>
            <PhoneSummary access={access} manages={manages} />
            <span className={styles.rowState}>Removed {undo}</span>
          </div>
        ) : (
          <>
            {/* Phones: the row is the anchor, so the editor opens directly under it (the
                popover's anchored mode never flips above the row), spanning the page width. */}
            <button
              ref={setAnchor}
              type="button"
              className={styles.phoneTrigger}
              aria-label={`Edit ${access.login}`}
              aria-haspopup="dialog"
              aria-expanded={open}
              disabled={busy}
              onClick={() => onOpen(!open)}
            >
              <PhoneSummary access={access} manages={manages} state={stateText} />
            </button>
            {anchor && !busy && (
              <Popover
                label={`Edit ${access.login}`}
                anchorElement={anchor}
                rowAnchor={{ minBelow: editorMinBelow() }}
                clearTop={appHeaderBottom}
                open={open}
                onOpenChange={onOpen}
              >
                {(close) => (
                  <PersonEditor
                    id={id}
                    access={access}
                    last={last}
                    ai={ai}
                    takeFocus
                    onChange={(next) => update(id, next)}
                    onRemove={() => {
                      update(id, undefined);
                      close();
                    }}
                    close={close}
                  />
                )}
              </Popover>
            )}
          </>
        )}
      </div>
    );
  return (
    <div className={styles.person} role="row" data-state={state}>
      <span role="cell" className={styles.account}>
        <a
          href={`https://github.com/${encodeURIComponent(access.login)}`}
          target="_blank"
          rel="noreferrer"
        >
          {access.login}
        </a>
        <small>ID {id}</small>
      </span>
      <span role="cell">{roleLabels[access.role]}</span>
      <span role="cell">{languageWords(access)}</span>
      <span role="cell">{manages}</span>
      <span role="cell" className={styles.rowEnd}>
        {stateText && <span className={styles.rowState}>{stateText}</span>}
        {undo ??
          (busy ? (
            // A save on its way replaces the draft with what was stored: no edits until it ends.
            <button
              type="button"
              className={styles.edit}
              aria-label={`Edit ${access.login}`}
              disabled
            >
              Edit
            </button>
          ) : (
            <Popover
              label={`Edit ${access.login}`}
              triggerLabel={`Edit ${access.login}`}
              trigger="Edit"
              className={styles.edit}
              width={400}
              open={open}
              onOpenChange={onOpen}
            >
              {editor}
            </Popover>
          ))}
      </span>
    </div>
  );
}

function PhoneSummary({
  access,
  manages,
  state,
}: {
  access: Access;
  manages: string;
  state?: string;
}) {
  return (
    <>
      <span className={styles.phoneLine}>
        <strong>{access.login}</strong>
        <span>
          {state && <span className={styles.rowState}>{state} · </span>}
          {roleLabels[access.role]}
        </span>
      </span>
      <span className={styles.phoneLanguages}>
        {languageWords(access)}
        {manages && ` · manages ${manages}`}
      </span>
    </>
  );
}

/** The AI drafting tick of one person (absent while the Worker does not send grants). */
interface AiTick {
  granted: boolean;
  set(id: string, granted: boolean): void;
}

/** The person editor: edits the local draft at once; Done closes it. */
function PersonEditor({
  id,
  access,
  last,
  ai,
  takeFocus = false,
  onChange,
  onRemove,
  close,
}: {
  id: string;
  access: Access;
  last: boolean;
  ai?: AiTick;
  /** An anchored (phone) editor takes focus itself: its trigger is the row, not a popover button. */
  takeFocus?: boolean;
  onChange(next: Access): void;
  onRemove(): void;
  close(restoreFocus?: boolean): void;
}) {
  // Each role's languages while this editor is open: trying another role and back loses none.
  const byRole = useRef<Partial<Record<Role, Access>>>({});
  const setRole = (role: Role) => {
    if (role === access.role) return;
    byRole.current[access.role] = access;
    onChange(
      byRole.current[role] ?? {
        login: access.login,
        role,
        ...(role === 'translator' ? { languages: [] } : {}),
      },
    );
  };
  const assigned = access.languages ?? [];
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takeFocus) root.current?.querySelector<HTMLElement>('[aria-pressed=true]')?.focus();
    // Once, as the editor opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={root} className={styles.personEditor}>
      <div className={styles.editorHead}>
        <strong>{access.login}</strong>
        <small>ID {id}</small>
        {last && <small>Last maintainer</small>}
        <a
          href={`https://github.com/${encodeURIComponent(access.login)}`}
          target="_blank"
          rel="noreferrer"
        >
          GitHub profile
        </a>
      </div>
      <Segmented
        className={styles.roleSwitch}
        label={`Role for ${access.login}`}
        value={access.role}
        onChange={setRole}
        options={roles.map((role) => ({
          value: role,
          label: roleLabels[role],
          disabled: last && role !== 'maintainer',
        }))}
      />
      {access.role === 'maintainer' && (
        <p className={styles.editorNote}>Maintainers work in every language and manage the team.</p>
      )}
      {access.role === 'translator' && (
        <div className={styles.translates} role="group" aria-label={`${access.login}: languages`}>
          <span>Language</span>
          <span>Translates</span>
          <span>Manages</span>
          {languages.map((lang) => {
            const translates = assigned.includes(lang);
            return (
              <div key={lang} className={styles.translatesRow}>
                <span>{languageLabel(lang)}</span>
                <input
                  type="checkbox"
                  aria-label={`${access.login}: ${languageLabel(lang)}`}
                  checked={translates}
                  onChange={(event) =>
                    onChange(
                      translatorAccess(
                        access,
                        event.target.checked
                          ? languages.filter((value) => value === lang || assigned.includes(value))
                          : assigned.filter((value) => value !== lang),
                      ),
                    )
                  }
                />
                <input
                  type="checkbox"
                  aria-label={`${access.login} manages ${languageLabel(lang)}`}
                  checked={access.manages?.includes(lang) ?? false}
                  disabled={lang === 'en' || !translates}
                  onChange={(event) =>
                    onChange(
                      translatorAccess(
                        access,
                        assigned,
                        event.target.checked
                          ? [...(access.manages ?? []), lang]
                          : (access.manages ?? []).filter((value) => value !== lang),
                      ),
                    )
                  }
                />
              </div>
            );
          })}
        </div>
      )}
      {(access.role === 'editor' || access.role === 'trial') && (
        <>
          <p className={styles.editorNote}>Edits English. Also edits:</p>
          <div
            className={styles.languageGrid}
            role="group"
            aria-label={`${access.login}: languages`}
          >
            {others.map((lang) => (
              <label key={lang}>
                <input
                  type="checkbox"
                  aria-label={`${access.login}: ${languageLabel(lang)}`}
                  checked={assigned.includes(lang)}
                  onChange={(event) =>
                    onChange({
                      ...access,
                      languages: event.target.checked
                        ? others.filter((value) => value === lang || assigned.includes(value))
                        : assigned.filter((value) => value !== lang),
                    })
                  }
                />
                {languageLabel(lang)}
              </label>
            ))}
          </div>
        </>
      )}
      {access.role === 'trial' && <TrialChanges login={access.login} onOpen={() => close(false)} />}
      {ai && (
        <label className={styles.aiTick}>
          <input
            type="checkbox"
            aria-label={`${access.login}: AI drafting`}
            checked={ai.granted}
            disabled={access.role === 'maintainer'}
            onChange={(event) => ai.set(id, event.target.checked)}
          />
          AI drafting (own key)
          {access.role === 'maintainer' && (
            <span className={styles.muted}>· always for maintainers</span>
          )}
        </label>
      )}
      <div className={styles.editorActions}>
        <button type="button" className={styles.remove} disabled={last} onClick={onRemove}>
          Remove from team
        </button>
        <button type="button" className={styles.button} onClick={() => close()}>
          Done
        </button>
      </div>
    </div>
  );
}

/** A trial editor's saved, unpublished changes, opened as their "Trial editor changes" worklist. */
function TrialChanges({ login, onOpen }: { login: string; onOpen(): void }) {
  const data = useDataStore((state) => state.data);
  const navigate = useNavigate();
  const [group, setGroup] = useState<TrialGroup | null | undefined>();
  useEffect(() => {
    if (!data) return;
    let live = true;
    void import('../queue/trialChanges')
      .then(({ trialChangeGroups }) => trialChangeGroups(data))
      .then(
        (groups) => live && setGroup(groups.find((entry) => entry.login === login) ?? null),
        () => live && setGroup(null),
      );
    return () => {
      live = false;
    };
  }, [data, login]);
  const count = group?.items.length ?? 0;
  return (
    <p className={styles.editorNote}>
      <button
        type="button"
        className={styles.link}
        disabled={!count}
        onClick={() => {
          if (!group?.items.length) return;
          const target = startQueue({
            source: 'trial-changes',
            scope: 'shown',
            items: group.items,
            first: group.items[0]!,
            origin: { path: '/management/team', restore: { login } },
            focus: true,
          });
          onOpen();
          void navigate(target.to, { state: target.state });
        }}
      >
        Open their saved changes as a worklist
      </button>{' '}
      <span className={styles.muted}>
        {group === undefined ? 'Loading…' : count ? `${count}` : 'None waiting'}
      </span>
    </p>
  );
}

/** Add person: one field and an explicit role; a language filter preselects its translator. */
function AddPerson({
  config,
  language,
  disabled,
  onAdd,
  onLookup,
  onError,
}: {
  config: Permissions;
  language: Lang | undefined;
  disabled: boolean;
  onAdd(id: string, access: Access): void;
  onLookup(running: boolean): void;
  /** Says why nobody was added when the form has closed meanwhile. */
  onError(message: string): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      label="Add person"
      trigger="Add person"
      className={styles.button}
      width={460}
      open={open}
      onOpenChange={(value) => !disabled && setOpen(value)}
    >
      {(close) => (
        <AddPersonForm
          config={config}
          language={language}
          onAdd={(id, access) => {
            close(false);
            onAdd(id, access);
          }}
          onLookup={onLookup}
          onError={onError}
        />
      )}
    </Popover>
  );
}

function AddPersonForm({
  config,
  language,
  onAdd,
  onLookup,
  onError,
}: {
  config: Permissions;
  language: Lang | undefined;
  onAdd(id: string, access: Access): void;
  onLookup(running: boolean): void;
  onError(message: string): void;
}) {
  const [login, setLogin] = useState('');
  const [role, setRole] = useState<Role | null>(language ? 'translator' : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    focusOnOpen(field.current, field.current?.form?.querySelector('button'));
  }, []);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!role) return;
    setBusy(true);
    setError(null);
    onLookup(true);
    try {
      const account = await resolveGitHubLogin(login);
      if (config.users[String(account.id)])
        throw new Error(`${account.login} is already on the team. Edit their row instead.`);
      onAdd(String(account.id), {
        login: account.login,
        role,
        ...(role === 'translator' ? { languages: language ? [language] : [] } : {}),
      });
    } catch (cause) {
      if (field.current) setError(errorMessage(cause));
      else onError(`${login} was not added. ${errorMessage(cause)}`);
    } finally {
      setBusy(false);
      onLookup(false);
    }
  }
  return (
    <form className={styles.addForm} onSubmit={(event) => void submit(event)}>
      <input
        ref={field}
        required
        className={styles.field}
        autoComplete="off"
        aria-label="GitHub login"
        placeholder="GitHub login"
        value={login}
        onChange={(event) => setLogin(event.target.value)}
      />
      <Segmented<Role>
        className={styles.roleSwitch}
        label="Role"
        value={role ?? ('' as Role)}
        onChange={setRole}
        options={roles.map((value) => ({
          value,
          label:
            value === 'translator' && language
              ? `Translator · ${languageLabel(language)}`
              : roleLabels[value],
        }))}
      />
      {error && <InlineAlert>{error}</InlineAlert>}
      <div className={styles.editorActions}>
        <span className={styles.muted}>{role ? '' : 'Choose a role.'}</span>
        <button type="submit" className={styles.primary} disabled={busy || !role || !login.trim()}>
          {busy ? 'Adding…' : 'Add'}
        </button>
      </div>
    </form>
  );
}

/**
 * The phone editor's usable minimum under its row (head, role switch, about three language rows,
 * and the Remove / Done footer); with less room it opens above the row instead.
 */
function editorMinBelow(): number {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return 17 * rem;
}
/** The app header's lower edge: an editor above its row never covers it. */
function appHeaderBottom(): number {
  return Math.max(0, document.querySelector('header')?.getBoundingClientRect().bottom ?? 0);
}
