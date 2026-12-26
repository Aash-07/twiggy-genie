import type { VegType } from '@twiggy/contracts';

const MARKS: Record<VegType, string> = { veg: 'Veg', egg: 'Contains egg', nonveg: 'Non-veg' };

/** The mark printed on food packets in India: a dot for veg, a triangle for non-veg. */
export function FoodMark({ type }: { type: VegType }) {
  return (
    <svg className={`mark mark-${type}`} viewBox="0 0 16 16" role="img" aria-label={MARKS[type]}>
      <rect x="1" y="1" width="14" height="14" rx="1.500" fill="none" stroke="currentColor" strokeWidth="1.600" />
      {type === 'nonveg' ? <path d="M8 4.200 12 11.500H4Z" fill="currentColor" /> : <circle cx="8" cy="8" r="3.600" fill="currentColor" />}
    </svg>
  );
}

/** A twig grows out of the i. */
export function Wordmark({ as: Tag = 'span' }: { as?: 'span' | 'h1' }) {
  return (
    <Tag className="wordmark">
      <span className="sr-only">Twiggy</span>
      <span aria-hidden="true">
        tw
        <span className="wordmark-i">
          ı
          <svg viewBox="0 0 20 18">
            <path d="M4 18C3.500 8.500 8.500 2 19 1.500 19.500 11 14 17 4 18Z" />
          </svg>
        </span>
        ggy
      </span>
    </Tag>
  );
}
