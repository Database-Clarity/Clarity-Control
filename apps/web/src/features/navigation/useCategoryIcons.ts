import { useEffect } from 'react';
import { dropOldIconFiles, loadIconFiles } from '../../services/iconFiles';
import { sparesData } from '../../ui/useMedia';
import { afterPaint } from './FinderIcon';

export interface IconCategory {
  id: string;
  icons?: readonly string[];
}
export interface IconSection {
  items: readonly { categoryId: string }[];
}

/** The icon files a finder category draws from: it can list items of several game categories. */
function filesOf(section: IconSection | undefined, categories: readonly IconCategory[]) {
  const ids = new Set(section?.items.map((item) => item.categoryId));
  return categories.flatMap(({ id, icons }) => (ids.has(id) ? (icons ?? []) : []));
}

const none: readonly IconSection[] = [];

/**
 * Loads the icons of the open category, then of the ones after and before it, and then of all
 * others, so that a list opens, scrolls, and steps with its pictures in place. A page whose lists
 * mix categories gives none. Without `all`, the others are left out, as on a phone.
 */
export function useCategoryIcons(
  data: { categories: readonly IconCategory[] } | null,
  sections = none,
  open?: IconSection,
  all = true,
): void {
  const categories = data?.categories;
  useEffect(() => {
    if (!categories) return;
    let live = true;
    afterPaint(() => {
      if (!live) return;
      const files = new Set(categories.flatMap(({ icons }) => icons ?? []));
      if (!files.size) return;
      const at = open ? sections.indexOf(open) : -1;
      const own = at < 0 ? [] : filesOf(open, categories);
      const near = at < 0 ? [] : [sections[at + 1], sections[at - 1]];
      const names = [...own, ...near.flatMap((section) => filesOf(section, categories))];
      void loadIconFiles(all && !sparesData() ? [...names, ...files] : names, new Set(own)).then(
        (complete) => (complete ? dropOldIconFiles(files) : undefined),
      );
    });
    return () => {
      live = false;
    };
  }, [categories, sections, open, all]);
}
