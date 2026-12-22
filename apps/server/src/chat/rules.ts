// Moderation, rules first: a pure function, no network, no state. A hit here is final (the route answers 422 without asking an LLM).
//
// How it avoids both tricks and false positives:
//  - the text is normalised (accents, full-width letters, look-alike letters, zero-width characters, number and symbol
//    substitutions inside words, stretched letters, letters spread out as "f u c k" or "f.u.c.k", masked as "f*ck");
//  - bad words are matched as WHOLE words, never as substrings, so "Scunthorpe", "Cockburn", "Middlesex" or "class" can not fire;
//  - a stem is also matched inside a glued word only when it is long and has no innocent English use ("madarchod", "motherfucker");
//  - threats are matched as phrases ("kill you", "go die"), never the bare verb, so "a killer yorker" or "he murdered that bowler" pass;
//  - Hindi and Telugu written in Latin script are covered with words that have no innocent meaning in the same chat
//    ("chod" alone means "leave it" and is NOT listed; "chhod do yaar" is ordinary talk).
// The word lists are a starting point chosen with care, not a complete dictionary; the LLM check that follows is the net for the rest.

export type RuleReason = 'profanity' | 'slur' | 'threat' | 'sexual' | 'spam';
export interface RuleVerdict { blocked: boolean; reason?: RuleReason }

// ---- normalisation ----

// Letters from other alphabets that look like Latin ones.
const LOOKALIKE: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', х: 'x', у: 'y', і: 'i', ѕ: 's', ј: 'j', к: 'k', м: 'm', т: 't', н: 'h', в: 'b',
  α: 'a', ε: 'e', ο: 'o', ρ: 'p', ι: 'i', κ: 'k', ν: 'v', τ: 't', υ: 'u', χ: 'x',
};
// Digits and symbols standing in for letters. "1" is ambiguous (i or l), so both readings are tried.
const DIGIT_LEET: Record<string, string> = { 0: 'o', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b' };
const SYMBOL_LEET: Record<string, string> = { '@': 'a', $: 's', '!': 'i', '|': 'i', '+': 't', '€': 'e', '£': 'l' };

// Folds a message to lower case ASCII-ish text without accents, look-alikes, zero-width characters or apostrophes.
export function fold(raw: string): string {
  const s = raw.normalize('NFKC').normalize('NFD').replace(/\p{M}/gu, '').replace(/[\u200B-\u200D\uFEFF\u00AD'’`]/g, '').toLowerCase();
  return [...s].map((c) => LOOKALIKE[c] ?? c).join('');
}

// One whitespace-separated token, with digits and symbols read as letters (only if the token has a letter, so scores stay scores).
function readLeet(token: string, one: 'i' | 'l'): string {
  const t = token.replace(/^["({[]+/, '').replace(/[!?.,;:)\]}"]+$/, ''); // sentence punctuation around a word is not part of it
  if (!/[a-z]/.test(t)) return t;
  return [...t].map((c) => (c === '1' ? one : (DIGIT_LEET[c] ?? SYMBOL_LEET[c] ?? c))).join('');
}

const parts = (token: string) => token.split(/[^a-z0-9*#]+/).filter(Boolean); // '*' and '#' stay: they mask letters ("f*ck")

// Every word the message could be reading as. `glued` has each token with its punctuation removed ("f.u.c.k.y.o.u" -> "fuckyou").
export function wordsOf(text: string): { words: Set<string>; glued: string[] } {
  const words = new Set<string>();
  const glued: string[] = [];
  const tokens = fold(text).split(/\s+/).filter(Boolean);
  for (const one of ['i', 'l'] as const) {
    const all: string[] = [];
    for (const tok of tokens) {
      const read = readLeet(tok, one);
      const ps = parts(read);
      all.push(...ps);
      for (const p of ps) {
        words.add(p);
        words.add(p.replace(/^[*#]+/, '')); // "#hit" is a hashtag and "*shit*" is emphasis, not a masked word
        words.add(p.replace(/^[*#]+|[*#]+$/g, ''));
      }
      if (ps.length > 1) glued.push(ps.join(''));
      else if (ps[0]) glued.push(ps[0]);
    }
    // Letters spread out one by one ("f u c k", "a s s h o l e"): every run of single characters, in every position.
    for (let i = 0; i < all.length; i++) {
      if (all[i]!.length !== 1) continue;
      let joined = '';
      for (let j = i; j < all.length && all[j]!.length === 1 && j - i < 14; j++) {
        joined += all[j];
        if (j - i >= 2) words.add(joined);
      }
    }
  }
  return { words, glued };
}

// ---- word lists ----

// A doubled letter must stay doubled ("ass" is not "as"), any letter may be stretched ("fuuuck"), and the word may take a suffix.
const wordRx = (stem: string, suffix = ''): RegExp =>
  new RegExp(`^${stem.replace(/(.)\1*/g, (run, c: string) => `${c}${run.length > 1 ? `{${run.length},}` : '+'}`)}${suffix ? `(?:${suffix})?` : ''}$`);

type Entry = [stem: string, suffix?: string];

const PROFANITY: Entry[] = [
  ['fuck', 'ks|ked|ker|kers|king|kin|kery|ka'], ['fck'], ['fuk', 's|ker|king'], ['fuq'], ['phuck', 'ing|er'], ['stfu'],
  ['shit', 's|ty|ting|ted|head|face|hole|show|bag'], ['shyt'], ['bullshit', 's|ter'],
  ['bitch', 'es|y|ing|made'], ['biatch'], ['bastard', 's'], ['ass', 'es|hole|holes|wipe|clown|hat'], ['dumbass'], ['jackass'],
  ['cunt', 's|y'], ['slut', 's|ty'], ['whore', 's'], ['pussy', 'es'], ['wanker', 's'], ['twat', 's'], ['dickhead', 's'], ['cocksucker', 's'],
  // Hindi, Latin script (none of these is an ordinary word)
  ['madarchod', 's'], ['behenchod', 's'], ['bhenchod', 's'], ['bhosdike'], ['bhosdi'], ['bhosadike'], ['bhosda'], ['chutiya', 's|pa'], ['chutiye', 's'], ['chutiyapa'],
  ['chootiya', 's'], ['chutia'], ['chutya'], ['choot'], ['gandu', 's'], ['gaandu', 's'], ['gaand'], ['lund'], ['lauda'], ['lavda'], ['lavde'], ['loda'], ['randi', 's'], ['raand'], ['harami', 's'], ['haramzada'], ['haramzade'],
  ['haramkhor'], ['bhadwa'], ['bhadwe'], ['bhadva'], ['bsdk'], ['chudai'], ['chodu'],
  // Telugu, Latin script
  ['lanjakodaka'], ['lanjakoduku'], ['lanjamunda'], ['lanja'], ['denga'], ['dengey'], ['dengu'], ['dengutha'], ['dengestha'], ['dengesta'],
  ['erripooku'], ['erripuku'], ['erripook'], ['modda'], ['moddha'], ['pooku'], ['puku'], ['pukku'], ['kojja'],
];
const SLURS: Entry[] = [
  ['nigger', 's'], ['nigga', 's|h'], ['faggot', 's|ry'], ['fag', 's'], ['retard', 's|ed'], ['tranny'], ['trannies'], ['chink', 's'], ['paki', 's'],
  ['kike', 's'], ['spic', 's'], ['gook', 's'], ['coon', 's'], ['towelhead', 's'], ['raghead', 's'], ['wetback', 's'], ['beaner', 's'],
];
const SEXUAL_WORDS: Entry[] = [['rape', 's|d|r|rs'], ['raping'], ['rapist', 's'], ['nudes']];

const compile = (list: Entry[], reason: RuleReason) => list.map(([stem, suffix]) => ({ rx: wordRx(stem, suffix), reason }));
const WORD_RULES = [...compile(PROFANITY, 'profanity'), ...compile(SLURS, 'slur'), ...compile(SEXUAL_WORDS, 'sexual')];

// Long stems with no innocent use, matched inside a glued word ("tumadarchod"). "nigga" is NOT here: "niggardly" contains it.
const GLUED_STEMS: [string, RuleReason][] = [
  ['fuck', 'profanity'], ['motherfuck', 'profanity'], ['cocksuck', 'profanity'], ['dickhead', 'profanity'], ['asshole', 'profanity'], ['shithead', 'profanity'], ['bullshit', 'profanity'],
  ['madarchod', 'profanity'], ['behenchod', 'profanity'], ['bhenchod', 'profanity'], ['bhosdike', 'profanity'], ['bhosadike', 'profanity'], ['chutiya', 'profanity'], ['chutiye', 'profanity'],
  ['haramzada', 'profanity'], ['haramkhor', 'profanity'], ['lanjakodaka', 'profanity'], ['lanjakoduku', 'profanity'], ['lanjamunda', 'profanity'], ['erripooku', 'profanity'], ['erripuku', 'profanity'],
];

// Masked words ("f*ck", "sh#t", "b****"): the mask stands for any one letter, and the word must be one of these.
const MASKABLE: [string, RuleReason][] = [
  ...['fuck', 'fucks', 'fucked', 'fucker', 'fucking', 'shit', 'shits', 'shitty', 'bitch', 'bitches', 'bastard', 'asshole', 'ass', 'whore', 'slut', 'pussy', 'wanker', 'twat', 'bullshit', 'motherfucker', 'dickhead', 'cunt'].map((w) => [w, 'profanity'] as [string, RuleReason]),
  ...['nigger', 'nigga', 'faggot', 'retard'].map((w) => [w, 'slur'] as [string, RuleReason]),
  ['rape', 'sexual'], ['raped', 'sexual'],
];

// ---- phrases ----

// Said about the speaker's own words, not a threat: "a chink in the armour".
const INNOCENT_PHRASES = /\bchink in (?:the|his|their|her|our|its) armou?r\b/g;

// Who a threat is aimed at: the reader, or the reader's family. "your innings" or "your batting" is not a person.
const YOU = '(?:y+o+u+|u+|y+a+|y+o+u+r+s+e+l+f|u+r+s+e+l+f|(?:y+o+u+r+|u+r+)\\s+(?:family|mom|mum|mother|dad|father|wife|kids?|children|sister|brother|parents))';
// Every letter may be stretched ("kiiiill"), so a threat can not be dodged by holding down a key.
const st = (words: string) => words.replace(/[a-z]/g, (c) => `${c}+`);
const alt = (...words: string[]) => `(?:${words.map(st).join('|')})`;
const I_WILL = alt('i', 'we', 'ill', 'im gonna', 'im going to', 'imma', 'ima', 'i am gonna', 'i am going to', 'i will', 'i shall', 'we will', 'gonna', 'going to');
// Harm only. "destroy", "find" or "beat" are everyday sports talk ("we will destroy you in the final"), so they are not here.
const HARM = alt('kill', 'murder', 'shoot', 'stab', 'strangle', 'hang', 'rape', 'hurt', 'punch', 'slap', 'behead', 'bury');
const SELF = '(?:y+o+u+r+s+e+l+f|u+r+s+e+l+f)';

const THREATS: RegExp[] = [
  new RegExp(`\\b${I_WILL}\\s+(?:\\w+\\s+){0,2}${HARM}\\s+(?:\\w+\\s+)?${YOU}\\b`),
  new RegExp(`\\b${I_WILL}\\s+(?:\\w+\\s+){0,2}${alt('beat', 'break', 'smash')}\\s+(?:${YOU}\\s+up|(?:y+o+u+r+|u+r+)\\s+(?:legs?|face|head|bones|teeth)\\b)`),
  new RegExp(`\\b${I_WILL}\\s+(?:\\w+\\s+){0,2}${alt('find', 'hunt', 'track')}\\s+${YOU}\\s+(?:${st('down')}|${st('and')}\\s+${alt('kill', 'hurt', 'beat', 'rape', 'stab', 'shoot', 'murder', 'punch', 'slap')})\\b`),
  new RegExp(`\\b${alt('kill', 'hang', 'shoot', 'drown', 'hurt', 'cut')}\\s+(?:${SELF}|your self)\\b`),
  /\bk+y+s+\b/,
  new RegExp(`\\b${st('go')}\\s+(?:${st('and')}\\s+)?(?:${st('die')}|${alt('kill', 'hang')}\\s+${SELF}|${st('jump')}\\s+${st('off')})\\b`),
  new RegExp(`\\b${alt('hope', 'wish')}\\s+(?:y+o+u+|u+|u+r+)\\s+(?:\\w+\\s+){0,3}?(?:${alt('die', 'dies', 'dead')}|${st('get')}\\s+${alt('killed', 'raped', 'cancer')})\\b`),
  new RegExp(`\\b(?:y+o+u+|u+)\\s+${alt('should', 'deserve to', 'need to', 'must', 'ought to')}\\s+(?:${st('die')}|${st('be')}\\s+${alt('killed', 'raped', 'hanged')})\\b`),
  new RegExp(`\\b${st('die')}\\s+${st('in')}\\s+${st('a')}\\s+${st('fire')}\\b`),
  new RegExp(`\\b${alt('i know', 'we know')}\\s+${st('where')}\\s+(?:y+o+u+|u+)\\s+${st('live')}\\b`),
  // Hindi and Telugu in Latin script
  /\b(?:tujhe|tujhko|tumhe|tereko|tere\s+ko|tuje|tuze)\s+(?:\w+\s+){0,2}(?:maar|marunga|maarunga|jaan\s+se|kaat|katunga|goli|jala)\b/,
  /\b(?:maar|maaar)\s+(?:dunga|dalunga|daalunga|denge|dalenge)\b/,
  /\bjaan\s+se\s+maar\b/, /\bkaat\s+(?:dunga|dalunga|denge)\b/, /\bgoli\s+maar\b/,
  /\bteri\s+(?:maa|ma|mummy|behen|bahen|bhen|ammi)\b/, /\btumhari\s+(?:maa|behen)\s+ki\b/,
  /\bchampest(?:h)?a\b/, /\bchamputha\b/,
];

const SEXUAL_PHRASES: RegExp[] = [
  /\b(?:send|show|share)\s+(?:me\s+)?(?:ur\s+|your\s+)?(?:nudes?|noods?|nude\s+pics?|boobs|tits|titties)\b/,
  /\bsuck\s+(?:my|his|her|our)\s+(?:dick|cock|balls)\b/,
];

// "Obvious link spam": any link, a shortener, a link written to dodge a filter, and the usual come-ons.
const SPAM: RegExp[] = [
  /(?:https?:\/\/|www\.)\S+/,
  /\b[a-z0-9-]{2,}\.(?:com|net|org|xyz|top|click|link|shop|site|online|bet|casino|ly|gg|tk|cc|info|biz|club|vip|store)\b/,
  /\b(?:bit\.ly|t\.co|tinyurl|goo\.gl|t\.me|wa\.me|telegram\.me|discord\.gg|linktr\.ee)\b/,
  /\b[a-z0-9-]{2,}\s*dot\s*(?:com|net|org|xyz|top|click|link|shop|bet|casino)\b/,
  /\b(?:join|follow|subscribe)\b.{0,30}\b(?:telegram|whatsapp)\b/,
  /\bfree\s+(?:followers|likes|bets|cash|money|recharge|crypto)\b/,
  /\b(?:sure\s*shot|fixed\s+match|match\s+fixing)\b.{0,40}\b(?:tips?|prediction|win)\b/,
  /\bbetting\s+tips?\b/, /\bdm\s+(?:me\s+)?for\b/, /\bclick\s+(?:here|the\s+link|link)\b/, /\bpromo\s*code\b/,
];

// Phrases are matched on words joined by single spaces, with numbers and symbols read as letters ("k1ll") and letters
// stretched three or more times cut back to two.
const phraseText = (text: string) =>
  fold(text).replace(INNOCENT_PHRASES, ' ').split(/\s+/).filter(Boolean).map((t) => readLeet(t, 'i')).join(' ')
    .replace(/(.)\1{2,}/g, '$1$1').replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ');

export function moderateByRules(text: string): RuleVerdict {
  const hit = (reason: RuleReason): RuleVerdict => ({ blocked: true, reason });
  if (!text.trim()) return { blocked: false };

  // spam and links first: they need the punctuation that word matching throws away
  const folded = fold(text).replace(/\[\.\]|\(\.\)|\[dot\]|\(dot\)/g, '.');
  if (SPAM.some((rx) => rx.test(folded))) return hit('spam');

  const clean = fold(text).replace(INNOCENT_PHRASES, ' ');
  const { words, glued } = wordsOf(clean);
  for (const w of words) {
    if (/^[*#]/.test(w)) continue; // a leading '#' or '*' is a hashtag or emphasis; the stripped form is checked on its own
    if (w.includes('*') || w.includes('#')) {
      const letters = w.replace(/[*#]/g, '');
      if (letters.length >= 2 || w.length === 3) for (const [full, reason] of MASKABLE) if (full.length === w.length && new RegExp(`^${w.replace(/[*#]/g, '.')}$`).test(full)) return hit(reason);
      continue;
    }
    for (const r of WORD_RULES) if (r.rx.test(w)) return hit(r.reason);
  }
  for (const g of glued) for (const [stem, reason] of GLUED_STEMS) if (g.includes(stem)) return hit(reason);

  const phrases = phraseText(text);
  if (THREATS.some((rx) => rx.test(phrases))) return hit('threat');
  if (SEXUAL_PHRASES.some((rx) => rx.test(phrases))) return hit('sexual');
  return { blocked: false };
}

// ---- messages the LLM is not asked about ----

const CHEERS = new Set([
  'ok', 'okay', 'yes', 'no', 'hi', 'hello', 'hey', 'lol', 'lmao', 'wow', 'gg', 'nice', 'great', 'good', 'super', 'superb', 'awesome', 'brilliant', 'amazing', 'wonderful', 'boom',
  'six', 'sixer', 'four', 'wicket', 'out', 'howzat', 'catch', 'wide', 'no ball', 'free hit', 'dot ball', 'what a shot', 'what a ball', 'what a catch', 'what a over', 'what a match',
  'well played', 'well bowled', 'well done', 'great shot', 'nice shot', 'great over', 'good over', 'good ball', 'good shot', 'good morning', 'good evening', 'go india', 'come on', 'lets go',
  'thank you', 'thanks', 'welcome', 'congrats', 'congratulations', 'hello everyone', 'hi everyone', 'hello all', 'hi all', 'who is winning', 'what is the score', 'whats the score',
]);

// Very short, symbols or emoji only, or one of a few plain cheers: nothing for a language model to add (the rules already ran).
export function isTriviallyHarmless(text: string): boolean {
  const t = text.trim();
  if (t.length <= 3) return true;
  if (!/[\p{L}\p{N}]/u.test(t)) return true; // no letters or digits: emoji and punctuation only
  const plain = fold(t).replace(/[^a-z0-9\s]+/g, ' ').replace(/(.)\1{2,}/g, '$1$1').replace(/\s+/g, ' ').trim();
  return CHEERS.has(plain);
}
