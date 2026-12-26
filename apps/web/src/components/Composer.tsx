import { type KeyboardEvent, type PointerEvent, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { textOf } from './Conversation.tsx';
import type { Genie } from '../useGenie.ts';
import { canSpeak, speak, useVoice } from '../useVoice.ts';
import { Modal } from './Modal.tsx';

const remembered = (name: string) => localStorage.getItem(name) === 'on';
const remember = (name: string, on: boolean) => (on ? localStorage.setItem(name, 'on') : localStorage.removeItem(name));

export function Composer({ genie, inputRef }: { genie: Genie; inputRef: RefObject<HTMLTextAreaElement | null> }) {
  const [text, setText] = useState('');
  const [voiceOn, setVoiceOn] = useState(() => remembered('twiggy-voice'));
  const [readAloud, setReadAloud] = useState(() => remembered('twiggy-read-aloud'));
  const [asking, setAsking] = useState(false);
  const before = useRef('');
  const heard = useCallback((words: string) => setText([before.current, words].filter(Boolean).join(' ')), []);
  const voice = useVoice(heard);

  const { busy } = genie;
  const last = genie.turns.at(-1);
  const spoken = useRef<string | null>(null);
  const wasBusy = useRef(false);
  useEffect(() => {
    // Speak only an answer that finished while this page was open.
    if (wasBusy.current && !busy && readAloud && last && spoken.current !== last.turn_id) {
      spoken.current = last.turn_id;
      speak(textOf(last));
    }
    wasBusy.current = busy;
  }, [busy, last, readAloud]);

  const send = () => {
    const words = text.trim();
    if (!words || busy || voice.listening) return;
    genie.say(words);
    setText('');
    inputRef.current?.focus();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  };
  const talk = () => {
    before.current = text.trim();
    voice.listen();
  };
  const hold = {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      event.currentTarget.setPointerCapture(event.pointerId);
      talk();
    },
    onPointerUp: voice.stop,
    onPointerCancel: voice.stop,
    onKeyDown: (event: KeyboardEvent) => {
      if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
        event.preventDefault();
        talk();
      }
    },
    onKeyUp: voice.stop,
    onBlur: voice.stop,
  };

  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {voice.problem && <p className="alert" role="alert">{voice.problem}</p>}
      <div className="composer-row">
        <textarea
          ref={inputRef} rows={1} maxLength={1000} value={text} aria-label="Message to Genie"
          placeholder={voice.listening ? 'Listening…' : 'What would you like to eat?'}
          onChange={(event) => setText(event.target.value)} onKeyDown={onKey}
        />
        {voice.supported && voiceOn && (
          <button type="button" className={voice.listening ? 'secondary listening' : 'secondary'} {...hold}>
            {voice.listening ? 'Let go to finish' : 'Hold to talk'}
          </button>
        )}
        <button className="primary" disabled={busy || voice.listening || !text.trim()}>Send</button>
      </div>
      <div className="composer-options">
        {voice.supported && (
          <button
            type="button" className="link" aria-pressed={voiceOn}
            onClick={() => {
              if (!voiceOn) return setAsking(true);
              setVoiceOn(false);
              remember('twiggy-voice', false);
            }}
          >
            {voiceOn ? 'Turn voice off' : 'Talk instead'}
          </button>
        )}
        {canSpeak() && (
          <button
            type="button" className="link" aria-pressed={readAloud}
            onClick={() => {
              window.speechSynthesis.cancel();
              setReadAloud(!readAloud);
              remember('twiggy-read-aloud', !readAloud);
            }}
          >
            {readAloud ? 'Stop reading replies aloud' : 'Read replies aloud'}
          </button>
        )}
      </div>
      {asking && (
        <Modal title="Talk to Genie" onClose={() => setAsking(false)}>
          <p>Hold the button while you speak. Your words appear in the message box, where you can fix them before you send.</p>
          <p>Your browser turns the speech into text. Some browsers, such as Chrome, send the audio to their own speech service to do this. Twiggy never receives it.</p>
          <p>Speaking never confirms an order by itself.</p>
          <button
            type="button" className="primary"
            onClick={() => {
              setVoiceOn(true);
              remember('twiggy-voice', true);
              setAsking(false);
            }}
          >
            Turn voice on
          </button>
        </Modal>
      )}
    </form>
  );
}
