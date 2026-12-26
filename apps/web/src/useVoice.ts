import { useCallback, useEffect, useRef, useState } from 'react';

interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type Browser = { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'The microphone is blocked for this site. Allow it in your browser settings, or type instead.',
  'service-not-allowed': 'This browser does not allow speech recognition here. Type instead.',
  'audio-capture': 'No microphone was found. Type instead.',
  network: 'The speech service cannot be reached. Type instead.',
};

/**
 * Hold to talk. The words land in the message box for the person to read, fix
 * and send. Nothing here can send a message, so speech alone never approves a bill.
 */
export function useVoice(onWords: (words: string) => void) {
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const current = useRef<Recognition | null>(null);
  const [Engine] = useState(() => (window as Browser).SpeechRecognition ?? (window as Browser).webkitSpeechRecognition ?? null);

  useEffect(() => () => current.current?.abort(), []);

  const listen = useCallback(() => {
    if (!Engine || current.current) return;
    window.speechSynthesis?.cancel();
    const engine = new Engine();
    engine.lang = 'en-IN';
    engine.interimResults = true;
    engine.continuous = true;
    engine.onresult = ({ results }) => onWords(Array.from(results, (result) => result[0]!.transcript).join(' ').replace(/\s+/g, ' ').trim());
    engine.onerror = ({ error }) => setProblem(PROBLEMS[error] ?? null);
    engine.onend = () => {
      current.current = null;
      setListening(false);
    };
    current.current = engine;
    setProblem(null);
    setListening(true);
    engine.start();
  }, [Engine, onWords]);

  const stop = useCallback(() => current.current?.stop(), []);
  return { supported: Engine !== null, listening, problem, listen, stop };
}

export const canSpeak = () => 'speechSynthesis' in window;

export function speak(text: string): void {
  if (!canSpeak()) return;
  window.speechSynthesis.cancel();
  const words = new SpeechSynthesisUtterance(text);
  words.lang = /[\u0900-\u097F]/.test(text) ? 'hi-IN' : 'en-IN';
  window.speechSynthesis.speak(words);
}
