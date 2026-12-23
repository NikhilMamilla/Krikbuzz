import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_QUESTION } from './ask';
import { NOT_HEARD, heardText, recogniserClass, speechLang, voiceError, type Recogniser } from './voice';

const GIVE_UP_MS = 20_000; // some browsers offer a recogniser that never reports back

// Listens for one question. `onText` gets the words while they are recognised, `onDone` the finished question once.
export function useVoice(onText: (text: string) => void, onDone: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<Recogniser | null>(null);
  const handlers = useRef({ onText, onDone });
  useEffect(() => { handlers.current = { onText, onDone }; });

  // Stops without asking: leaving the screen, or asking in another way. An old problem is no longer of interest then.
  const cancel = useCallback(() => {
    const r = current.current;
    current.current = null; // its events are ignored from here on
    setListening(false);
    setError(null);
    r?.abort();
  }, []);
  useEffect(() => cancel, [cancel]);

  const start = () => {
    const Recognition = recogniserClass(window);
    if (!Recognition) return;
    const r = new Recognition();
    let text = '';
    let failed = false;
    const fail = (message: string | null) => { failed = true; setError(message); };
    r.lang = speechLang(navigator.languages);
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    r.onresult = (e) => {
      if (current.current !== r) return;
      text = heardText(e.results, MAX_QUESTION);
      handlers.current.onText(text);
    };
    r.onerror = (e) => { if (current.current === r) fail(voiceError(e.error)); };
    const timer = setTimeout(() => {
      if (current.current !== r) return;
      cancel();
      setError(voiceError('timeout'));
    }, GIVE_UP_MS);
    // Always the last event, after a result, an error or silence. Not every browser marks a result as final, so what was
    // heard by now is the question.
    r.onend = () => {
      clearTimeout(timer);
      if (current.current !== r) return;
      current.current = null;
      setListening(false);
      if (failed) return;
      if (text) handlers.current.onDone(text);
      else setError(NOT_HEARD);
    };
    current.current = r;
    setError(null);
    try {
      r.start();
      setListening(true);
    } catch {
      clearTimeout(timer);
      current.current = null;
      setError(voiceError('start'));
    }
  };

  return { supported: recogniserClass(window) !== null, listening, error, start, stop: () => current.current?.stop(), cancel };
}

// Reads an answer aloud with the browser's own voice.
export function useReadAloud() {
  const [speaking, setSpeaking] = useState(false);
  const current = useRef<SpeechSynthesisUtterance | null>(null); // also keeps it alive until it has ended
  const supported = 'speechSynthesis' in window;

  const stop = useCallback(() => {
    if (!supported) return;
    current.current = null;
    setSpeaking(false);
    window.speechSynthesis.cancel();
  }, [supported]);
  useEffect(() => stop, [stop]);

  const speak = (text: string) => {
    if (!supported) return;
    stop();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en';
    const done = () => {
      if (current.current !== u) return;
      current.current = null;
      setSpeaking(false);
    };
    u.onend = done;
    u.onerror = done;
    current.current = u;
    setSpeaking(true);
    window.speechSynthesis.speak(u);
  };
  // Some phones only let a page speak after a tap has made it speak once, and an answer arrives later than the tap.
  const unlock = () => window.speechSynthesis.speak(new SpeechSynthesisUtterance(''));
  return { supported, speaking, speak, stop, unlock };
}
