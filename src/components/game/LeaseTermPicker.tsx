import { leaseTermsUpTo } from '@/lib/lease-terms';

/** CR-131: the offered lease terms with their discount; used on the market and at renewal. */
export function LeaseTermPicker({ label, value, maxWeeks, disabled = false, onChange }: { label: string; value: number; maxWeeks: number; disabled?: boolean; onChange: (weeks: number) => void }) {
  return <div role="group" aria-label={label} className="space-y-2">
    <p className="text-sm">{label}</p>
    <div className="flex flex-wrap gap-2">
      {leaseTermsUpTo(maxWeeks).map(t => {
        const active = t.weeks === value;
        return <button key={t.weeks} type="button" disabled={disabled} aria-pressed={active} onClick={() => onChange(t.weeks)}
          className={`readout rounded-sm border px-3 py-1.5 text-left text-xs transition-colors disabled:opacity-50 ${active ? 'border-primary/60 bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:border-primary/40 hover:text-foreground'}`}>
          <span className="block font-semibold">{t.weeks} {t.weeks === 1 ? 'week' : 'weeks'}</span>
          <span className="block">{t.discount > 0 ? `−${Math.round(t.discount * 100)}%` : 'Full rate'}</span>
        </button>;
      })}
    </div>
  </div>;
}
