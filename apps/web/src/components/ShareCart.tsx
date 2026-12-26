import { useRef, useState } from 'react';
import type { CartLinkView } from '@twiggy/contracts';
import { messageOf } from '../api.ts';
import { joinWords, timeOf } from '../format.ts';
import type { Genie } from '../useGenie.ts';
import { Field } from './Field.tsx';

/** Names come from the friends themselves, so they are only ever shown as text. */
export function addedBy(picks: CartLinkView['picks'], dishId: string) {
  const names = picks.filter((pick) => pick.dish_id === dishId).map((pick) => (pick.quantity > 1 ? `${pick.name} (${pick.quantity})` : pick.name));
  return names.length > 0 && <span className="line-note">Added by {joinWords(names)}</span>;
}

/** The invitation. The code sits after the #, which browsers never send to a server. */
export function ShareCart({ genie }: { genie: Genie }) {
  const { link } = genie.share;
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const run = async (change: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    setCopied(false);
    await change().catch((error: unknown) => setProblem(messageOf(error)));
    setBusy(false);
  };
  const copy = async () => {
    field.current!.select();
    // Browsers refuse the clipboard without permission or HTTPS. The link is selected by then, so it can be copied by hand.
    await navigator.clipboard?.writeText(field.current!.value).then(() => setCopied(true), () => undefined);
  };
  return (
    <div className="share">
      {link ? (
        <>
          <Field label="Link for friends" hint={`They can add dishes until ${timeOf(link.expires_at)}. Only you can confirm the order.`}>
            {(control) => (
              <span className="share-row">
                <input {...control} ref={field} readOnly value={`${location.origin}/join#${link.code}`} onFocus={(event) => event.target.select()} />
                <button type="button" className="secondary" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy link'}</button>
              </span>
            )}
          </Field>
          <button type="button" className="link" disabled={busy} onClick={() => void run(genie.stopSharing)}>Stop sharing</button>
        </>
      ) : (
        <button type="button" className="link" disabled={busy} onClick={() => void run(genie.shareCart)}>Let friends add to this order</button>
      )}
      <span className="sr-only" role="status">{copied && 'Link copied'}</span>
      {problem && <p className="alert" role="alert">{problem}</p>}
    </div>
  );
}
