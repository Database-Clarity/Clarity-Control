import { currentCategoryKey } from '@clarity/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectFeedbackFinder } from './feedbackFinderProjection';
import { finderCategoryId } from './src/features/navigation/finderCategories';
import { finderSections, pickerEntries } from './src/features/reports/public/feedbackFinderCatalog';
import { generatorSource } from './src/services/generatorSource';
import { type ReportCatalog, reportCatalogUrl } from './src/services/reportCatalog';
import { createServer, type Server } from 'node:http';
import { readdirSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGuidanceMiddleware, reviewGuidancePlugin } from './reviewGuidanceMiddleware';
import { guidanceSchema } from './src/features/compendium/guidanceSchema';

describe("feedbackFinderProjection", () => {
const frame = 34498892;

const armour = 8507332;

const sourceCommit = 'a'.repeat(40);

const generators = {
  historical: '8b10cb988b3db5adaef26353907977344bf55ec7',
  renamed: 'f7c98f1a76aa121cbaacba2518cd9f05cc0d8ac9',
};

const armourIcon = '/common/destiny2_content/icons/b667fa414b7d70ed4fe8b34296c76cbb.jpg';


afterEach(() => vi.unstubAllGlobals());


it.each(['historical', 'renamed'] as const)(
  'projects the published exotic rows and reconciles live category filters (%s keys)',
  async (spelling) => {
    const key = spelling === 'renamed' ? currentCategoryKey : (id: string) => id;
    const generatorCommit = generators[spelling];
    const frameId = key('weapon-frame-exotic');
    const armourId = key('armor-trait-exotic');
    const items = {
      [frame]: {
        hash: frame,
        name: 'The Right Choice',
        icon: '/frame.png',
        categoryId: frameId,
        inGameDescription: 'Ricochet.',
        itemHash: 4129629253,
        itemName: 'Khvostov 7G-0X',
      },
      [armour]: {
        hash: armour,
        name: 'Chaotic Exchanger',
        icon: '/perk.png',
        categoryId: armourId,
        inGameDescription: 'Charge a Void grenade.',
        itemHash: 3261527845,
        itemName: 'Contraverse Hold',
        owners: [1906093346, 3261527845],
        ownerNames: { 1906093346: 'Contraverse Hold', 3261527845: 'Contraverse Hold' },
      },
    };
    const report: ReportCatalog = {
      v: 1,
      sourceCommit,
      generatorCommit,
      items: Object.fromEntries(
        Object.values(items).map(({ hash, name, icon, categoryId }) => [
          hash,
          {
            owner: hash,
            name,
            icon,
            category: categoryId,
            langs: ['en'],
            variant: 'base',
            type: '',
          },
        ]),
      ),
    };
    const categories = [
      { id: frameId, label: 'Raw frames', group: 'Weapons', order: 1 },
      { id: armourId, label: 'Raw armour', group: 'Armor', order: 2 },
    ];
    const root =
      'https://raw.githubusercontent.com/Database-Clarity/Description-data-generator/' +
      generatorCommit +
      '/templates/v2';
    const replies = new Map<string, unknown>([
      [reportCatalogUrl, report],
      [root + '/items.json', items],
      // That revision has no owner icons yet; the newest list does.
      [
        generatorSource + '/items.json',
        {
          [frame]: { ...items[frame], ownerIcons: { 4129629253: '/khvostov.jpg' } },
          [armour]: { ...items[armour], ownerIcons: { 1906093346: armourIcon } },
        },
      ],
      [root + '/categories.json', categories],
      [root + '/aliases.json', {}],
    ]);
    const fetch = vi.fn(async (url: string) => {
      expect(replies.has(url), url).toBe(true);
      return Response.json(replies.get(url));
    });
    vi.stubGlobal('fetch', fetch);
    const projection = await projectFeedbackFinder();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      reportCatalogUrl,
      root + '/categories.json',
      root + '/items.json',
      root + '/aliases.json',
      generatorSource + '/items.json',
    ]);
    expect(projection).toMatchObject({
      generatorCommit,
      sourceCommit,
      sections: [
        {
          id: 'exotic-weapons',
          heading: 'Weapons',
          label: 'Exotic Weapons',
          groupLabel: 'Weapon',
          groups: [
            {
              id: '4129629253',
              label: 'Khvostov 7G-0X',
              icon: '/khvostov.jpg',
              rows: [{ hash: frame, context: 'Frame' }],
            },
          ],
        },
        {
          id: 'armor-trait-exotic',
          heading: 'Armor',
          label: 'Exotic Armor',
          rows: [
            {
              hash: armour,
              name: 'Contraverse Hold',
              context: 'Chaotic Exchanger',
              icon: armourIcon,
            },
          ],
        },
      ],
    });

    const newArmour = 8507333;
    const newFrame = 34498893;
    const live: ReportCatalog = {
      ...report,
      sourceCommit: 'b'.repeat(40),
      items: {
        ...report.items,
        [newArmour]: { ...report.items[armour]!, owner: newArmour, name: 'New armor perk' },
        [newFrame]: { ...report.items[frame]!, owner: newFrame, name: 'New exotic frame' },
      },
    };
    const entries = pickerEntries(live);
    expect(entries.find(({ hash }) => hash === armour)).toMatchObject({
      hash: armour,
      name: 'Chaotic Exchanger',
      categoryId: armourId,
    });
    const sections = finderSections(entries, live, projection);
    expect(sections.map(({ id }) => id)).toEqual(['exotic-weapons', 'armor-trait-exotic']);
    const sectionFor = (id: string) =>
      sections.find((section) => section.id === finderCategoryId(id));
    expect(sectionFor(frameId)).toMatchObject({
      rows: [{ hash: newFrame }],
      groups: [{ label: 'Khvostov 7G-0X', rows: [{ hash: frame, context: 'Frame' }] }],
    });
    expect(sectionFor(armourId)?.rows).toEqual([
      { hash: armour, name: 'Contraverse Hold', context: 'Chaotic Exchanger', icon: armourIcon },
      { hash: newArmour },
    ]);
  },
);

describe('a download that fails', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** The first download gets these answers in turn; the last one repeats. */
  const run = async (...answers: (number | Error)[]) => {
    const fetch = vi.fn(async () => {
      const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (answer instanceof Error) throw answer;
      return Response.json({}, { status: answer });
    });
    vi.stubGlobal('fetch', fetch);
    const result = projectFeedbackFinder().catch((error: Error) => error);
    await vi.runAllTimersAsync();
    return { calls: fetch.mock.calls.length, error: (await result) as Error };
  };

  it('is tried again after a 5xx answer or a network error', async () => {
    // The third answer arrives (and is no report catalog).
    const { calls, error } = await run(503, new TypeError('fetch failed'), 200);
    expect(calls).toBe(3);
    expect(error.message).not.toContain('Feedback Finder input');
  });

  it('stops after four tries, and at once when the file is missing', async () => {
    expect(await run(503)).toMatchObject({
      calls: 4,
      error: { message: `Feedback Finder input 503: ${reportCatalogUrl}` },
    });
    expect((await run(404)).calls).toBe(1);
  });
});
});

describe("reviewGuidanceMiddleware", () => {
const servers: Server[] = [];

const directories: string[] = [];

async function fixture(file?: string) {
  if (!file) {
    const directory = await mkdtemp(join(tmpdir(), 'clarity-guidance-test-'));
    directories.push(directory);
    file = join(directory, 'review-guidance.json');
  }
  const middleware = createGuidanceMiddleware(file);
  const server = createServer((request, response) =>
    middleware(request, response, () => {
      response.writeHead(404);
      response.end();
    }),
  );
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test listener');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    file,
    server,
    origin,
    get: () => fetch(`${origin}/__review-guidance`),
    write: (document: unknown, revision: string | null, requestOrigin = origin) =>
      fetch(`${origin}/__review-guidance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: requestOrigin },
        body: JSON.stringify({ document, revision }),
      }),
  };
}

const document = {
  version: 1,
  scope: 'test data',
  baseline: 'test source',
  categories: {
    'catalog:weapon-trait': {
      id: 'catalog:weapon-trait',
      name: 'Traits',
      rule: 'categoryId = weapon-trait',
      hashes: [10, 20],
      count: 2,
      active: true,
      comment: 'Owner says: investigate mechanics.',
    },
  },
};

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        (server) =>
          new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          ),
      ),
  );
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
  vi.restoreAllMocks();
});

it('writes readable guidance atomically and reads it from another server without export', async () => {
  const first = await fixture();
  expect(await (await first.get()).json()).toEqual({ document: null, revision: null });
  const response = await first.write(document, null);
  expect(response.status).toBe(200);
  const saved = await response.json();
  expect(saved.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(guidanceSchema.parse(JSON.parse(await readFile(first.file, 'utf8')))).toEqual(document);
  const phone = await fixture(first.file);
  expect(await (await phone.get()).json()).toEqual(saved);
  expect(await readdir(directories[0])).toEqual(['review-guidance.json']);
});

it('releases the lock before completing a save so an immediate sequential save succeeds', async () => {
  const first = await fixture();
  let filesAtCompletion: string[] | undefined;
  first.server.once('request', (_request, response) => {
    response.once('finish', () => {
      // Observe cleanup synchronously: awaiting filesystem work here would hide the race.
      filesAtCompletion = readdirSync(directories[0]);
    });
  });
  const updated = { ...document, baseline: 'immediate sequential save' };
  const second = await first.write(document, null).then(async (response) => {
    expect(response.status).toBe(200);
    const saved = await response.json();
    return first.write(updated, saved.revision);
  });
  expect(filesAtCompletion).toEqual(['review-guidance.json']);
  expect(second.status).toBe(200);
  expect((await second.json()).document).toEqual(updated);
  expect(JSON.parse(await readFile(first.file, 'utf8'))).toEqual(updated);
});

it('atomically extends legacy comments with readable sample decisions without dropping owner guidance', async () => {
  const server = await fixture();
  const first = await (await server.write(document, null)).json();
  const updated = {
    ...document,
    categories: {
      ...document.categories,
      'catalog:weapon-trait': {
        ...document.categories['catalog:weapon-trait'],
        references: {
          10: {
            hash: 10,
            name: 'Example',
            categoryId: 'catalog:weapon-trait',
            evidence: 'entry evidence',
            baseline: document.baseline,
            timestamp: '2026-11-01T00:00:00Z',
            decision: 'no-equivalent',
            note: 'No matching source',
          },
        },
      },
    },
  };
  expect((await server.write(updated, first.revision)).status).toBe(200);
  expect(JSON.parse(await readFile(server.file, 'utf8'))).toEqual(updated);
  const phone = await fixture(server.file);
  expect((await (await phone.get()).json()).document).toEqual(updated);
});

it('rejects stale/concurrent writes from separate Vite servers, retaining the accepted owner comment', async () => {
  const first = await fixture();
  const second = await fixture(first.file);
  const responses = await Promise.all([
    first.write(document, null),
    second.write({ ...document, baseline: 'concurrent' }, null),
  ]);
  expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
  const saved = await (await first.get()).json();
  expect((await second.write(document, 'stale')).status).toBe(409);
  expect(await (await first.get()).json()).toEqual(saved);
});

it('rejects cross-origin, non-JSON and invalid category counts without creating a file', async () => {
  const server = await fixture();
  expect((await server.write(document, null, 'https://untrusted.example')).status).toBe(403);
  expect(
    (
      await server.write(
        {
          ...document,
          categories: {
            ...document.categories,
            'catalog:weapon-trait': { ...document.categories['catalog:weapon-trait'], count: 100 },
          },
        },
        null,
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await fetch(`${server.origin}/__review-guidance`, {
        method: 'POST',
        body: 'not json',
      })
    ).status,
  ).toBe(403);
  expect(await readdir(directories[0])).toEqual([]);
  expect(reviewGuidancePlugin(server.file).apply).toBe('serve');
  expect(reviewGuidancePlugin(server.file)).not.toHaveProperty('configurePreviewServer');
});

it('surfaces invalid disk data without replacing it with an empty successful record', async () => {
  const server = await fixture();
  await writeFile(server.file, '{"version":999}');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect((await server.get()).status).toBe(500);
  expect((await server.write(document, null)).status).toBe(500);
  expect(await readFile(server.file, 'utf8')).toBe('{"version":999}');
  expect(log).toHaveBeenCalledTimes(2);
});
});
