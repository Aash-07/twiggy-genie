import type { ProfileView } from '@twiggy/contracts';
import { formatRupees } from '@twiggy/contracts';
import { ALLERGEN_CHOICES, DIET_CHOICES, joinWords } from '../format.ts';
import type { RuleField } from './ProfileFields.tsx';
import { Wordmark } from './marks.tsx';
import { ThemeSwitch } from './ThemeSwitch.tsx';

/** The standing rule, written as a sentence. Every underlined part can be changed. */
export function Header({ profile, onEdit, onOrders, onAccount }: {
  profile: ProfileView; onEdit: (field: RuleField) => void; onOrders: () => void; onAccount: () => void;
}) {
  const { diet, allergens, budget, address } = profile;
  const part = (field: RuleField, text: string, label: string) => (
    <button type="button" className="rule" aria-label={`${label}: ${text}. Change`} onClick={() => onEdit(field)}>
      {text}
    </button>
  );
  return (
    <header className="top">
      <Wordmark as="h1" />
      <p className="rules">
        Genie orders {part('diet', DIET_CHOICES[diet].rule, 'Diet')} food with{' '}
        {allergens.length ? (
          <>no {part('allergens', joinWords(allergens.map((a) => ALLERGEN_CHOICES[a].toLowerCase()), 'or'), 'Allergies')}</>
        ) : (
          part('allergens', 'nothing to avoid', 'Allergies')
        )}
        , up to {part('budget', formatRupees(budget), 'Spending limit')}, to {part('address', `${address.line}, ${address.city}`, 'Address')}.
      </p>
      <nav className="top-links" aria-label="Your account">
        <button type="button" className="quiet" onClick={onOrders}>Orders</button>
        <button type="button" className="quiet" onClick={onAccount}>Account</button>
        <ThemeSwitch />
      </nav>
    </header>
  );
}
