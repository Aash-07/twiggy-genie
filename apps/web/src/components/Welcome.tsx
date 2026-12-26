import { type FormEvent, useState } from 'react';
import type { ProfileView } from '@twiggy/contracts';
import { api, messageOf } from '../api.ts';
import { Field } from './Field.tsx';
import { Wordmark } from './marks.tsx';
import { ProfileFields, emptyDraft, readDraft } from './ProfileFields.tsx';
import { ThemeSwitch } from './ThemeSwitch.tsx';

export function Welcome({ onSignedIn, notice, invited }: { onSignedIn: (profile: ProfileView) => void; notice: string | null; invited: boolean }) {
  const [signingIn, setSigningIn] = useState(false);
  return (
    <main className="welcome">
      <section className="welcome-pitch">
        <Wordmark as="h1" />
        <p className="welcome-line">
          {invited ? 'A friend wants to order with you. First, what you don’t eat.' : 'First, what you don’t eat. Then just say what you’re craving.'}
        </p>
        <p>
          {invited
            ? 'You will see only dishes that fit you both. The food goes to your friend’s address. The limit and address you enter here are for your own orders later.'
            : 'Genie finds a dish that fits your diet, allergies and budget, shows you the bill, and waits for your yes. Type in English or Hinglish.'}
        </p>
        <p className="hint">This is a simulation. No food is delivered and nothing is charged.</p>
        <ThemeSwitch />
      </section>
      <div className="paper-shadow">
        <section className="paper welcome-form" aria-label={signingIn ? 'Sign in' : 'Get started'}>
          {notice && <p className="alert" role="alert">{notice}</p>}
          {signingIn ? <SignIn onSignedIn={onSignedIn} /> : <Start onSignedIn={onSignedIn} invited={invited} />}
          <button type="button" className="link" onClick={() => setSigningIn(!signingIn)}>
            {signingIn ? 'Start without an account' : 'I have an account'}
          </button>
        </section>
      </div>
    </main>
  );
}

function useSubmit(run: () => Promise<void> | string) {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const started = run();
    if (typeof started === 'string') return setProblem(started);
    setBusy(true);
    setProblem(null);
    try {
      await started;
    } catch (error) {
      setProblem(messageOf(error));
      setBusy(false);
    }
  };
  return { problem, busy, submit };
}

function Start({ onSignedIn, invited }: { onSignedIn: (profile: ProfileView) => void; invited: boolean }) {
  const [draft, setDraft] = useState(emptyDraft);
  const { problem, busy, submit } = useSubmit(() => {
    const read = readDraft(draft);
    return 'missing' in read ? read.missing : api.guest(read.input).then(({ profile }) => onSignedIn(profile));
  });
  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      <ProfileFields draft={draft} onChange={setDraft} />
      {problem && <p className="alert" role="alert">{problem}</p>}
      <button className="primary wide" disabled={busy}>
        {busy ? 'Starting…' : invited ? 'See the menu' : 'Start ordering'}
      </button>
    </form>
  );
}

function SignIn({ onSignedIn }: { onSignedIn: (profile: ProfileView) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { problem, busy, submit } = useSubmit(() =>
    email && password ? api.login({ email, password }).then(({ profile }) => onSignedIn(profile)) : 'Enter your email and password.',
  );
  return (
    <form onSubmit={(event) => void submit(event)} noValidate>
      <Field label="Email">
        {(control) => (
          <input {...control} type="email" autoComplete="username" autoFocus value={email} onChange={(event) => setEmail(event.target.value)} />
        )}
      </Field>
      <Field label="Password">
        {(control) => (
          <input {...control} type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
        )}
      </Field>
      {problem && <p className="alert" role="alert">{problem}</p>}
      <button className="primary wide" disabled={busy}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
