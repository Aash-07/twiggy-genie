import { type FormEvent, useEffect, useState } from 'react';
import { type OrderHistoryResult, type ProfileView, formatRupees } from '@twiggy/contracts';
import { type AccessToken, api, messageOf } from '../api.ts';
import { STATUS_TEXT, dayOf, timeOf } from '../format.ts';
import type { Genie } from '../useGenie.ts';
import { Field } from './Field.tsx';
import { Modal } from './Modal.tsx';
import { type RuleField, ProfileFields, draftFrom, readDraft } from './ProfileFields.tsx';

/* ---------- the standing rule ---------- */

export function RulesDialog({ profile, focus, genie, onSaved, onClose }: {
  profile: ProfileView; focus: RuleField; genie: Genie; onSaved: (profile: ProfileView) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => draftFrom(profile));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const read = readDraft(draft);
    if ('missing' in read) return setProblem(read.missing);
    setBusy(true);
    try {
      const saved = await api.saveProfile(read.input);
      genie.cartRechecked(saved.cart);
      onSaved(saved.profile);
      onClose();
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  };
  return (
    <Modal title="Your order rules" onClose={onClose}>
      <form onSubmit={(event) => void save(event)} noValidate>
        <ProfileFields draft={draft} onChange={setDraft} focus={focus} />
        {genie.openPreviewId && <p className="note">Saving closes the bill that is waiting for your yes. Genie will work it out again.</p>}
        {problem && <p className="alert" role="alert">{problem}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save rules'}</button>
      </form>
    </Modal>
  );
}

/* ---------- orders ---------- */

export function OrdersDialog({ genie, onClose }: { genie: Genie; onClose: () => void }) {
  const [history, setHistory] = useState<OrderHistoryResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    api.history().then(setHistory, (error: unknown) => setProblem(messageOf(error)));
  }, []);
  const orders = Object.values(genie.orders).sort((a, b) => Date.parse(b.placed_at) - Date.parse(a.placed_at));
  const usual = history?.favourites[0];
  return (
    <Modal title="Your orders" onClose={onClose}>
      {problem && <p className="alert" role="alert">{problem}</p>}
      {usual && (
        <section className="usual">
          <h3>Your usual</h3>
          <p>
            {usual.name} from {usual.restaurant_name}, {formatRupees(usual.current_price)} today. Delivered {usual.times_ordered}{' '}
            {usual.times_ordered === 1 ? 'time' : 'times'}.
          </p>
          {usual.eligible_now ? (
            <button
              type="button" className="primary" disabled={genie.busy}
              onClick={() => {
                genie.say('My usual');
                onClose();
              }}
            >
              Ask for my usual
            </button>
          ) : (
            <p className="note">Not available now. {usual.blocked_reasons[0]?.message}</p>
          )}
        </section>
      )}
      {!orders.length && <p className="empty">No orders yet. Once something is delivered, you can ask Genie for “my usual”.</p>}
      <ul className="order-list">
        {orders.map((order) => (
          <li key={order.order_id}>
            <strong>{order.restaurant.name}</strong>
            <span className="line-money">{formatRupees(order.total)}</span>
            <span>{order.lines.map((line) => `${line.quantity} × ${line.name}`).join(', ')}</span>
            <span className="hint">{STATUS_TEXT[order.status]}. Ordered {dayOf(order.placed_at)}, {timeOf(order.placed_at)}. {order.order_id}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/* ---------- account and other assistants ---------- */

export function AccountDialog({ profile, genie, onSaved, onSignedOut, onClose }: {
  profile: ProfileView; genie: Genie; onSaved: (profile: ProfileView) => void; onSignedOut: () => void; onClose: () => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const leave = () => api.logout().then(onSignedOut, (error: unknown) => setProblem(messageOf(error)));
  return (
    <Modal title="Account" onClose={onClose}>
      {profile.email ? (
        <p>Signed in as {profile.email}.</p>
      ) : (
        <KeepForm onSaved={onSaved} />
      )}
      <section>
        <h3>Chat</h3>
        <p>Start with an empty conversation. Your cart and orders stay.</p>
        <button type="button" className="secondary" disabled={genie.busy} onClick={() => void genie.newChat().then(onClose, (error: unknown) => setProblem(messageOf(error)))}>
          Start a new chat
        </button>
      </section>
      <Assistants />
      {problem && <p className="alert" role="alert">{problem}</p>}
      <section>
        <button type="button" className="secondary" onClick={() => void leave()}>{profile.email ? 'Sign out' : 'Leave without saving'}</button>
        {!profile.email && <p className="hint">You are using Twiggy as a guest. If you leave, you cannot get back to this cart or these orders.</p>}
      </section>
    </Modal>
  );
}

function KeepForm({ onSaved }: { onSaved: (profile: ProfileView) => void }) {
  const [values, setValues] = useState({ name: '', email: '', password: '' });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = (name: keyof typeof values, label: string, extra: { type?: string; autoComplete: string }) => (
    <Field label={label}>
      {(control) => <input {...control} {...extra} value={values[name]} onChange={(event) => setValues({ ...values, [name]: event.target.value })} />}
    </Field>
  );
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!values.name.trim() || !values.email.includes('@')) return setProblem('Enter your name and email.');
    if (values.password.length < 10) return setProblem('Use a password of at least 10 characters.');
    setBusy(true);
    try {
      onSaved((await api.keep(values)).profile);
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(event) => void save(event)} noValidate>
      <h3>Save this as an account</h3>
      <p>Keep your rules, cart and orders, and sign in from anywhere.</p>
      {field('name', 'Name', { autoComplete: 'name' })}
      {field('email', 'Email', { type: 'email', autoComplete: 'email' })}
      {field('password', 'Password, at least 10 characters', { type: 'password', autoComplete: 'new-password' })}
      {problem && <p className="alert" role="alert">{problem}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save account'}</button>
    </form>
  );
}

function Assistants() {
  const [tokens, setTokens] = useState<AccessToken[]>([]);
  const [issued, setIssued] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = () => api.tokens().then(setTokens, (error: unknown) => setProblem(messageOf(error)));
  useEffect(() => {
    void refresh();
  }, []);
  const url = `${window.location.origin}/mcp`;
  const create = async () => {
    setProblem(null);
    setCopied(false);
    try {
      setIssued((await api.createToken(`Assistant, ${dayOf(new Date().toISOString())}`)).token);
      await refresh();
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  const revoke = async (id: string) => {
    try {
      await api.revokeToken(id);
      setIssued(null);
      await refresh();
    } catch (error) {
      setProblem(messageOf(error));
    }
  };
  const live = tokens.filter((token) => token.active);
  return (
    <section>
      <h3>Use Twiggy from another assistant</h3>
      <p>Connect any assistant that supports MCP over Streamable HTTP. It gets the same tools and the same limits as Genie.</p>
      <p>Server address: <code className="secret">{url}</code></p>
      <p className="note">An assistant with your token can order for you without a button press here. Create a token only for one you trust.</p>
      {issued ? (
        <div className="field">
          <span>Your token. Copy it now, because it is not shown again.</span>
          <code className="secret">{issued}</code>
          <button type="button" className="secondary" onClick={() => void navigator.clipboard.writeText(issued).then(() => setCopied(true), () => setProblem('Copying was blocked. Select the token and copy it.'))}>
            {copied ? 'Copied' : 'Copy token'}
          </button>
        </div>
      ) : (
        <button type="button" className="secondary" onClick={() => void create()}>Create a token</button>
      )}
      {problem && <p className="alert" role="alert">{problem}</p>}
      <ul className="token-list">
        {live.map((token) => (
          <li key={token.id}>
            <span>{token.label}, ends in {token.hint.slice(-4)}. Works until {dayOf(token.expires_at)}.</span>
            <button type="button" className="link" onClick={() => void revoke(token.id)} aria-label={`Revoke ${token.label}`}>Revoke</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
