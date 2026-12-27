import changedSourceEvidence from './changedSourceEvidence.json';
import { compendiumTabId } from '@clarity/core';
import {
  inferredClassItemPerkDecision,
  inferredSiphonDecision,
  inferredSetBonusDecision,
} from './safeSourceRules';
import {
  combineCompendiumMatches,
  compendiumDescriptionCells,
  compendiumIdentifiers,
  compendiumNameVariants,
  compendiumPreferredTabs,
  compendiumCategoryTabs,
  sameCell,
  normaliseCompendiumName,
  resolveCompendiumLink,
  type CompendiumData,
  type CompendiumLink,
  type CompendiumMatch,
} from '@clarity/core';
import { compendiumSimilarity } from '@clarity/core';
import { confirmCompendiumSelection } from './selection';
import type { GuidanceDocument, GuidanceReference } from './guidanceSchema';
import type { ReviewCategory, ReviewSample } from './reviewCategories';
import type { ReviewProposal } from './rapidReview';
import {
  referenceCurrent,
  currentReferenceLink,
  groupReferenceCurrent,
  referenceEvidenceCurrent,
  referenceSourceTab,
} from './sampleReferences';
import { sourceFingerprint } from './reviewProgress';
import { manifestRule } from './manifestRule';
import { artifactParents, artifactSections, notCurrentArtifact } from './artifactIdentity';
import { tentativeOwnerDecision, reviewedOwnerDecision } from './ownerReviewed';
import { approvedExoticStat } from './ownerExceptions';
import { classifyScope } from './reviewScope';

export interface GuidedDecision {
  hash: number;
  name: string;
  categoryId: string;
  confidence: 'high' | 'medium' | 'unresolved' | 'out-of-scope';
  ruleId: string;
  action: 'link' | 'no-equivalent' | 'owner' | 'preserve' | 'out-of-scope';
  reason: string;
  references: number[];
  evidence?: string;
  link?: CompendiumLink;
}
export interface GuidedCategory {
  id: string;
  name: string;
  comment: string;
  pattern: string;
  issues: string[];
  entries: GuidedDecision[];
  high: number;
  unresolved: number;
  outOfScope: number;
  medium: number;
  ownerNote: string;
  samples: number[];
  referenceEvidence: GuidanceReference[];
}

export type OwnsCompendiumRow = (challenger: number, match: CompendiumMatch) => boolean;

function stableSelection(
  match: Parameters<typeof confirmCompendiumSelection>[0],
  source: CompendiumData,
) {
  const link = confirmCompendiumSelection(match, source);
  return link && { ...link, snapshotAt: source.fetchedAt };
}

// Rows holding this perk's normalized name in the current artifact sections, one entry per
// section. Owner 2026-11-21: the exact name is the artifact evidence, even when the
// manifest socket parents disagree or the sections' description cells differ
// (`.agents/t3/preview-feedback-1104/ARTIFACT-TWINS.md`).
function artifactSectionMatches(entry: ReviewSample, source: CompendiumData) {
  const tab = source.tabs.find((candidate) => candidate.gid === compendiumTabId('Artifact Perks'));
  const headers = artifactSections(source);
  const nameNorm = normaliseCompendiumName(entry.name);
  const named = tab?.rows.filter((row) => row.nameNorm === nameNorm) ?? [];
  const sections = headers.flatMap((header, index) => {
    const next = headers[index + 1]?.row ?? Infinity;
    const rows = named.filter((row) => row.rowIndex > header.row && row.rowIndex < next);
    return rows.length ? [{ header, matches: rows.map((row) => ({ tab: tab!, row })) }] : [];
  });
  return { tab, nameNorm, named, sections };
}
function artifactSectionName(header: ReturnType<typeof artifactSections>[number]) {
  return header.cell.plain.replace(/\s*\([^()]+\)\s*$/, '');
}
function artifactTwinDecision(entry: ReviewSample, source: CompendiumData) {
  const { named, sections } = artifactSectionMatches(entry, source);
  const matches = sections.flatMap((section) => section.matches);
  // One row per section, and no same-name row outside the current sections.
  if (
    matches.length < 2 ||
    matches.some(({ row }) => row.name !== entry.name) ||
    sections.length !== matches.length ||
    named.length !== matches.length
  )
    return;
  const combined = combineCompendiumMatches(matches);
  const link = combined && stableSelection(combined, source);
  return link?.parts?.length === matches.length
    ? { link, sectionOf: sections.map((section) => section.header) }
    : undefined;
}

// Pure facts of a source row name, shared by every entry that scans the same rows.
const rowNames = new Map<string, { first: string; lines: string[]; full: string }>();
function rowNameFacts(name: string) {
  let facts = rowNames.get(name);
  if (!facts) {
    if (rowNames.size >= 32768) rowNames.clear();
    const parts = name.split(/\r?\n/);
    facts = {
      first: normaliseCompendiumName(parts[0]),
      lines: parts.map((line) => normaliseCompendiumName(line.replace(/^↑/, ''))),
      full: normaliseCompendiumName(name),
    };
    rowNames.set(name, facts);
  }
  return facts;
}

// Bounded typo comparison on normalized full names. A close runner-up is ambiguous.
// The typo rule reads only distances <= 2 and a runner-up gap of 2, so every
// distance of TYPO_DISTANCE_CAP or more is reported as the cap: same ranking head,
// same gap test, without the full table for every source row of every entry.
const TYPO_DISTANCE_CAP = 4;
const MIN_TYPO_NAME_LENGTH = 8;
const MAX_TYPO_DISTANCE = 2;
const MIN_NAME_SIMILARITY = 0.65;
function editDistance(a: string, b: string): number {
  // Insertions alone already cost the length difference.
  if (Math.abs(a.length - b.length) >= TYPO_DISTANCE_CAP) return TYPO_DISTANCE_CAP;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(
        current[j - 1] + 1,
        previous[j] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (current[j] < best) best = current[j];
    }
    // Row minima never decrease, so the final distance is at least the cap.
    if (best >= TYPO_DISTANCE_CAP) return TYPO_DISTANCE_CAP;
    previous = current;
  }
  return Math.min(previous[b.length], TYPO_DISTANCE_CAP);
}

function soleKeywordCandidate(
  entry: ReviewSample,
  source: CompendiumData,
  configuredTabs: ReadonlySet<string>,
  ownsRow?: OwnsCompendiumRow,
) {
  if (
    !entry.manifestKeywordDescription ||
    entry.stale ||
    entry.scopeRestored ||
    entry.groupMembers?.length
  )
    return;

  const name = normaliseCompendiumName(entry.name);
  let match: CompendiumMatch | undefined;
  const competitors: CompendiumMatch[] = [];
  for (const tab of source.tabs) {
    if (!configuredTabs.has(tab.gid)) continue;
    for (const row of tab.rows) {
      const names = compendiumIdentifiers(row.name).map(normaliseCompendiumName);
      if (names.includes(name)) {
        if (match) return;
        match = { tab, row };
        continue;
      }
      if (
        names.some(
          (other) =>
            compendiumSimilarity(name, other, MIN_NAME_SIMILARITY) >= MIN_NAME_SIMILARITY ||
            (name.length >= MIN_TYPO_NAME_LENGTH && editDistance(name, other) <= MAX_TYPO_DISTANCE),
        )
      ) {
        if (!ownsRow) return;
        competitors.push({ tab, row });
      }
    }
  }
  if (match?.row.section !== 'Glossary' || compendiumDescriptionCells(match)?.length !== 1) return;

  // A trait may omit its element. Title-cased element names in plain text and
  // icon tags both count. Multiple different elements leave the proposal open.
  const elements = new Set(
    entry.manifestKeywordDescription.match(/\b(?:Arc|Solar|Void|Stasis|Strand|Prismatic)\b/g),
  );
  if (elements.size && (elements.size !== 1 || !elements.has(match.tab.name))) return;
  const link = stableSelection(match, source);
  if (!link || link.parts || link.cells) return;
  const resolved = resolveCompendiumLink(link, source);
  if (
    resolved.status === 'ok' &&
    resolved.tab.gid === match.tab.gid &&
    resolved.row === match.row &&
    competitors.every((candidate) => ownsRow?.(entry.hash, candidate))
  )
    return { match, link, ignoredOwned: competitors.length > 0 };
}

function exoticParentLink(
  entry: ReviewSample,
  category: string,
  proposal: ReviewProposal | undefined,
  source: CompendiumData,
) {
  const parentNames = new Set((entry.exoticParentNames ?? []).map(normaliseCompendiumName));
  const parentCards = source.tabs
    .filter((tab) => tab.name === 'Exotic Weapons')
    .flatMap((tab) =>
      tab.rows
        .filter((row) => {
          const identifiers = compendiumIdentifiers(row.name).map(normaliseCompendiumName);
          return identifiers.some((name) => parentNames.has(name));
        })
        .map((row) => ({ tab, row })),
    );
  // Generic barrels/guards/ornaments can be catalogued as exotic perks.
  // Their parent alone does not establish a standalone perk identity.
  const eligible =
    category === 'catalog:weapon-perk-exotic'
      ? parentCards.filter(({ row }) =>
          compendiumIdentifiers(row.name)
            .map(normaliseCompendiumName)
            .includes(normaliseCompendiumName(entry.name)),
        )
      : parentCards;
  const selected =
    eligible.length === 1
      ? eligible[0]
      : eligible.find(
          ({ tab, row }) =>
            proposal?.match &&
            !proposal.match.parts &&
            proposal.match.tab.gid === tab.gid &&
            proposal.match.row.rowIndex === row.rowIndex &&
            proposal.match.row.anchor?.col === row.anchor?.col &&
            sameCell(proposal.match.row.cell, row.cell),
        );
  const link = selected && stableSelection(selected, source);

  return link && !link.parts ? link : undefined;
}

// Pure planning only. No drafts, progress, guidance writes, authentication or save calls.
export function* guidedDecisionSteps(
  document: GuidanceDocument,
  categories: ReviewCategory[],
  proposals: Map<number, ReviewProposal>,
  source: CompendiumData,
  baseline: string,
  scope: string,
  onlyHash?: number,
  sheetFingerprint = sourceFingerprint(source.tabs),
  onlyCategory?: string,
  ownsRow?: OwnsCompendiumRow,
): Generator<void, GuidedCategory[]> {
  const current = new Map(categories.map((category) => [category.id, category]));
  const globalUsable = new Map<number, GuidanceReference>();
  if (document.scope === scope && document.baseline === baseline) {
    for (const record of Object.values(document.categories)) {
      if (!record.active) continue;
      const category = current.get(record.id);
      for (const ref of Object.values(record.references ?? {})) {
        const entry = category?.entries.find((candidate) => candidate.hash === ref.hash);
        if (
          entry &&
          record.hashes.includes(ref.hash) &&
          ref.decision === 'no-equivalent' &&
          referenceCurrent(ref, entry, baseline, source)
        )
          globalUsable.set(ref.hash, ref);
      }
    }
  }
  const groups: GuidedCategory[] = [];
  for (const record of Object.values(document.categories)) {
    if (!record.active || (onlyCategory !== undefined && record.id !== onlyCategory)) continue;
    const category = current.get(record.id);
    const compatible = document.scope === scope && document.baseline === baseline;
    // Owner 2026-11-21, scoped admission (code review 2026-11-21, finding 1): a current
    // artifact twin outside the recorded membership still gets its decision, because the
    // owner rule covers every current twin. This is never a new approval, and never applies
    // to saved, drafted, decided or out-of-scope entries, or to any other category.
    const twins = new Map<number, NonNullable<ReturnType<typeof artifactTwinDecision>>>();
    if (compatible && !record.comment.trim() && record.id === 'catalog:armor-mod-seasonal')
      for (const entry of category?.entries ?? []) {
        if (record.hashes.includes(entry.hash)) continue;
        if (
          entry.status !== 'open' ||
          entry.base.compendium ||
          entry.next.compendium ||
          classifyScope(entry, record.id) ||
          notCurrentArtifact(entry, source)
        )
          continue;
        const twin = artifactTwinDecision(entry, source);
        if (twin) twins.set(entry.hash, twin);
      }
    if (
      onlyHash !== undefined &&
      !record.hashes.includes(onlyHash) &&
      !twins.has(onlyHash)
    )
      continue;
    const entries = new Map(category?.entries.map((entry) => [entry.hash, entry]));
    const issues: string[] = [];
    if (document.scope !== scope) issues.push('Dataset scope differs; all proposals withheld.');
    if (document.baseline !== baseline)
      issues.push('Baseline differs; renew references before proposing.');
    if (!category) issues.push('Recorded category is absent from the current review queue.');
    const references = Object.values(record.references ?? {});
    const usable = new Map<number, GuidanceReference>();
    // Owner samples also say where a category's sources live. A reference whose selected cells
    // changed still demonstrates its tab while its own owner evidence is current: the link is
    // never inferred from it, only the tab it was picked in (root brief MATCHER-EVIDENCE-2,
    // 2026-11-19).
    const tabOnly = new Map<number, GuidanceReference>();
    // Owner evidence recorded against an alias-group member belongs to the group: the
    // member's tooltip and source moved to the canonical (root brief MATCHER-EVIDENCE,
    // 2026-11-19). Group references are validated by their saved source proof.
    const groupOwner = new Map<number, number>();
    for (const entry of category?.entries ?? [])
      for (const member of entry.groupMembers ?? []) groupOwner.set(member, entry.hash);
    for (const reference of references) {
      const owner = groupOwner.get(reference.hash);
      const entry = entries.get(owner ?? reference.hash);
      if (!record.hashes.includes(reference.hash) || !entry || !compatible) {
        issues.push(`Reference ${reference.hash}: stale, missing or outside recorded membership.`);
        continue;
      }
      if (
        owner === undefined
          ? referenceCurrent(reference, entry, baseline, source)
          : groupReferenceCurrent(reference, entry, source)
      ) {
        // The canonical's own reference outranks a carried member reference.
        if (
          (!usable.has(entry.hash) || reference.hash === entry.hash) &&
          reference.decision &&
          reference.decision !== 'skipped'
        )
          usable.set(entry.hash, reference);
        continue;
      }
      // A sample whose source cells changed keeps teaching its tab at its own recorded
      // baseline, while its own entry evidence is current.
      if (
        owner === undefined &&
        reference.link &&
        referenceEvidenceCurrent(reference, entry) &&
        referenceSourceTab(reference, source)
      ) {
        tabOnly.set(entry.hash, reference);
        issues.push(`Reference ${reference.hash}: source cells changed; tab evidence only.`);
        continue;
      }
      issues.push(`Reference ${reference.hash}: stale, missing or outside recorded membership.`);
    }
    const extra =
      category?.entries.filter(
        (entry) => !record.hashes.includes(entry.hash) && !twins.has(entry.hash),
      ) ?? [];
    if (extra.length) issues.push(`${extra.length} new entries excluded from recorded scope.`);
    const configuredTabs = new Set(
      compendiumCategoryTabs[record.id.slice('catalog:'.length)] ?? [],
    );
    const elementTabs = new Set(compendiumCategoryTabs['subclass-super']);
    const demonstrated = references.filter((reference) => {
      const hash = groupOwner.get(reference.hash) ?? reference.hash;
      return (usable.get(hash) ?? tabOnly.get(hash)) === reference;
    });
    // Only exact-name, whole-row samples teach a sibling element convention.
    // A picked rename or selected-cell example still teaches its own tab, not this rule.
    const exactElementTabs = new Set(
      demonstrated.flatMap((reference) => {
        const link = reference.link;
        if (
          !link ||
          link.cells ||
          link.parts ||
          !configuredTabs.has(link.gid) ||
          !elementTabs.has(link.gid)
        )
          return [];
        const names = new Set([normaliseCompendiumName(reference.name)]);
        const fragment = /^(?:Facet|Whisper|Ember|Spark|Echo|Thread) of (.+)$/i.exec(
          reference.name,
        );
        if (record.id === 'catalog:subclass-fragment' && fragment)
          names.add(normaliseCompendiumName(fragment[1]));
        return names.has(normaliseCompendiumName(link.rowKey)) ||
          names.has(normaliseCompendiumName(link.rowKey.split(/\r?\n/)[0]))
          ? [link.gid]
          : [];
      }),
    );
    const decide = (hash: number): GuidedDecision => {
      const entry: ReviewSample | undefined = entries.get(hash);
      const result: GuidedDecision = {
        hash,
        name: entry?.name ?? references.find((ref) => ref.hash === hash)?.name ?? String(hash),
        categoryId: record.id,
        action: 'owner',
        confidence: 'unresolved',
        references: [],
        evidence: entry?.sampleEvidence,
        ruleId: 'owner-no-candidate',
        reason: 'No supported mapping; owner decision needed.',
      };
      if (!entry)
        return { ...result, reason: 'Recorded entry is missing or no longer in this category.' };
      if (entry.base.compendium || entry.next.compendium || entry.status !== 'open')
        return {
          ...result,
          action: 'preserve',
          reason: 'Existing link, draft or human review decision preserved.',
        };
      const scopeRule = classifyScope(entry, record.id);
      if (scopeRule) {
        const exoticPart = approvedExoticStat(entry, record.id);
        return {
          ...result,
          action: 'out-of-scope',
          confidence: 'out-of-scope',
          ruleId: scopeRule,
          reason: exoticPart
            ? 'Exotic part: weapon row is not its text; no tooltip needed.'
            : ['artifact-sunset', 'artifact-source-absent'].includes(scopeRule)
              ? 'not in a current artifact'
              : entry.classification?.excluded
                ? entry.classification.reason
                : `Out of scope: ${scopeRule}; no tooltip needed.`,
        };
      }
      if (!compatible)
        return { ...result, reason: 'Scope or baseline differs; proposal withheld.' };
      if (approvedExoticStat(entry, record.id))
        return {
          ...result,
          ruleId: 'exotic-part-no-weapon-row',
          reason: 'Exotic part: weapon row is not its text; review its own tooltip source.',
        };
      const classification = entry.classification;
      // Owner 2026-11-21: an artifact perk whose name appears in the current sections of two
      // or more artifacts links to each of them, so the recorded distinct-artifact triage no
      // longer blocks the artifact section rule when the twin link actually validates.
      const distinctArtifact =
        classification?.ruleId === 'artifact-identity-unresolved' &&
        record.id === 'catalog:armor-mod-seasonal' &&
        !!artifactTwinDecision(entry, source);
      if (
        classification &&
        [
          'attachment-source-investigation',
          'artifact-identity-unresolved',
          'optional-movement',
          'owner-classification-evidence-changed',
        ].includes(classification.ruleId) &&
        !distinctArtifact
      )
        return { ...result, ruleId: classification.ruleId, reason: classification.reason };
      const reference = usable.get(hash);
      if (reference)
        return {
          ...result,
          action: reference.link ? 'link' : 'no-equivalent',
          confidence: 'high',
          ruleId: reference.hash === hash ? 'explicit-owner' : 'alias-group-owner',
          link: reference.link ? currentReferenceLink(reference, source) : undefined,
          references: [hash],
          reason:
            reference.hash === hash
              ? 'Current explicit owner reference; applies to this entry only.'
              : `Owner reference ${reference.hash} belongs to this entry's alias group; its saved source carries to the group.`,
        };
      // These four saved baseline selections changed real text in the Nov 3
      // parser refresh. Only a fresh explicit owner reference above may renew them.
      const previous = (
        changedSourceEvidence as Record<
          string,
          {
            name: string;
            categoryId: string;
            gid: string;
            rowKey: string;
            snapshotEvidence: string;
          }
        >
      )[hash];
      if (
        previous &&
        (previous.name !== entry.name ||
          previous.categoryId !== record.id ||
          !source.tabs.some((tab) => {
            if (tab.gid !== previous.gid) return false;
            const matches = tab.rows.filter(
              (row) => row.nameNorm === normaliseCompendiumName(previous.rowKey),
            );
            const selected = combineCompendiumMatches(matches.map((row) => ({ tab, row })));
            return selected && sourceFingerprint(selected.row.cell) === previous.snapshotEvidence;
          }))
      )
        return {
          ...result,
          ruleId: 'source-text-changed',
          reason: 'Previously selected source text changed; explicit owner re-review required.',
        };
      const familyDecision = inferredSiphonDecision(entry, source);
      if (familyDecision) return { ...result, ...familyDecision };
      const reviewed = reviewedOwnerDecision(entry, proposals.get(hash), source);
      if (reviewed) return { ...result, ...reviewed };
      if (tentativeOwnerDecision(entry, sheetFingerprint))
        return {
          ...result,
          action: 'no-equivalent',
          confidence: 'high',
          ruleId: 'owner-tentative-no-equivalent',
          reason:
            'Owner: no equivalent for now (absent/incidental source). Reopens when sheet or entry evidence changes.',
        };
      // A current skipped sample leaves a verified twin open for inference. The owner
      // superseded the recorded distinct-artifact classification and its skipped sample.
      const heldReference = record.references?.[hash];
      const skippedTwin =
        heldReference?.decision === 'skipped' &&
        record.id === 'catalog:armor-mod-seasonal' &&
        (distinctArtifact || referenceCurrent(heldReference, entry, baseline, source)) &&
        artifactTwinDecision(entry, source);
      if (heldReference && !skippedTwin)
        return { ...result, reason: 'Owner sample unresolved or stale; not inferred.' };
      if (record.comment.trim())
        return {
          ...result,
          reason: 'Category comment needs agent interpretation; no automatic rule applied.',
        };
      if (skippedTwin)
        return {
          ...result,
          action: 'link',
          confidence: 'high',
          link: skippedTwin.link,
          ruleId: 'artifact-manifest-section',
          reason: `Shared perk — used on: ${skippedTwin.sectionOf.map(artifactSectionName).join(', ')}`,
        };
      const setBonus = inferredSetBonusDecision(entry, source);
      if (setBonus) return { ...result, ...setBonus };
      const classItemPerk = inferredClassItemPerkDecision(
        entry,
        source,
        category?.entries.filter((other) => other.hash !== hash).map((other) => other.name),
      );
      if (classItemPerk) return { ...result, ...classItemPerk };
      const manifestDecision =
        !entry.scopeRestored &&
        entry.classification?.categoryId !== 'attachment-effect' &&
        manifestRule(entry, record.id, globalUsable);
      if (manifestDecision) return { ...result, ...manifestDecision };
      if (record.id === 'catalog:armor-mod-seasonal') {
        const artifactNames = new Set(artifactParents(entry));
        if (notCurrentArtifact(entry, source))
          return {
            ...result,
            action: 'out-of-scope',
            confidence: 'out-of-scope',
            ruleId: artifactNames.size ? 'artifact-sunset' : 'artifact-source-absent',
            reason: 'not in a current artifact',
          };
        const twin = artifactTwinDecision(entry, source);
        if (twin)
          return {
            ...result,
            action: 'link',
            confidence: 'high',
            link: twin.link,
            ruleId: 'artifact-manifest-section',
            reason: `Shared perk — used on: ${twin.sectionOf.map(artifactSectionName).join(', ')}`,
          };
        // One same-name row links only from a section named by the perk's socket parents.
        const { tab, nameNorm, named, sections } = artifactSectionMatches(entry, source);
        const matches = sections
          .filter(({ header }) =>
            [...artifactNames].some((name) => header.cell.plain.startsWith(`${name} (`)),
          )
          .flatMap((section) => section.matches);
        if (matches.length === 1) {
          const match = matches[0];
          const anchor = match.row.anchor;
          const descriptions = (match.tab.grid ?? []).filter(
            (cell) =>
              anchor &&
              cell.row > anchor.row &&
              cell.row <= anchor.row + 2 &&
              Math.abs(cell.col - anchor.col) <= 1 &&
              sameCell(cell.cell, match.row.cell),
          );
          const link =
            anchor &&
            descriptions.length === 1 &&
            stableSelection(
              {
                ...match,
                cells: [
                  {
                    dRow: descriptions[0].row - anchor.row,
                    dCol: descriptions[0].col - anchor.col,
                  },
                ],
              },
              source,
            );
          if (link && !link.parts)
            return {
              ...result,
              action: 'link',
              confidence: 'high',
              link,
              ruleId: 'artifact-manifest-section',
              reason: `Manifest artifact ${[...artifactNames].join(', ')} matches its sheet section.`,
            };
        }
        return {
          ...result,
          ruleId:
            tab && !named.length
              ? 'artifact-source-absent'
              : 'owner-artifact-identity',
          reason:
            'Current artifact identity is not established by a name or learned tab. Select a current-artifact source explicitly. Anchors: ' +
            source.tabs
              .filter((tab) => tab.name === 'Artifact Perks')
              .flatMap((tab) =>
                tab.rows
                  .filter((row) => row.nameNorm === nameNorm)
                  .map((row) =>
                    JSON.stringify({
                      gid: tab.gid,
                      section: row.section,
                      row: row.rowIndex,
                      anchor: row.anchor,
                    }),
                  ),
              )
              .join('; '),
        };
      }
      if (record.id === 'catalog:armor-mod-general') {
        const proposal = proposals.get(hash);
        const match = proposal?.match;
        const variants = new Set(
          compendiumNameVariants(
            'armor-mod-general',
            /^(?:(?:Arc|Solar|Void|Stasis|Strand)\/(?:Arc|Solar|Void|Stasis|Strand) (?:Dual Siphon|Siphon Combo)|Thermodynamic Siphon)$/.test(
              entry.name,
            )
              ? 'Siphon'
              : entry.name,
          ).map(normaliseCompendiumName),
        );
        if (
          match &&
          proposal.link &&
          !proposal.link.parts &&
          !match.parts &&
          compendiumPreferredTabs('armor-mod-general', entry.name).includes(match.tab.gid) &&
          (compendiumIdentifiers(match.row.name).some((name) =>
            variants.has(normaliseCompendiumName(name)),
          ) ||
            (/^(?:(?:Arc|Solar|Void|Stasis|Strand|Harmonic) Resistance|Concussive Dampener|Melee Damage Resistance|Sniper Damage Resistance)$/.test(
              entry.name,
            ) &&
              normaliseCompendiumName(match.row.name) === 'resistance' &&
              /Concussive Dampener.*Melee|Melee.*Concussive Dampener/s.test(match.row.cell.plain)))
        ) {
          return {
            ...result,
            action: 'link',
            confidence: 'high',
            link: proposal.link,
            ruleId: 'armor-core-variant',
            reason: 'Core armor variant resolved uniquely in its configured tab.',
          };
        }
      }
      if (
        [
          'catalog:weapon-perk-exotic',
          'catalog:weapon-trait-exotic',
          'catalog:weapon-frame-exotic',
          'catalog:weapon-catalyst-exotic',
        ].includes(record.id)
      ) {
        const link = exoticParentLink(entry, record.id, proposals.get(hash), source);
        if (link)
          return {
            ...result,
            action: 'link',
            confidence: 'high',
            link,
            ruleId: 'exotic-catalog-parent',
            reason: `Catalog exotic socket parent resolves to ${link.rowKey}.`,
          };
      }

      // Learn the tab from every owner sample whose evidence is still current, including picked
      // renames and samples whose edited source cells changed but stayed in their tab.
      // Section labels are layout headings, not category boundaries (e.g. Armor Mods slots).
      const positive = demonstrated.filter((ref) => ref.link);
      const tabs = new Set(positive.map((ref) => ref.link!.gid));
      const support = positive.map((ref) => ref.hash);
      const norm = normaliseCompendiumName(entry.name);
      const names = new Set([norm]);
      const fragment = /^(?:Facet|Whisper|Ember|Spark|Echo|Thread) of (.+)$/i.exec(entry.name);
      if (fragment) names.add(normaliseCompendiumName(fragment[1]));
      // Owner explicitly approves shared finder and surge rows. No generic prefix stripping.
      const shared =
        record.id === 'catalog:armor-mod-general'
          ? entry.name
              .replace(/^(?:Heavy|Special) Ammo Finder$/, 'Ammo Finder')
              .replace(/^(?:Kinetic|Arc|Solar|Void|Stasis|Strand) Weapon Surge$/, 'Weapon Surge')
          : entry.name;
      names.add(normaliseCompendiumName(shared));
      const catalyst =
        record.id === 'catalog:weapon-catalyst-exotic'
          ? entry.name.replace(/ Catalyst$/, '')
          : entry.name;
      const catalystName = normaliseCompendiumName(catalyst);
      const candidates = source.tabs
        .filter((tab) => tabs.has(tab.gid))
        .flatMap((tab) =>
          tab.rows.map((row) => {
            const { first, lines, full } = rowNameFacts(row.name);
            return {
              tab,
              row,
              first,
              exact: names.has(full) || names.has(first),
              token: lines.includes(norm) || first === catalystName,
              distance: 0,
              score: 0,
            };
          }),
        );
      const exact = candidates.filter((candidate) => candidate.exact);
      const token = candidates.filter((candidate) => candidate.token);
      const scored = (candidate: (typeof candidates)[number]) => {
        candidate.score = Math.max(
          ...[...names].map((name) => compendiumSimilarity(name, candidate.first)),
        );
        return candidate;
      };
      // Scores rank rows only when no exact or token row exists, and typo distances
      // matter only when that ranking is not separated. Compute each on its branch.
      const ranking = !exact.length && !token.length;
      const ranked = ranking ? candidates.map(scored).sort((a, b) => b.score - a.score) : [];
      const separated =
        ranked[0]?.score >= MIN_NAME_SIMILARITY && ranked[0].score - (ranked[1]?.score ?? 0) >= 0.08;
      let typo: (typeof candidates)[number] | undefined;
      if (ranking && !separated && norm.length >= MIN_TYPO_NAME_LENGTH) {
        for (const candidate of candidates)
          candidate.distance = editDistance(norm, candidate.first);
        const typoRanked = [...candidates].sort((a, b) => a.distance - b.distance);
        typo =
          typoRanked[0]?.distance <= MAX_TYPO_DISTANCE &&
          (typoRanked[1]?.distance ?? Infinity) - typoRanked[0].distance >= 2
            ? typoRanked[0]
            : undefined;
      }
      const best =
        exact.length === 1
          ? exact[0]
          : exact.length
            ? undefined
            : token.length === 1
              ? token[0]
              : token.length
                ? undefined
                : separated
                  ? ranked[0]
                  : typo;
      // A similar name never wins over a row of another allowed tab with exactly this name
      // (Grim Harvest was offered "Harvest"). Always a suggestion: the learned tabs lack it.
      const named =
        best && ranking
          ? source.tabs
              .filter((tab) => configuredTabs.has(tab.gid) && !tabs.has(tab.gid))
              .flatMap((tab) =>
                tab.rows
                  .filter((row) => {
                    const { first, full } = rowNameFacts(row.name);
                    return names.has(full) || names.has(first);
                  })
                  .map((row) => ({ tab, row })),
              )
          : [];
      if (named.length) {
        const resolved = proposals.get(hash)?.match;
        const chosen =
          named.length === 1
            ? named[0]
            : named.find(
                ({ tab, row }) =>
                  resolved &&
                  !resolved.parts &&
                  resolved.tab.gid === tab.gid &&
                  resolved.row.rowIndex === row.rowIndex &&
                  resolved.row.anchor?.col === row.anchor?.col,
              );
        const link = chosen && stableSelection(chosen, source);
        if (!link)
          return {
            ...result,
            reason: `${named.length} rows outside the learned tabs have exactly this name, and none resolves uniquely; no similar name offered.`,
          };
        return {
          ...result,
          action: 'link',
          confidence: 'medium',
          link,
          ruleId: 'uncovered-element-tab',
          references: support,
          reason: `Exact name in uncovered tab ${chosen.tab.name}, row ${chosen.row.rowIndex}, instead of a similar name in a learned tab; confirm tab convention.`,
        };
      }
      // An exact or token choice reports its own score.
      if (best && !ranking) scored(best);
      if (!best) {
        const proposal = proposals.get(hash);
        if (exact.length > 1 || proposal?.match?.parts) {
          // Resolver agreement is not independent card/column or artifact evidence.
          // Keep all original source rows available for an explicit owner selection;
          // never expose the resolver's potentially duplicated/neighbor-labelled snapshot.
          return {
            ...result,
            ruleId: 'owner-multipart-source',
            references: support,
            reason:
              'Multiple same-name source rows require card/column and artifact identity review. ' +
              'No combined snapshot proposed. Anchors: ' +
              exact
                .map(({ tab, row }) =>
                  JSON.stringify({
                    gid: tab.gid,
                    section: row.section,
                    row: row.rowIndex,
                    anchor: row.anchor,
                  }),
                )
                .join('; '),
          };
        }
        let uncovered: GuidedDecision | undefined;
        // Owner-approved sibling evidence can establish an exact-name convention.
        if (record.id.startsWith('catalog:subclass-') || record.id === 'catalog:verbs') {
          const outside = source.tabs
            .filter((tab) => !tabs.has(tab.gid))
            .flatMap((tab) =>
              tab.rows
                .filter((row) => names.has(normaliseCompendiumName(row.name)))
                .map((row) => ({ tab, row })),
            );
          if (outside.length === 1) {
            const link = stableSelection(outside[0], source);
            if (link) {
              const siblingConvention =
                exactElementTabs.size >= 3 &&
                configuredTabs.has(outside[0].tab.gid) &&
                elementTabs.has(outside[0].tab.gid) &&
                !link.parts &&
                !link.cells;
              uncovered = {
                ...result,
                action: 'link',
                confidence: siblingConvention ? 'high' : 'medium',
                link,
                ruleId: siblingConvention
                  ? 'exact-name-in-sibling-element-tab'
                  : 'uncovered-element-tab',
                references: support,
                reason: siblingConvention
                  ? `Unique exact name in configured sibling tab ${outside[0].tab.name}, row ${outside[0].row.rowIndex}; convention established on ${exactElementTabs.size} element tabs.`
                  : `Unique exact name in uncovered tab ${outside[0].tab.name}, row ${outside[0].row.rowIndex}; confirm tab convention.`,
              };
              if (siblingConvention) return uncovered;
            }
          }
        }
        if (record.id === 'catalog:verbs') {
          const sole = soleKeywordCandidate(entry, source, configuredTabs, ownsRow);
          if (sole)
            return {
              ...result,
              action: 'link',
              confidence: 'high',
              link: sole.link,
              ruleId: 'sole-compendium-candidate',
              reason: `Manifest keyword has one exact Glossary row in the element tabs and no ${sole.ignoredOwned ? 'unowned ' : ''}near-name competitor: ${sole.match.tab.name}, row ${sole.match.row.rowIndex}.`,
            };
        }
        if (uncovered) return uncovered;
      }
      if (!best)
        return {
          ...result,
          reason: candidates.length
            ? 'No unique name/token hit or separated fuzzy candidate in learned tabs.'
            : 'No positive owner sample establishes a source tab.',
        };
      const link = stableSelection(best, source);
      if (!link)
        return {
          ...result,
          reason: 'Candidate cannot resolve uniquely to current source cells.',
        };
      if (link.parts)
        return {
          ...result,
          ruleId: 'owner-multipart-source',
          reason:
            'Combined source requires independent card/column validation; no combined snapshot proposed.',
        };
      // A note on a picked example supports its tab, not a generic rename rule.
      const high =
        exact.length === 1 &&
        !positive.some((ref) => ref.link?.gid === best.tab.gid && ref.link.cells);
      const ruleId =
        exact.length === 1
          ? fragment
            ? 'fragment-short-name'
            : shared !== entry.name
              ? 'owner-shared-armor-family'
              : 'unique-name-in-learned-tab'
          : token.length === 1
            ? 'exotic-name-line-or-catalyst'
            : best === typo && !separated
              ? 'separated-typo-name'
              : 'separated-fuzzy-name';
      return {
        ...result,
        confidence: high ? 'high' : 'medium',
        action: 'link',
        link,
        ruleId,
        references: support,
        reason:
          `${ruleId}: unique candidate in learned tab ${best.tab.name}; row ${best.row.rowIndex}; ` +
          `anchor ${JSON.stringify(best.row.anchor ?? null)}; score ${best.score.toFixed(3)}. ` +
          (high
            ? 'Normalized full/first-line name; current resolver confirmed description.'
            : 'Confirm source description; token/rename or selected-cell convention needs review.'),
      };
    };
    const decisions: GuidedDecision[] = [];
    for (const hash of [...record.hashes, ...twins.keys()]) {
      if (onlyHash !== undefined && hash !== onlyHash) continue;
      decisions.push(decide(hash));
      yield;
    }
    const medium = decisions.filter((entry) => entry.confidence === 'medium').length;
    const high = decisions.filter((entry) => entry.confidence === 'high').length;
    const outOfScope = decisions.filter((entry) => entry.confidence === 'out-of-scope').length;
    // Deterministic stratification by outcome, with remaining exceptions available in full below.
    const stratum = (entry: GuidedDecision) =>
      `${entry.ruleId}:${entry.confidence}:${entry.action}`;
    const actionable = decisions.filter((entry) => entry.confidence !== 'out-of-scope');
    const samples = [...new Set(actionable.map(stratum))]
      .flatMap((kind) => actionable.filter((entry) => stratum(entry) === kind).slice(0, 2))
      .map((entry) => entry.hash);
    groups.push({
      id: record.id,
      name: category?.name ?? record.name,
      comment: record.comment,
      pattern:
        'Unique normalized name in an owner-demonstrated tab; fragment prefixes and explicitly approved shared armor families normalized. Exotic name lines, catalyst suffixes and separated fuzzy names require confirmation. No-equivalent families require current owner support and explicit manifest predicates; missing names never prove exclusion.',
      issues,
      entries: decisions,
      high,
      medium,
      outOfScope,
      unresolved: decisions.length - high - medium - outOfScope,
      ownerNote: decisions.some((entry) => entry.confidence === 'unresolved')
        ? `Provide a source row or confirm no equivalent for representative exceptions: ${decisions
            .filter((entry) => entry.confidence === 'unresolved')
            .slice(0, 3)
            .map((entry) => entry.name)
            .join(
              ', ',
            )}. Notes/skips need an explicit decision; do not resolve the whole category from absence alone.`
        : 'No owner exceptions; confirm medium source descriptions individually.',
      samples,
      referenceEvidence: references,
    });
  }
  return groups;
}

// The synchronous consumer and the cooperative worker execute the same planner.
export function guidedDecisions(...args: Parameters<typeof guidedDecisionSteps>): GuidedCategory[] {
  const steps = guidedDecisionSteps(...args);
  let next = steps.next();
  while (!next.done) next = steps.next();
  return next.value;
}

export function guidedRevision(groups: GuidedCategory[]) {
  return sourceFingerprint(groups);
}
