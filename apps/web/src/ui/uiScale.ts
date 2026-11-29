export const uiScaleMin = 75;
export const uiScaleMax = 125;
export const uiScaleStep = 5;

export function normalizeUiScale(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(uiScaleMax, Math.max(uiScaleMin, Math.round(value)))
    : 100;
}

export function appliedUiScale(scale: number, width: number): number {
  if (scale <= 100) return scale;
  const floor = width > 700 ? 710 : 260;
  return Math.max(100, Math.min(scale, Math.floor((width / floor) * 100)));
}
