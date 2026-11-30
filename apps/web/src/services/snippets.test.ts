import { beforeEach, expect, it, vi } from 'vitest';
import {
  getPersonalSnippets,
  getTeamSnippets,
  loadEditorSnippets,
  saveTeamSnippet,
  SnippetConflictError,
} from './snippets';
import { apiRequest } from './apiAuth';
vi.mock('./apiAuth', () => ({
  apiRequest: vi.fn(),
  failure: async () => {
    throw new Error('HTTP failure');
  },
}));
const call = vi.mocked(apiRequest);
beforeEach(() => {
  call.mockReset();
});
it('leaves the custom lists empty for HTTP, network, or malformed data failures', async () => {
  for (const response of [
    new Response('{}', { status: 503 }),
    Response.json({ snippets: [{ snippet: {}, revision: null }] }),
  ]) {
    call.mockResolvedValue(response);
    const result = await loadEditorSnippets();
    expect(result.mine).toEqual([]);
    expect(result.team).toEqual([]);
  }
  call.mockRejectedValue(new Error('offline'));
  expect((await loadEditorSnippets()).mine).toEqual([]);
  await expect(getPersonalSnippets()).rejects.toThrow('offline');
});
it('loads all 101 team snippets', async () => {
  const snippets = Array.from({ length: 101 }, (_, n) => ({
    id: `team:${n}`,
    label: `Bonus ${n}`,
    template: 'Bonus {{1:10}}',
  }));
  call.mockResolvedValue(Response.json({ team: { v: 1, snippets } }));
  expect((await getTeamSnippets()).team.snippets).toEqual(snippets);
});
it('keeps the team list available when personal storage fails', async () => {
  const snippets = [{ id: 'team:editor-note', label: 'Editor note', template: '// {{1:note}}' }];
  call.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  call.mockResolvedValueOnce(Response.json({ team: { v: 1, snippets } }));
  expect(await loadEditorSnippets()).toEqual({ mine: [], team: snippets });
});
it('preserves conflict information for management callers', async () => {
  call.mockResolvedValue(Response.json({ id: 'team:1', head: null }, { status: 409 }));
  await expect(saveTeamSnippet({ id: 'team:1', base: null, next: null })).rejects.toBeInstanceOf(
    SnippetConflictError,
  );
});
