import { CLASSIC, levelTypeInfo } from '../lib/levelTypes';

/** "001 Classic" / "002 Time Attack" pill; unknown ids show in red. */
export function LevelTypeBadge({ type }: { type?: string | null }) {
  const id = type ?? CLASSIC;
  const info = levelTypeInfo(id);
  return (
    <span className={`badge type-${info ? id : 'unknown'}`} title={info ? `Level type ${id}` : `Unknown level type ${id}`}>
      {id} {info?.name ?? 'unknown'}
    </span>
  );
}
