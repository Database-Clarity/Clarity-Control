import { useEffect, useMemo, useRef, useState, type ReactNode, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import type { MenuUser } from './links';
import { driftTabQuery, laptopQuery, managementTabQuery, useMedia } from '../../ui/useMedia';
import {
  CompendiumBadge,
  CompendiumWarmup,
  useCompendiumCount,
} from '../compendium/CompendiumBadge';
import { workspaceMenu, workspacePath, type NavLink } from './links';
import { TabLabel } from './TabLabel';
import { ShellOverlay } from './ShellOverlay';
import { AccountPicture, useIdentity } from './IdentityMenu';
import { GearIcon } from './SettingsButton';
import { ReportsEntry, ReportsMenuRow } from '../reports/pane/ReportsEntry';
import { useAuthStore } from '../../stores/auth';
import styles from './WorkspaceTabs.module.scss';

/**
 * Whether the header may load the live Compendium sheet: never for translators (their Compendium
 * tab shows only the snapshot saved with the English, owner 2026-11-10), and not before sign-in
 * settles, when a returning translator still looks signed out.
 */
function useLoadsLiveCompendium(user: MenuUser | null | undefined) {
  // Read from the store too: a parent's `user` prop can trail the settled sign-in by a render.
  const settled = useAuthStore((state) => !state.loading && state.user?.role !== 'translator');
  return settled && user?.role !== 'translator';
}

/**
 * Workspace tab list for a role: Translations folds into More at laptop widths; on wide screens
 * Bungie drift, then Management, move out of More into the tabs (each only from its measured
 * width, where it fits without shrinking the finder or another tab).
 */
export function useWorkspaceItems(user: MenuUser | null | undefined) {
  const laptop = useMedia(laptopQuery);
  const driftTab = useMedia(driftTabQuery);
  const managementTab = useMedia(managementTabQuery);
  return useMemo(() => {
    const menu = workspaceMenu(user);
    let { primary, more } = menu;
    if (driftTab) {
      const promoted = more.filter(
        ({ to }) => to === '/drift' || (managementTab && to === '/management'),
      );
      primary = [...primary, ...promoted];
      more = more.filter((link) => !promoted.includes(link));
    }
    if (!laptop) return { primary, more };
    const folded = primary.filter(({ to }) => to === '/translations');
    // A role without a More menu keeps Translations as a tab: folding would invent a menu.
    if (!folded.length || !more.length) return { primary, more };
    return {
      primary: primary.filter(({ to }) => to !== '/translations'),
      more: [...folded, ...more],
    };
  }, [user, laptop, driftTab, managementTab]);
}

/**
 * Routed workspace tabs: links with aria-current, not ARIA tabs (they navigate, they do not swap
 * panels). Secondary workspaces sit behind More, a menu with roving arrow keys. A tab returns to
 * the page you last had open in that workspace.
 */
export function WorkspaceTabs({
  user,
  pathname,
  routeFor,
}: {
  user: MenuUser | null | undefined;
  pathname: string;
  routeFor(to: string): string;
}) {
  const { primary, more } = useWorkspaceItems(user);
  const count = useCompendiumCount(useLoadsLiveCompendium(user));
  const current = workspacePath(pathname);
  return (
    <WorkspaceTabsView
      primary={primary}
      more={more}
      current={current}
      pathname={pathname}
      routeFor={routeFor}
      warmup={<CompendiumWarmup />}
      badge={<CompendiumBadge count={count} className={styles.badge} />}
      reports={
        <ReportsEntry
          key="reports"
          to={routeFor('/reports')}
          current={current === '/reports'}
          className={styles.tab}
          badgeClassName={styles.badge}
        />
      }
    />
  );
}

export function WorkspaceTabsView({
  primary,
  more,
  current,
  pathname,
  routeFor,
  warmup,
  badge,
  reports,
}: {
  primary: NavLink[];
  more: NavLink[];
  current: string;
  pathname: string;
  routeFor(to: string): string;
  warmup?: ReactNode;
  badge?: ReactNode;
  reports?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const inMore = more.some(({ to }) => to === current);
  useEffect(() => setOpen(false), [pathname]);
  const focusItem = (index: number) => {
    const items = menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (!items?.length) return;
    items[(index + items.length) % items.length]?.focus();
  };
  const menuKeys = (event: KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') focusItem(index + 1);
    else if (event.key === 'ArrowUp') focusItem(index - 1);
    else if (event.key === 'Home') focusItem(0);
    else if (event.key === 'End') focusItem(-1);
    else return;
    event.preventDefault();
  };
  const tab = ({ to, label }: NavLink) => (
    <li key={to}>
      <Link
        to={routeFor(to)}
        className={styles.tab}
        aria-current={current === to ? 'page' : undefined}
      >
        <TabLabel>{label}</TabLabel>
        {to === '/compendium' && badge}
      </Link>
    </li>
  );
  // Reports sits after the Compendium tab (or the last tab for roles without one).
  const reportsAfter = primary.some(({ to }) => to === '/compendium')
    ? '/compendium'
    : primary.at(-1)?.to;
  return (
    <nav aria-label="Workspaces" className={styles.tabs}>
      {warmup}
      <ul>
        {primary.map((link) => (link.to === reportsAfter ? [tab(link), reports] : tab(link)))}
        {more.length > 0 && (
          <li>
            <button
              ref={moreButton}
              type="button"
              className={styles.tab}
              aria-haspopup="menu"
              aria-expanded={open}
              aria-current={inMore ? 'page' : undefined}
              onClick={() => setOpen((value) => !value)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' && !open) {
                  event.preventDefault();
                  setOpen(true);
                }
              }}
            >
              <TabLabel>More</TabLabel>
              <span className={styles.caret} aria-hidden="true" />
            </button>
            <ShellOverlay
              open={open}
              onClose={() => setOpen(false)}
              label="More workspaces"
              anchorRef={moreButton}
              width={200}
              modal={false}
            >
              <div ref={menu} role="menu" aria-label="More workspaces" onKeyDown={menuKeys}>
                {more.map(({ to, label }, index) => (
                  <Link
                    key={to}
                    role="menuitem"
                    to={routeFor(to)}
                    className={styles.item}
                    aria-current={current === to ? 'page' : undefined}
                    data-autofocus={index === 0 ? '' : undefined}
                    onClick={() => setOpen(false)}
                  >
                    {label}
                  </Link>
                ))}
              </div>
            </ShellOverlay>
          </li>
        )}
      </ul>
    </nav>
  );
}

/**
 * The phone's Clarity menu: every offered workspace as a row, then, under a rule, Settings and the
 * account (both leave the phone header so the title has room), then Fullscreen where the device
 * offers it. Settings and the account sheet return focus to the Clarity mark when they close.
 */
export function WorkspaceList({
  user,
  pathname,
  routeFor,
  onNavigate,
  onSettings,
  onAccount,
}: {
  user: MenuUser | null | undefined;
  pathname: string;
  routeFor(to: string): string;
  onNavigate(): void;
  /** Phones: opens Settings. */
  onSettings?(): void;
  /** Phones: opens the Account sheet. */
  onAccount?(): void;
}) {
  const { primary, more } = workspaceMenu(user);
  const count = useCompendiumCount(useLoadsLiveCompendium(user));
  const current = workspacePath(pathname);
  return (
    <WorkspaceListView
      links={[...primary, ...more]}
      current={current}
      routeFor={routeFor}
      onNavigate={onNavigate}
      warmup={<CompendiumWarmup />}
      badge={<CompendiumBadge count={count} className={styles.badge} />}
      reports={
        <ReportsMenuRow
          to={routeFor('/reports')}
          current={current === '/reports'}
          className={styles.row}
          badgeClassName={styles.badge}
          onNavigate={onNavigate}
        />
      }
      account={
        onSettings && onAccount && <AccountRows onSettings={onSettings} onAccount={onAccount} />
      }
    />
  );
}

export function WorkspaceListView({
  links,
  current,
  routeFor,
  onNavigate,
  warmup,
  badge,
  reports,
  account,
}: {
  links: NavLink[];
  current: string;
  routeFor(to: string): string;
  onNavigate(): void;
  warmup?: ReactNode;
  badge?: ReactNode;
  reports?: ReactNode;
  account?: ReactNode;
}) {
  return (
    <>
      <nav aria-label="Workspaces" className={styles.list}>
        {warmup}
        {links.map(({ to, label }) => (
          <Link
            key={to}
            to={routeFor(to)}
            className={styles.row}
            aria-current={current === to ? 'page' : undefined}
            onClick={onNavigate}
          >
            {label}
            {to === '/compendium' && badge}
          </Link>
        ))}
        {reports}
      </nav>
      {account}
    </>
  );
}

function AccountRows({ onSettings, onAccount }: { onSettings(): void; onAccount(): void }) {
  const { user, summary, dataError } = useIdentity();
  const pictured = summary.tone === 'ok' && user;
  const problem = summary.tone === 'error' || dataError;
  return (
    <div className={styles.account}>
      <div role="group" aria-label="Settings and account">
        <button type="button" className={styles.row} aria-haspopup="dialog" onClick={onSettings}>
          <span className={styles.lead}>
            <GearIcon className={styles.icon} />
            Settings
          </span>
        </button>
        <button
          type="button"
          className={styles.row}
          data-identity-row
          data-tone={summary.tone}
          aria-haspopup="dialog"
          aria-label={`Account: ${summary.detail}${dataError ? ` (cannot load editor data)` : ''}`}
          onClick={onAccount}
        >
          <span className={styles.lead}>
            {/* Both take the same width, so the words never move when the state changes. */}
            {pictured ? (
              <AccountPicture id={user.id} login={user.login} />
            ) : (
              <PersonIcon className={styles.icon} />
            )}
            {summary.label}
          </span>
          {pictured ? (
            <span className={styles.role}>{user.role ?? 'no editing role'}</span>
          ) : (
            problem && (
              <span className={styles.problem}>
                {summary.tone === 'error' ? summary.detail : 'Cannot load editor data'}
              </span>
            )
          )}
        </button>
      </div>
      <FullscreenRow />
    </div>
  );
}

/** The account without a picture, in the same filled 24px style as the Settings gear. */
export function PersonIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" className={className}>
      <path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm0 2c-3 0-9 1.5-9 4.5V21h18v-2.5c0-3-6-4.5-9-4.5Z" />
    </svg>
  );
}

/**
 * Fullscreen for Android touch devices: iPhone Safari has no page fullscreen (fullscreenEnabled
 * is false), and a fine pointer means a desktop, so it stays out there.
 */
function FullscreenRow() {
  const touch = useMedia('(pointer: coarse)');
  const [fullscreen, setFullscreen] = useState(() => Boolean(document.fullscreenElement));
  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  if (!touch || !document.fullscreenEnabled) return null;
  const toggle = () => {
    const action = document.fullscreenElement
      ? document.exitFullscreen()
      : document.documentElement.requestFullscreen();
    // A refused request (an embedding page's policy) leaves the menu as it was.
    void action.catch(() => {});
  };
  return (
    <button type="button" className={styles.row} data-fullscreen-row onClick={toggle}>
      <span className={styles.lead}>
        <FullscreenIcon className={styles.icon} exit={fullscreen} />
        {fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
      </span>
    </button>
  );
}

/** The same filled 24px style as the Settings gear: corner arrows out to enter, in to leave. */
function FullscreenIcon({ className, exit }: { className?: string; exit: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" className={className}>
      <path
        d={
          exit
            ? 'M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z'
            : 'M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z'
        }
      />
    </svg>
  );
}
