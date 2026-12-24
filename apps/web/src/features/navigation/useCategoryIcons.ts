import { useEffect } from 'react';
import { dropOldIconFiles, loadIconFiles, sparesData } from '../../services/iconFiles';
import type { EditorData } from '../../stores/data';
import type { CategorySection } from './catalog';
import { afterPaint } from './FinderIcon';

/** The icon files a finder category draws from: it can list items of several game categories. */
function filesOf(section: CategorySection | undefined, categories: EditorData['categories']) {
  const ids = new Set(section?.items.map((item) => item.categoryId));
  return categories.flatMap(({ id, icons }) => (ids.has(id) ? (icons ?? []) : []));
}

const none: readonly CategorySection[] = [];

/**
 * Loads the icons of the open category, then of the ones after and before it, and then of all
 * others, so that a list opens, scrolls, and steps with its pictures in place. A page whose lists
 * mix categories gives none.
 */
export function useCategoryIcons(
  data: EditorData | null,
  sections = none,
  open?: CategorySection,
): void {
  const categories = data?.categories;
  useEffect(() => {
    if (!categories) return;
    let live = true;
    afterPaint(() => {
      if (!live) return;
      const all = new Set(categories.flatMap(({ icons }) => icons ?? []));
      if (!all.size) return;
      const at = open ? sections.indexOf(open) : -1;
      const own = at < 0 ? [] : filesOf(open, categories);
      const near = at < 0 ? [] : [sections[at + 1], sections[at - 1]];
      const names = [...own, ...near.flatMap((section) => filesOf(section, categories))];
      void loadIconFiles(sparesData() ? names : [...names, ...all], new Set(own)).then(
        (complete) => (complete ? dropOldIconFiles(all) : undefined),
      );
    });
    return () => {
      live = false;
    };
  }, [categories, sections, open]);
}
