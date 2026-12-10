// Level type registry (tapout_app/TIME_ATTACK.md section 14.1). The id is a
// three-digit string; a new mode gets the next id ('003', ...) and one entry
// here. The type belongs to the whole pack; a missing type means '001'.
// An unknown id is never published (it would be played as classic by nobody:
// the app hides packs of a type it does not know).

export interface LevelTypeInfo {
  id: string;
  name: string;
  /** Lowest app build (Android versionCode) that can play this type. */
  minAppVersion: number;
  /** `format` written into the bundle's pack.json. */
  bundleFormat: number;
  /** Every index.json entry needs `ta` timings (TIME_ATTACK.md 14.3). */
  needsTimings: boolean;
}

export const CLASSIC = '001';
export const TIME_ATTACK = '002';
export const LEVEL_TYPE_ID_RE = /^[0-9]{3}$/;

/** First app build that knows level types / format 2 bundles. */
export const LEVEL_TYPES_MIN_APP = 8;

export const LEVEL_TYPES: Record<string, LevelTypeInfo> = {
  [CLASSIC]: { id: CLASSIC, name: 'Classic', minAppVersion: 1, bundleFormat: 1, needsTimings: false },
  [TIME_ATTACK]: { id: TIME_ATTACK, name: 'Time Attack', minAppVersion: LEVEL_TYPES_MIN_APP, bundleFormat: 2, needsTimings: true },
};

export function levelTypeInfo(id: string | null | undefined): LevelTypeInfo | null {
  return LEVEL_TYPES[id ?? CLASSIC] ?? null;
}

/** "002 Time Attack", or the bare id for an unknown type. */
export function levelTypeLabel(id: string | null | undefined): string {
  const t = levelTypeInfo(id);
  return t ? `${t.id} ${t.name}` : `${id} (unknown)`;
}
