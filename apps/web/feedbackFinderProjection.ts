import { aliasesSchema, historicalCategoryKey, type Tooltip } from '@clarity/core';
import * as z from 'zod';
import {
  canonicalHash,
  exoticWeaponKind,
  groupedSection,
  navigationGroups,
  type FinderCatalog,
} from './src/features/navigation/catalog';
import { manifestPlug } from './src/features/compendium/itemClassification';
import { exoticArmourRowIcon } from './src/features/navigation/groupIcons';
import { presentGeneratorCatalog } from './src/services/generatorCatalog';
import { generatorSource } from './src/services/generatorSource';
import { categorySchema, itemsSchema } from './src/services/generatorSchema';
import { reportCatalogSchema, reportCatalogUrl } from './src/services/reportCatalog';
import {
  feedbackCategoryLabel,
  pickerEntries,
} from './src/features/reports/public/feedbackFinderCatalog';
import type {
  FinderProjection,
  ProjectedSection,
} from './src/features/reports/public/finderProjection';

/** GitHub sometimes answers 503 for a moment, so a server or network error is tried again. */
async function json(url: string): Promise<unknown> {
  let problem: unknown;
  for (const wait of [0, 1_000, 3_000, 9_000]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (response.ok) return await response.json();
      problem = new Error(`Feedback Finder input ${response.status}: ${url}`);
      if (response.status < 500) break;
    } catch (cause) {
      problem = new Error(`Feedback Finder input failed: ${url}`, { cause });
    }
  }
  throw problem;
}

/**
 * Run the editor's categorization against the exact public generator revision used by the report
 * catalog. Emit only presentation data for selectable published rows. The browser still uses the
 * live report catalog for item identity, language, and report submission.
 */
export async function projectFeedbackFinder(): Promise<FinderProjection> {
  const report = reportCatalogSchema.parse(await json(reportCatalogUrl));
  if (!report.generatorCommit) throw new Error('The report catalog has no generator revision.');
  const root =
    `https://raw.githubusercontent.com/Database-Clarity/Description-data-generator/` +
    `${report.generatorCommit}/templates/v2`;
  const [rawCategories, rawItems, rawAliases] = await Promise.all(
    ['categories', 'items', 'aliases'].map((file) => json(`${root}/${file}.json`)),
  );
  const { items, categories } = presentGeneratorCatalog(
    z.array(categorySchema).parse(rawCategories),
    itemsSchema.parse(rawItems),
  );
  // The publisher can still be on a revision from before `ownerIcons`. This can go once it is not.
  if (!Object.values(items).some(({ ownerIcons }) => ownerIcons)) {
    const newest = itemsSchema.parse(await json(`${generatorSource}/items.json`));
    for (const item of Object.values(items)) item.ownerIcons = newest[item.hash]?.ownerIcons;
  }
  const tooltips: FinderCatalog['bundle']['tooltips'] = {};
  const reportHashes = new Map<number, number[]>();
  const data: FinderCatalog = {
    items,
    aliases: aliasesSchema.parse(rawAliases),
    categories,
    bundle: { tooltips },
  };
  for (const { hash } of pickerEntries(report)) {
    const item = report.items[hash];
    const target = canonicalHash(Object.hasOwn(items, hash) ? hash : item.owner, data);
    const hasItem = Object.hasOwn(items, target);
    // The classifier only asks whether a tooltip has any authored text. The public catalog
    // already answers that, so the build needs no workspace bundle or tooltip bodies.
    tooltips[target] ??= {
      hash: target,
      associated: [],
      text: {},
      ...(!hasItem && {
        custom: { name: item.name, categoryId: historicalCategoryKey(item.category) },
      }),
    } satisfies Tooltip;
    if (item.langs.length)
      tooltips[target].text.en = { text: 'Published', updatedAt: '', updatedBy: '' };
    const hashes = reportHashes.get(target) ?? [];
    hashes.push(hash);
    reportHashes.set(target, hashes);
  }
  const sections: ProjectedSection[] = [];
  for (const heading of navigationGroups(data, '', [])) {
    for (const section of heading.sections) {
      const grouping = groupedSection(section, data);
      const common = {
        id: section.id,
        label: feedbackCategoryLabel(section.id, section.label),
        heading: heading.name,
        order: section.order,
      };
      if (grouping) {
        const groups = grouping.groups.flatMap((group) => {
          const rows = group.entries.flatMap(({ hash }) => {
            const entry = grouping.items.get(hash)!;
            return (reportHashes.get(hash) ?? []).map((viewed) => ({
              hash: viewed,
              context: grouping.grouping === 'weapon' ? exoticWeaponKind(entry) : undefined,
            }));
          });
          return rows.length ? [{ id: group.id, label: group.label, icon: group.icon, rows }] : [];
        });
        if (groups.length)
          sections.push({
            ...common,
            groupLabel: grouping.groupLabel,
            allLabel: grouping.allLabel,
            groups,
          });
      } else {
        // When two distinct texts in the same section share a name, derive a short label that tells
        // them apart (such as Solar vs. Prismatic for subclass abilities).
        const subclassNames: Readonly<Record<string, string>> = {
          solar: 'Solar',
          arc: 'Arc',
          void: 'Void',
          stasis: 'Stasis',
          strand: 'Strand',
          prism: 'Prismatic',
        };
        const plugContext = (hash: number) => {
          const plug = manifestPlug(hash).plug;
          if (!plug) return undefined;
          for (const part of plug.split('.'))
            if (Object.hasOwn(subclassNames, part)) return subclassNames[part];
          return undefined;
        };
        const nameCounts = new Map<string, number>();
        for (const entry of section.items) {
          for (const hash of reportHashes.get(entry.hash) ?? []) {
            const label = entry.piece ?? report.items[hash].name;
            nameCounts.set(label, (nameCounts.get(label) ?? 0) + 1);
          }
        }
        // The live catalog already carries ordinary rows. Publish only the editor's
        // additional naming, artwork, disambiguator, and derived-category information for them.
        const rows = section.items.flatMap((entry) => {
          const icon = exoticArmourRowIcon(entry);
          return (reportHashes.get(entry.hash) ?? []).flatMap((hash) => {
            const label = entry.piece ?? report.items[hash].name;
            const duplicate = (nameCounts.get(label) ?? 0) > 1;
            const context = entry.piece
              ? entry.perkName
              : duplicate
                ? plugContext(entry.hash)
                : undefined;
            if (
              section.id === historicalCategoryKey(report.items[hash].category) &&
              !entry.piece &&
              icon === undefined &&
              context === undefined
            )
              return [];
            return [
              {
                hash,
                ...(entry.piece && { name: entry.piece }),
                ...(context && { context }),
                ...(icon !== undefined && { icon }),
              },
            ];
          });
        });
        if (rows.length) sections.push({ ...common, rows });
      }
    }
  }
  return { generatorCommit: report.generatorCommit, sourceCommit: report.sourceCommit, sections };
}
