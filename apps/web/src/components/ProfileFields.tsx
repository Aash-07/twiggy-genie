import { useId } from 'react';
import { ALLERGENS, type Allergen, CITIES, type City, DIETS, type Diet, type ProfileView } from '@twiggy/contracts';
import type { GuestInput } from '../api.ts';
import { ALLERGEN_CHOICES, DIET_CHOICES } from '../format.ts';
import { Field } from './Field.tsx';

export type RuleField = 'diet' | 'allergens' | 'budget' | 'address';
export interface Draft {
  diet: Diet | '';
  allergens: Allergen[];
  /** An empty allergy list must be a choice, not an oversight. */
  noAllergies: boolean;
  budget: string;
  line: string;
  city: City | '';
}

export const emptyDraft: Draft = { diet: '', allergens: [], noAllergies: false, budget: '500', line: '', city: '' };
export const draftFrom = (profile: ProfileView): Draft => ({
  diet: profile.diet, allergens: profile.allergens, noAllergies: !profile.allergens.length, budget: String(profile.budget),
  line: profile.address.line, city: profile.address.city,
});

export function readDraft(draft: Draft): { input: GuestInput } | { missing: string } {
  const budget = Number(draft.budget);
  const line = draft.line.trim();
  if (!draft.diet) return { missing: 'Choose what you eat.' };
  if (!draft.allergens.length && !draft.noAllergies) return { missing: 'Choose your allergies, or choose "None of these".' };
  if (!Number.isFinite(budget) || budget <= 0 || budget > 100_000) return { missing: 'Enter a spending limit between ₹1 and ₹1,00,000.' };
  if (!draft.city) return { missing: 'Choose a city.' };
  if (line.length < 3) return { missing: 'Enter a delivery address.' };
  return { input: { diet: draft.diet, allergens: draft.allergens, budget, address: { line, city: draft.city } } };
}

export function ProfileFields({ draft, onChange, focus }: { draft: Draft; onChange: (draft: Draft) => void; focus?: RuleField }) {
  const id = useId();
  const set = (part: Partial<Draft>) => onChange({ ...draft, ...part });
  const toggle = (allergen: Allergen) => {
    const allergens = draft.allergens.includes(allergen) ? draft.allergens.filter((a) => a !== allergen) : [...draft.allergens, allergen];
    set({ allergens, noAllergies: false });
  };
  return (
    <>
      <fieldset>
        <legend>What do you eat?</legend>
        <div className="choices">
          {DIETS.map((diet, i) => (
            <label key={diet} className="choice">
              <input
                type="radio" name={`${id}-diet`} checked={draft.diet === diet} onChange={() => set({ diet })}
                data-focus={(focus === 'diet' && (draft.diet ? draft.diet === diet : i === 0)) || undefined}
              />
              <span>
                {DIET_CHOICES[diet].label}
                <small>{DIET_CHOICES[diet].detail}</small>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>What must Genie never order?</legend>
        <div className="choices choices-tight">
          {ALLERGENS.map((allergen, i) => (
            <label key={allergen} className="choice">
              <input
                type="checkbox" checked={draft.allergens.includes(allergen)} onChange={() => toggle(allergen)}
                data-focus={(focus === 'allergens' && i === 0) || undefined}
              />
              <span>{ALLERGEN_CHOICES[allergen]}</span>
            </label>
          ))}
          <label className="choice">
            <input type="checkbox" checked={draft.noAllergies} onChange={() => set({ allergens: [], noAllergies: !draft.noAllergies })} />
            <span>None of these</span>
          </label>
        </div>
        <p className="hint">Genie checks the allergens each menu lists. It cannot see a kitchen, so ask the restaurant if your allergy is severe.</p>
      </fieldset>
      <div className="field-row">
        <Field label="Spending limit for one order">
          {(control) => (
            <span className="money-input">
              <span aria-hidden="true">₹</span>
              <input
                {...control} inputMode="numeric" value={draft.budget} data-focus={focus === 'budget' || undefined}
                onChange={(event) => set({ budget: event.target.value.replace(/[^\d.]/g, '') })}
              />
            </span>
          )}
        </Field>
        <Field label="City">
          {(control) => (
            <select {...control} value={draft.city} onChange={(event) => set({ city: event.target.value as City })}>
              <option value="" disabled>
                Choose a city
              </option>
              {CITIES.map((city) => (
                <option key={city}>{city}</option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <Field label="Delivery address" hint="Distances are measured from the city centre, so delivery times are estimates.">
        {(control) => (
          <input
            {...control} value={draft.line} maxLength={200} autoComplete="street-address" data-focus={focus === 'address' || undefined}
            onChange={(event) => set({ line: event.target.value })}
          />
        )}
      </Field>
    </>
  );
}
