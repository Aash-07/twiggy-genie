import { useCallback, useEffect, useRef, useState } from 'react';
import { type GroupView, type ProfileView, formatRupees } from '@twiggy/contracts';
import { ApiError, api, messageOf } from '../api.ts';
import { ALLERGEN_CHOICES, DIET_CHOICES, joinWords, timeOf } from '../format.ts';
import { POLL_MS } from '../useGenie.ts';
import { Field } from './Field.tsx';
import { FoodMark, Wordmark } from './marks.tsx';
import { ThemeSwitch } from './ThemeSwitch.tsx';

const NAME_LIMIT = 40;

/** The page an invited friend opens. It can add and remove their own dishes, and nothing else. */
export function Join({ code, profile, onLeft }: { code: string; profile: ProfileView; onLeft: () => void }) {
  const [group, setGroup] = useState<GroupView | null>(null);
  const [ended, setEnded] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(profile.email ? profile.name.slice(0, NAME_LIMIT) : '');
  const nameField = useRef<HTMLInputElement>(null);
  const changing = useRef(false);

  const failed = useCallback(
    (error: unknown) => {
      const kind = error instanceof ApiError ? error.body.code : null;
      if (kind === 'UNAUTHENTICATED') onLeft();
      // An ended link, or the host opening their own. Neither gets better by trying again.
      else if (kind === 'NOT_FOUND' || kind === 'INVALID_INPUT') setEnded(messageOf(error));
      else setProblem(messageOf(error));
    },
    [onLeft],
  );
  useEffect(() => {
    if (ended) return;
    const look = () => {
      if (document.hidden) return;
      // A reply that set out before a change of ours would undo it on screen.
      api.group(code).then((view) => changing.current || setGroup(view), failed);
    };
    look();
    const timer = setInterval(look, POLL_MS);
    return () => clearInterval(timer);
  }, [code, ended, failed]);

  const set = async (dish_id: string, quantity: number) => {
    if (!name.trim()) {
      setProblem(`Type your name first, so ${group!.host} knows whose dish it is.`);
      return nameField.current!.focus();
    }
    setBusy(true);
    changing.current = true;
    setProblem(null);
    try {
      setGroup(await api.setPick(code, { dish_id, quantity, name: name.trim() }));
    } catch (error) {
      failed(error);
    }
    changing.current = false;
    setBusy(false);
  };

  if (ended) {
    return (
      <main className="alone">
        <Wordmark />
        <p role="alert">{ended}</p>
        <a className="link" href="/">Go to your own cart</a>
        <ThemeSwitch />
      </main>
    );
  }
  if (!group) {
    return (
      <main className="alone" aria-busy={!problem}>
        <Wordmark />
        {problem ? <p role="alert">{problem}</p> : <p role="status">Opening the order…</p>}
        <ThemeSwitch />
      </main>
    );
  }
  const { host, restaurant, lines, yours, menu } = group;
  const mine = [DIET_CHOICES[profile.diet].rule, ...profile.allergens.map((a) => `no ${ALLERGEN_CHOICES[a].toLowerCase()}`)];
  return (
    <main className="join">
      <header className="join-head">
        <Wordmark />
        <ThemeSwitch />
        <h1>{host === 'Your friend' ? 'Your friend’s' : `${host}’s`} order from {restaurant}</h1>
        <p>Add what you want until {timeOf(group.expires_at)}. {host} sees it straight away, and is the only one who can confirm the order.</p>
      </header>
      <div className="join-yours">
        <div className="paper-shadow">
          <section className="paper" aria-label="Your dishes" aria-busy={busy}>
            <h2>Your dishes</h2>
            <Field label="Your name">
              {(control) => (
                <input {...control} ref={nameField} value={name} maxLength={NAME_LIMIT} autoComplete="given-name" onChange={(event) => setName(event.target.value)} />
              )}
            </Field>
            {!yours.length && <p className="empty">Nothing yet. Add a dish from the menu.</p>}
            {yours.length > 0 && (
              <ul className="lines">
                {yours.map((dish) => (
                  <li key={dish.dish_id}>
                    <FoodMark type={dish.veg_type} />
                    <span className="line-name">{dish.name}</span>
                    <span className="line-money">{formatRupees(dish.price * dish.quantity)}</span>
                    <span className="line-tools">
                      <span className="stepper" role="group" aria-label={`Quantity of ${dish.name}`}>
                        <button type="button" aria-label="One less" disabled={busy || dish.quantity === 1} onClick={() => void set(dish.dish_id, dish.quantity - 1)}>−</button>
                        <output aria-live="polite">{dish.quantity}</output>
                        <button type="button" aria-label="One more" disabled={busy || dish.quantity === 10} onClick={() => void set(dish.dish_id, dish.quantity + 1)}>+</button>
                      </span>
                      <button type="button" className="link" disabled={busy} aria-label={`Remove ${dish.name}`} onClick={() => void set(dish.dish_id, 0)}>Remove</button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {problem && <p className="alert" role="alert">{problem}</p>}
            <p className="hint">The whole order so far: {joinWords(lines.map((line) => `${line.quantity}\u00a0×\u00a0${line.name}`))}.</p>
          </section>
        </div>
      </div>
      <section className="join-menu" aria-labelledby="join-menu">
        <h2 id="join-menu">Menu</h2>
        <p className="hint">
          Listed here: dishes that fit your food rules ({joinWords(mine)}), {host === 'Your friend' ? 'your friend’s' : `${host}’s`}, and what is left of the
          order’s limit. <a className="link" href="/">Change yours</a>
        </p>
        {!menu.length && <p className="empty">Nothing else fits all three.</p>}
        <ul className="options">
          {menu.map((dish) => (
            <li key={dish.dish_id}>
              <div className="option-head">
                <FoodMark type={dish.veg_type} />
                <span className="option-name">{dish.name}</span>
                <strong>{formatRupees(dish.price)}</strong>
              </div>
              <p className="hint">
                {dish.spice_level === 0 ? 'Not spicy' : `Spice ${dish.spice_level} out of 5`}
                {dish.allergens.length > 0 && `. Lists ${joinWords(dish.allergens.map((a) => ALLERGEN_CHOICES[a].toLowerCase()))}`}
              </p>
              <button type="button" className="secondary" disabled={busy} aria-label={`Add ${dish.name}, ${formatRupees(dish.price)}`} onClick={() => void set(dish.dish_id, 1)}>Add</button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
