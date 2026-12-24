import { useEffect, useMemo, useState } from 'react';
import { generatorSource } from '../../../services/generatorSource';
import { useCategoryIcons, type IconCategory } from '../../navigation/useCategoryIcons';
import { loadedIcon } from '../../../services/iconFiles';
import { sparesData } from '../../../ui/useMedia';
import { loadedIcons } from './ItemIdentity';
import type { Entry } from './feedbackFinderCatalog';
import type { ProjectedSection } from './finderProjection';

loadedIcons.find = loadedIcon;

export interface PickerCatalog {
  entries: ReadonlyMap<number, Entry>;
  sections: readonly ProjectedSection[];
}

/** The live list: the name of an icon file changes with its content, so a build cannot hold it. */
async function iconCategories(): Promise<IconCategory[]> {
  const response = await fetch(`${generatorSource}/categories.json`, { priority: 'low' });
  const list: unknown = response.ok ? await response.json() : [];
  if (!Array.isArray(list)) return [];
  return (list as IconCategory[]).filter((category) => Array.isArray(category?.icons));
}

/**
 * Loads the picker's icons once its catalog is there, which is after the form: those of the chosen
 * category, or else of the first one, and of the ones beside it. All others follow when the list of
 * all categories opens. Above a form (`embedded`), a phone waits for a chosen category or an open
 * list: many visitors only fill in the form. Without them, icons come from Bungie.
 */
export function useReportIcons(
  catalog: PickerCatalog | undefined,
  section: ProjectedSection | undefined,
  open: boolean,
  embedded: boolean,
): void {
  const [categories, setCategories] = useState<IconCategory[]>();
  useEffect(() => {
    if (!catalog) return;
    let live = true;
    iconCategories().then(
      (list) => live && setCategories(list),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [catalog]);
  const data = useMemo(() => (categories ? { categories } : null), [categories]);
  const sections = useMemo(
    () =>
      (catalog?.sections ?? []).map(({ rows = [], groups = [] }) => ({
        items: [...rows, ...groups.flatMap((group) => group.rows)].flatMap(
          ({ hash }) => catalog!.entries.get(hash) ?? [],
        ),
      })),
    [catalog],
  );
  const [all, setAll] = useState(false);
  if (open && !section && !all) setAll(true);
  const first = all || !embedded || !sparesData() ? 0 : -1;
  const at = section ? catalog!.sections.indexOf(section) : first;
  useCategoryIcons(data, sections, sections[at], all);
}
