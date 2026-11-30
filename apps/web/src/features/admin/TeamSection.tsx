import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { languages, type Lang, type Permissions } from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import { errorMessage } from '../../services/http';
import { resolveGitHubLogin } from '../../services/permissions';
import { useDataStore } from '../../stores/data';
import { CountList, type CountSection } from '../../ui/CountList';
import { InlineAlert } from '../../ui/InlineAlert';
import { VirtualList } from '../../ui/VirtualList';
import { Popover } from '../../ui/Popover';
import { Segmented } from '../../ui/RightPane';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import { startQueue } from '../queue/start';
import type { TrialGroup } from '../queue/trialChanges';
import type { PermissionsDraft } from './AdminPage';
import {
  changeAccess,
  extraLanguages,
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

type Filter = 'all' | `role:${Role}` | 'english' | `lang:${Lang}`;
function matches(access: Access, filter: Filter): boolean {
  if (filter === 'all') return true;
  if (filter.startsWith('role:')) return access.role === filter.slice(5);
  if (filter === 'english')
    return access.role !== 'maintainer' && worksInEnglish(access) && !extraLanguages(access).length;
  return extraLanguages(access).includes(filter.slice(5) as Lang);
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
  const { config, original } = draft;
  const phone = useMedia(phoneQuery);
  // Below 1000px the filter list becomes two selects, so the people keep the width.
  const compact = useMedia('(max-width: 999px)');
  const [filter, setFilter] = useState<Filter>('all');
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
                : JSON.stringify(was) !== JSON.stringify(now)
                  ? 'edited'
                  : undefined,
            }
          : { id, access: was!, state: 'removed' };
      })
      .sort((a, b) => a.access.login.localeCompare(b.access.login));
  }, [config, original]);

  const people = Object.values(config.users);
  const sections: CountSection[] = [
    { rows: [{ id: 'all', label: 'Everyone', counts: [people.length] }] },
    {
      title: 'Role',
      captions: ['People'],
      rows: roles.map((role) => ({
        id: `role:${role}`,
        label: roleGroups[role],
        counts: [people.filter((access) => access.role === role).length],
      })),
    },
    {
      title: 'Language',
      captions: ['Managers', 'People'],
      rows: [
        {
          id: 'english',
          label: 'English only',
          // No managers for English: an empty cell, not a dimmed 0.
          counts: [undefined, people.filter((access) => matches(access, 'english')).length],
        },
        ...others.map((lang) => ({
          id: `lang:${lang}`,
          label: languageLabel(lang),
          counts: [
            people.filter((access) => access.manages?.includes(lang)).length,
            people.filter((access) => matches(access, `lang:${lang}`)).length,
          ],
        })),
      ],
    },
  ];

  const query = search.trim().toLowerCase();
  const shown = rows.filter(
    (row) =>
      matches(row.access, filter) &&
      (!query || row.access.login.toLowerCase().includes(query) || row.id.includes(query)),
  );
  const language = filter.startsWith('lang:') ? (filter.slice(5) as Lang) : undefined;

  const add = (
    <AddPerson
      config={config}
      language={language}
      disabled={draft.busy}
      onAdd={(id, access) => {
        update(id, access);
        setFilter('all');
        setSearch('');
        setOpen(id);
      }}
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
            value={filter.startsWith('role:') || filter === 'all' ? filter : 'all'}
            onChange={(event) => setFilter(event.target.value as Filter)}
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
            value={filter === 'english' || filter.startsWith('lang:') ? filter : 'all'}
            onChange={(event) => setFilter(event.target.value as Filter)}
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
        <CountList
          className={styles.rail}
          label="Filter the team"
          sections={sections}
          columns={2}
          value={filter}
          onChange={(id) => setFilter(id as Filter)}
        />
      )}
      <div className={styles.main}>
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
                setFilter('all');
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
              heightRem={phone ? phoneRowRem : rowRem}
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
 * Row heights for the virtual list: one 2rem line, or taller when the languages (or the login with
 * its ID) need a second or third line at the columns' width. Text never gets cut: a cell that needs
 * more lines than estimated still has the row's own line budget.
 */
const lines = (text: string, perLine: number) => Math.max(1, Math.ceil(text.length / perLine));
function rowRem(row: Row): number {
  const { access, id } = row;
  const needed = Math.max(
    lines(languageWords(access), 34),
    lines((access.manages ?? []).map(languageLabel).join(', '), 26),
    lines(`${access.login} ID ${id}`, 36),
  );
  return 0.75 + needed * 1.25;
}
function phoneRowRem(row: Row): number {
  const manages = (row.access.manages ?? []).map(languageLabel).join(', ');
  const text = languageWords(row.access) + (manages ? ` · manages ${manages}` : '');
  return 0.625 + 1.375 + lines(text, 34) * 1.25;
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
}: {
  row: Row;
  phone: boolean;
  open: boolean;
  onOpen(open: boolean): void;
  last: boolean;
  original: Permissions;
  busy: boolean;
  update(id: string, access: Access | undefined): void;
}) {
  const { id, access, state } = row;
  const manages = (access.manages ?? []).map(languageLabel).join(', ');
  const stateText =
    state === 'new' ? 'New' : state === 'edited' ? 'Edited' : state === 'removed' ? 'Removed' : '';
  const editor = (close: (restoreFocus?: boolean) => void) => (
    <PersonEditor
      id={id}
      access={access}
      last={last}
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
          <Popover
            label={`Edit ${access.login}`}
            className={styles.phoneTrigger}
            trigger={<PhoneSummary access={access} manages={manages} state={stateText} />}
            open={open}
            onOpenChange={onOpen}
          >
            {editor}
          </Popover>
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
        {undo ?? (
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
        )}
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

/** The person editor: edits the local draft at once; Done closes it. */
function PersonEditor({
  id,
  access,
  last,
  onChange,
  onRemove,
  close,
}: {
  id: string;
  access: Access;
  last: boolean;
  onChange(next: Access): void;
  onRemove(): void;
  close(restoreFocus?: boolean): void;
}) {
  const setRole = (role: Role) => {
    if (role === access.role) return;
    onChange({ login: access.login, role, ...(role === 'translator' ? { languages: [] } : {}) });
  };
  const assigned = access.languages ?? [];
  return (
    <div className={styles.personEditor}>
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
}: {
  config: Permissions;
  language: Lang | undefined;
  disabled: boolean;
  onAdd(id: string, access: Access): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover
      label="Add person"
      trigger="Add person"
      className={styles.button}
      width={340}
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
        />
      )}
    </Popover>
  );
}

function AddPersonForm({
  config,
  language,
  onAdd,
}: {
  config: Permissions;
  language: Lang | undefined;
  onAdd(id: string, access: Access): void;
}) {
  const [login, setLogin] = useState('');
  const [role, setRole] = useState<Role | null>(language ? 'translator' : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!role) return;
    setBusy(true);
    setError(null);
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
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={styles.addForm} onSubmit={(event) => void submit(event)}>
      <input
        autoFocus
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
