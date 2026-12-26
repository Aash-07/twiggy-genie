import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { type ProfileView, formatRupees } from '@twiggy/contracts';
import { ApiError, api, messageOf } from './api.ts';
import { Composer } from './components/Composer.tsx';
import { Conversation } from './components/Conversation.tsx';
import { AccountDialog, OrdersDialog, RulesDialog } from './components/dialogs.tsx';
import { Header } from './components/Header.tsx';
import { Join } from './components/Join.tsx';
import { Modal } from './components/Modal.tsx';
import type { RuleField } from './components/ProfileFields.tsx';
import { CartReceipt } from './components/Receipt.tsx';
import { Welcome } from './components/Welcome.tsx';
import { Wordmark } from './components/marks.tsx';
import { useGenie } from './useGenie.ts';

type Session = { state: 'checking' } | { state: 'signed_out'; notice: string | null } | { state: 'failed'; problem: string } | { state: 'in'; profile: ProfileView };

/** The code in an invitation link, /join#code, or null on every other page. */
const inviteCode = () => (location.pathname === '/join' ? location.hash.slice(1) : null);
const watchHash = (changed: () => void) => {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
};

export function App() {
  const invite = useSyncExternalStore(watchHash, inviteCode);
  const [session, setSession] = useState<Session>({ state: 'checking' });
  const check = useCallback(async () => {
    try {
      setSession({ state: 'in', profile: (await api.me()).profile });
    } catch (error) {
      const signedOut = error instanceof ApiError && error.body.code === 'UNAUTHENTICATED';
      setSession(signedOut ? { state: 'signed_out', notice: null } : { state: 'failed', problem: messageOf(error) });
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state changes only after the request returns
    void check();
  }, [check]);

  const leave = useCallback(() => setSession({ state: 'signed_out', notice: 'Your session ended. Sign in, or start again.' }), []);
  const setProfile = (profile: ProfileView) => setSession({ state: 'in', profile });
  if (session.state === 'checking') return <Waiting text="Opening Twiggy" />;
  if (session.state === 'failed') return <Broken problem={session.problem} onRetry={() => void check()} />;
  if (session.state === 'signed_out') return <Welcome onSignedIn={setProfile} notice={session.notice} invited={invite !== null} />;
  if (invite !== null) return <Join key={invite} code={invite} profile={session.profile} onLeft={leave} />;
  return (
    <Room
      profile={session.profile} onProfile={setProfile}
      onLeft={(notice) => setSession({ state: 'signed_out', notice })}
    />
  );
}

const Waiting = ({ text }: { text: string }) => (
  <main className="alone" aria-busy="true"><Wordmark /><p role="status">{text}…</p></main>
);
const Broken = ({ problem, onRetry }: { problem: string; onRetry: () => void }) => (
  <main className="alone">
    <Wordmark />
    <p role="alert">{problem}</p>
    <button type="button" className="primary" onClick={onRetry}>Try again</button>
  </main>
);

const watch = (query: string) => (changed: () => void) => {
  const media = window.matchMedia(query);
  media.addEventListener('change', changed);
  return () => media.removeEventListener('change', changed);
};
const WIDE = '(min-width: 62rem)';
const watchWide = watch(WIDE);
const watchOnline = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
};

type Panel = { kind: 'rules'; focus: RuleField } | { kind: 'orders' } | { kind: 'account' } | { kind: 'cart' } | null;

function Room({ profile, onProfile, onLeft }: { profile: ProfileView; onProfile: (profile: ProfileView) => void; onLeft: (notice: string | null) => void }) {
  const genie = useGenie(() => onLeft('Your session ended. Sign in, or start again.'));
  const [panel, setPanel] = useState<Panel>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const aside = useRef<HTMLElement>(null);
  const wide = useSyncExternalStore(watchWide, () => window.matchMedia(WIDE).matches);
  const online = useSyncExternalStore(watchOnline, () => navigator.onLine);

  const ready = genie.status === 'ready';
  useEffect(() => {
    // On a phone this would open the keyboard over the page.
    if (ready && window.matchMedia('(pointer: fine)').matches) input.current?.focus();
  }, [ready]);

  if (genie.status === 'loading') return <Waiting text="Finding your last conversation" />;
  if (genie.status === 'failed') return <Broken problem={genie.problem!} onRetry={() => void genie.reload()} />;

  const goToApproval = () => {
    setPanel(null);
    // After the drawer has closed and given focus back.
    requestAnimationFrame(() => {
      const bill = document.getElementById('open-bill');
      bill?.scrollIntoView({ block: 'center' });
      bill?.querySelector<HTMLElement>('.actions button')?.focus();
    });
  };
  const edit = () => {
    if (wide) aside.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    else setPanel({ kind: 'cart' });
  };
  const receipt = <CartReceipt genie={genie} onGoToApproval={goToApproval} />;
  const { cart } = genie;
  const close = () => setPanel(null);

  return (
    <div className="room">
      <Header
        profile={profile} onEdit={(focus) => setPanel({ kind: 'rules', focus })}
        onOrders={() => setPanel({ kind: 'orders' })} onAccount={() => setPanel({ kind: 'account' })}
      />
      <main className="chat">
        {!online && <p className="banner" role="status">You are offline. Nothing can be ordered until you are back.</p>}
        {genie.assistant.mode === 'basic' && (
          <p className="banner">Basic mode: no language model is connected, so Genie reads messages with simple rules. Short, plain requests work best.</p>
        )}
        <div className="chat-scroll" tabIndex={0} role="region" aria-label="Conversation">
          <Conversation genie={genie} profile={profile} onEdit={edit} />
        </div>
        {!wide && cart && cart.item_count > 0 && (
          <button type="button" className="cart-bar" onClick={() => setPanel({ kind: 'cart' })}>
            <span>{cart.item_count} {cart.item_count === 1 ? 'item' : 'items'} in your cart</span>
            <strong>{formatRupees(cart.total)}</strong>
          </button>
        )}
        <Composer genie={genie} inputRef={input} />
      </main>
      {wide && <aside className="side" ref={aside}>{receipt}</aside>}
      {panel?.kind === 'cart' && !wide && <Modal title="Your cart" onClose={close} drawer>{receipt}</Modal>}
      {panel?.kind === 'rules' && <RulesDialog profile={profile} focus={panel.focus} genie={genie} onSaved={onProfile} onClose={close} />}
      {panel?.kind === 'orders' && <OrdersDialog genie={genie} onClose={close} />}
      {panel?.kind === 'account' && (
        <AccountDialog profile={profile} genie={genie} onSaved={onProfile} onSignedOut={() => onLeft(null)} onClose={close} />
      )}
    </div>
  );
}
