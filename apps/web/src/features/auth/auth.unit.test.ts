import { describe, expect, it, vi } from 'vitest';
import { completeCallback } from './AuthCallback';
import type { Me } from '../../services/api';
import { canEditLanguage, canEditTooltipFields, canPushLive } from './permissions';

describe("AuthCallback", () => {
function dependencies(overrides: { setSession?: (token: string) => void; pending?: boolean } = {}) {
  return {
    consumePendingSignIn: vi.fn(() => overrides.pending ?? true),
    setSession: vi.fn(overrides.setSession ?? (() => undefined)),
    takeReturnPath: vi.fn(() => '/t/12345?lang=de'),
  };
}


describe('completeCallback', () => {
  it('stores the session and returns to the remembered route', () => {
    const deps = dependencies();
    const outcome = completeCallback(new URLSearchParams('session=token&client=nonce'), deps);
    expect(deps.consumePendingSignIn).toHaveBeenCalledWith('nonce');
    expect(deps.setSession).toHaveBeenCalledWith('token');
    expect(outcome).toEqual({ kind: 'signed-in', to: '/t/12345?lang=de' });
    expect(JSON.stringify(outcome)).not.toContain('token');
  });
  it('keeps the error behaviour and leaves the remembered route alone', () => {
    const deps = dependencies();
    expect(completeCallback(new URLSearchParams('error=denied'), deps)).toEqual({
      kind: 'error',
      message: 'denied',
    });
    expect(completeCallback(new URLSearchParams(''), deps)).toMatchObject({ kind: 'error' });
    expect(deps.setSession).not.toHaveBeenCalled();
    expect(deps.takeReturnPath).not.toHaveBeenCalled();
  });
  it('reports a storage failure without consuming the remembered route', () => {
    const deps = dependencies({
      setSession: () => {
        throw new Error('quota');
      },
    });
    const outcome = completeCallback(new URLSearchParams('session=token&client=nonce'), deps);
    expect(outcome).toMatchObject({ kind: 'error' });
    expect(deps.takeReturnPath).not.toHaveBeenCalled();
  });
  it('ignores a forged callback link that this browser did not start', () => {
    const deps = dependencies({ pending: false });
    const outcome = completeCallback(new URLSearchParams('session=attacker-token'), deps);
    expect(outcome).toMatchObject({ kind: 'error' });
    expect(deps.setSession).not.toHaveBeenCalled();
    expect(deps.takeReturnPath).not.toHaveBeenCalled();
  });
});
});

describe("permissions", () => {
describe('role-aware UI permissions', () => {
  it.each(['maintainer', 'editor', 'trial', 'translator', null] as const)('gates %s', (role) => {
    const user: Me = { id: 1, login: 'user', role, languages: ['fr'] };
    expect(canEditTooltipFields(user)).toBe(
      role === 'maintainer' || role === 'editor' || role === 'trial',
    );
    expect(canEditLanguage(user, 'fr')).toBe(role !== null);
    expect(canEditLanguage({ ...user, languages: [] }, 'fr')).toBe(role === 'maintainer');
    expect(canEditLanguage(user, 'en')).toBe(role !== null && role !== 'translator');
    expect(canPushLive(user)).toBe(role === 'maintainer' || role === 'editor');
  });
  it('fails closed for missing users and translators without assigned languages', () => {
    expect(canEditLanguage(null, 'en')).toBe(false);
    expect(canPushLive(undefined)).toBe(false);
    expect(canEditLanguage({ role: 'translator' }, 'en')).toBe(false);
  });
});
});
