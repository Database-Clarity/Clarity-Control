/** Category ids retired by the rename, including ids kept only in archived records. */
export const renamedCategoryKeys = {
  'weapon-trait-enhanced': 'enhanced-weapon-trait',
  'weapon-trait-exotic': 'exotic-weapon-trait',
  'weapon-trait-enhanced-exotic': 'enhanced-exotic-weapon-perk',
  'weapon-trait-origin': 'origin-trait',
  'weapon-trait-origin-enhanced': 'enhanced-origin-trait',
  'weapon-trait-origin-exotic': 'exotic-origin-trait',
  'weapon-trait-origin-enhanced-exotic': 'enhanced-exotic-origin-trait',
  'weapon-frame-enhanced': 'enhanced-frame',
  'weapon-frame-exotic': 'exotic-frame',
  'weapon-frame-enhanced-exotic': 'enhanced-exotic-frame',
  'weapon-catalyst-exotic': 'exotic-catalyst',
  'weapon-mod-enhanced': 'enhanced-weapon-mod',
  'weapon-mod-enhanced-exotic': 'enhanced-exotic-weapon-mod',
  'weapon-perk': 'weapon-part',
  'weapon-perk-enhanced': 'enhanced-weapon-part',
  'weapon-perk-exotic': 'exotic-weapon-part',
  'weapon-perk-enhanced-exotic': 'enhanced-exotic-weapon-part',
  'weapon-attachment': 'stat-only-part',
  'attachment-effect': 'part-with-effects',
  'armor-trait-exotic': 'exotic-armor',
  'armor-trait-exotic-class-item': 'exotic-class-item',
  'armor-mod-general': 'armor-mod',
  'armor-mod-stat': 'stat-only-armor-mod',
  'armor-mod-combat': 'combat-mod',
  'armor-mod-activity': 'activity-mod',
  'armor-mod-seasonal': 'artifact-perk',
  'subclass-fragment': 'fragment',
  'subclass-aspect': 'aspect',
  'subclass-super': 'super',
  'subclass-grenade': 'grenade-ability',
  'subclass-melee': 'melee-ability',
  'subclass-class': 'class-ability',
  'subclass-movement': 'movement-ability',
  verbs: 'keyword',
} as const;

const current = new Map<string, string>(Object.entries(renamedCategoryKeys));
const historical = new Map([...current].map(([before, after]) => [after, before]));

export const currentCategoryKey = (id: string) => current.get(id) ?? id;

/** For existing matching rules and persisted pointers that still use the historical namespace. */
export const historicalCategoryKey = (id: string) => historical.get(id) ?? id;

export const isHistoryOnlyCategory = (id: string) => currentCategoryKey(id) === 'combat-mod';
