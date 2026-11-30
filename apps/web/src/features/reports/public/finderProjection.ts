export interface ProjectedRow {
  hash: number;
  name?: string;
  context?: string;
  icon?: string;
}

export interface ProjectedGroup {
  id: string;
  label: string;
  icon?: string;
  rows: ProjectedRow[];
}

export interface ProjectedSection {
  id: string;
  label: string;
  heading: string;
  order: number;
  groupLabel?: string;
  allLabel?: string;
  groups?: ProjectedGroup[];
  rows?: ProjectedRow[];
}

export interface FinderProjection {
  generatorCommit: string;
  sourceCommit: string;
  sections: ProjectedSection[];
}

export const finderProjectionAsset = 'feedback-finder.json';
