// Pure helpers for asking by voice (kept apart from React so they can be tested directly).
// The browser does the speech recognition; this app only ever sees the text.

// The part of the browser's recogniser we use. It is not in the standard type library.
export interface Recogniser {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void; // stop listening, but still deliver what was heard
  abort(): void; // stop and forget
}

// The recogniser class of this browser, or null when it has none (then the microphone button is not shown).
export function recogniserClass(w: object): (new () => Recogniser) | null {
  const has = w as { SpeechRecognition?: new () => Recogniser; webkitSpeechRecognition?: new () => Recogniser };
  return has.SpeechRecognition ?? has.webkitSpeechRecognition ?? null;
}

// Questions are understood in English only. The reader's own kind of English is recognised best.
export function speechLang(languages: readonly string[]): string {
  return languages.find((l) => /^en(-|$)/i.test(l)) ?? 'en-IN';
}

export function heardText(results: ArrayLike<ArrayLike<{ transcript: string }>>, max: number): string {
  const parts = Array.from(results, (r) => r[0]?.transcript ?? '');
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export const NOT_HEARD = 'I did not hear a question. Press the microphone and try again, or type it.';

// What to tell the reader, or null when they stopped it themselves.
export function voiceError(code: string): string | null {
  switch (code) {
    case 'aborted': return null;
    case 'no-speech': return NOT_HEARD;
    case 'not-allowed': return 'The microphone is blocked for this site. Allow it in the browser settings for this page, or type your question.';
    case 'service-not-allowed': return 'This browser does not allow speech recognition here. Type your question instead.';
    case 'audio-capture': return 'No microphone was found. Type your question instead.';
    case 'network': return 'The browser could not reach its speech service. Try again, or type your question.';
    default: return 'Speech recognition did not work. Type your question instead.';
  }
}
