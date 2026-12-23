import { describe, expect, it } from 'vitest';
import { NOT_HEARD, heardText, recogniserClass, speechLang, voiceError } from './voice';

describe('recogniserClass', () => {
  class A {}
  class B {}
  it('is null when the browser has none, so the button stays hidden', () => expect(recogniserClass({})).toBeNull());
  it('takes the standard name first, then the prefixed one', () => {
    expect(recogniserClass({ webkitSpeechRecognition: B })).toBe(B);
    expect(recogniserClass({ SpeechRecognition: A, webkitSpeechRecognition: B })).toBe(A);
  });
});

describe('speechLang', () => {
  it('uses the English of the reader, else Indian English', () => {
    expect(speechLang(['te-IN', 'en-GB', 'en-US'])).toBe('en-GB');
    expect(speechLang(['hi-IN'])).toBe('en-IN');
    expect(speechLang([])).toBe('en-IN');
  });
});

describe('heardText', () => {
  const said = (...t: string[]) => t.map((transcript) => [{ transcript }]);
  it('joins the pieces with single spaces', () => expect(heardText(said('who is ', ' the top scorer'), 500)).toBe('who is the top scorer'));
  it('is empty for silence and never longer than the limit', () => {
    expect(heardText([], 500)).toBe('');
    expect(heardText(said('  '), 500)).toBe('');
    expect(heardText(said('a'.repeat(600)), 500)).toHaveLength(500);
  });
});

describe('voiceError', () => {
  it('says nothing when the reader stopped it', () => expect(voiceError('aborted')).toBeNull());
  it('explains permission, silence, and anything unknown', () => {
    expect(voiceError('not-allowed')).toMatch(/blocked/);
    expect(voiceError('no-speech')).toBe(NOT_HEARD);
    expect(voiceError('something-new')).toMatch(/Type your question/);
  });
});
