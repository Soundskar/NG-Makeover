import { useI18n } from '../../i18n/i18n';
import { haptic } from '../../lib/haptics';
import { SOURCES, type Source } from './data';

/** Where she heard of us. Tapping the chosen one again clears it. */
export function SourceChips({ value, onChange }: { value: Source | null; onChange: (s: Source | null) => void }) {
  const { t } = useI18n();
  return (
    <div className="chips" style={{ flexWrap: 'wrap' }}>
      {SOURCES.map((s) => (
        <button key={s} type="button" className="chip" aria-pressed={value === s}
          onClick={() => { haptic(); onChange(value === s ? null : s); }}>{t(`source_${s}`)}</button>
      ))}
    </div>
  );
}
