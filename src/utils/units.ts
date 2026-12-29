export type DisplayUnit = 'mm' | 'in';

export const MM_PER_INCH = 25.4;

export function mmToDisplay(mm: number, unit: DisplayUnit): number {
  const val = unit === 'in' ? mm / MM_PER_INCH : mm;
  const precision = unit === 'in' ? 10000 : 1000;
  return Math.round(val * precision) / precision;
}

export function displayToMm(displayVal: number, unit: DisplayUnit): number {
  if (!Number.isFinite(displayVal)) return 0;
  return unit === 'in' ? displayVal * MM_PER_INCH : displayVal;
}

export function unitLabel(unit: DisplayUnit): string {
  return unit === 'in' ? 'in' : 'mm';
}

export function feedUnitLabel(unit: DisplayUnit): string {
  return unit === 'in' ? 'in/min' : 'mm/min';
}

export function formatLength(mm: number, unit: DisplayUnit): string {
  const v = mmToDisplay(mm, unit);
  return unit === 'in' ? `${v.toFixed(3)}"` : `${v.toFixed(2)} mm`;
}
