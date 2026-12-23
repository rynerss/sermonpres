// Tokenizer for spoken/typed Scripture references.
// Converts number words ("twenty three") into numeric tokens while keeping
// adjacent spoken numbers separate ("three sixteen" -> [3, 16]) so that
// "John three sixteen" becomes chapter 3, verse 16.

export type Token =
  | { kind: 'word'; text: string }
  | { kind: 'num'; value: number; ordinal: boolean; text: string }
  | { kind: 'sym'; text: ':' | '-' };

const UNITS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
};
const TEENS: Record<string, number> = {
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const UNIT_ORD: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7,
  eighth: 8, ninth: 9,
};
const TEEN_ORD: Record<string, number> = {
  tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14,
  fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19,
};
const TENS_ORD: Record<string, number> = {
  twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50,
  sixtieth: 60, seventieth: 70, eightieth: 80, ninetieth: 90,
};

function isNumberWordStart(word: string): boolean {
  return (
    word in UNITS || word in TEENS || word in TENS || word in UNIT_ORD ||
    word in TEEN_ORD || word in TENS_ORD || word === 'hundred'
  );
}

function isNumberWord(word: string | undefined): boolean {
  return !!word && isNumberWordStart(word);
}

interface Below100 {
  value: number;
  ordinal: boolean;
  next: number;
}

/** Reads a value below 100 starting at a word token. */
function readBelow100(raw: string[], idx: number): Below100 | null {
  const w = raw[idx];
  if (w === undefined) return null;

  if (w in TENS) {
    const next = raw[idx + 1];
    if (next && next in UNITS) return { value: TENS[w] + UNITS[next], ordinal: false, next: idx + 2 };
    if (next && next in UNIT_ORD) return { value: TENS[w] + UNIT_ORD[next], ordinal: true, next: idx + 2 };
    return { value: TENS[w], ordinal: false, next: idx + 1 };
  }
  if (w in UNITS) return { value: UNITS[w], ordinal: false, next: idx + 1 };
  if (w in TEENS) return { value: TEENS[w], ordinal: false, next: idx + 1 };
  if (w in UNIT_ORD) return { value: UNIT_ORD[w], ordinal: true, next: idx + 1 };
  if (w in TEEN_ORD) return { value: TEEN_ORD[w], ordinal: true, next: idx + 1 };
  if (w in TENS_ORD) return { value: TENS_ORD[w], ordinal: true, next: idx + 1 };
  return null;
}

interface CompoundNumber {
  value: number;
  ordinal: boolean;
  next: number;
}

/** Parses one compound number word sequence, e.g. "one hundred and nineteen". */
function parseNumberWords(raw: string[], start: number): CompoundNumber | null {
  let i = start;

  if (raw[i] === 'hundred') {
    let total = 100;
    let ordinal = false;
    i++;
    if (raw[i] === 'and') i++;
    const rest = readBelow100(raw, i);
    if (rest) {
      total += rest.value;
      ordinal = rest.ordinal;
      i = rest.next;
    }
    return { value: total, ordinal, next: i };
  }

  const first = readBelow100(raw, i);
  if (!first) return null;

  let total = first.value;
  let ordinal = first.ordinal;
  i = first.next;

  if (raw[i] === 'hundred') {
    total *= 100;
    ordinal = false;
    i++;
    if (raw[i] === 'and') i++;
    const rest = readBelow100(raw, i);
    if (rest) {
      total += rest.value;
      ordinal = rest.ordinal;
      i = rest.next;
    }
  }

  return { value: total, ordinal, next: i };
}

/**
 * Clean input into a canonical lowercase string where hyphens between letters
 * become spaces (number words stay mergeable) and digit ranges keep a dash.
 */
export function normalizeText(input: string): string {
  let s = input.toLowerCase().replace(/[’‘]/g, "'").replace(/[–—−]/g, '-');

  // Ordinal suffix words stay attached to digits ("23rd").
  // Split "1corinthians" -> "1 corinthians" but leave "1st" intact.
  s = s.replace(/(\d+)([a-z]+)/g, (m, d: string, w: string) =>
    /^(st|nd|rd|th)$/.test(w) ? m : `${d} ${w}`,
  );
  s = s.replace(/([a-z])(\d)/g, '$1 $2');

  // Hyphens: keep digit-hyphen-digit as a range symbol, otherwise space.
  s = s.replace(/(\d)\s*-\s*(\d)/g, '$1\u0000$2');
  s = s.replace(/-/g, ' ');
  s = s.replace(/\u0000/g, ' - ');

  // Remove apostrophes, turn colons into standalone symbols, strip rest.
  s = s.replace(/'/g, '');
  s = s.replace(/:/g, ' : ');
  s = s.replace(/[.,!?;"/\\()[\]{}<>|_+=*&^%$#@~`"]/g, ' ');

  return s.replace(/\s+/g, ' ').trim();
}

export function tokenize(input: string): Token[] {
  const norm = normalizeText(input);
  if (!norm) return [];

  const rawTokens = norm.match(/\d+(?:st|nd|rd|th)?|[a-z]+|[:]|-/g) ?? [];

  // Step 1: keep words/digits/symbols as a raw list.
  type RawTok = { kind: 'word'; text: string } | { kind: 'digits'; text: string } | { kind: 'sym'; text: ':' | '-' };
  const raw: RawTok[] = [];
  for (const t of rawTokens) {
    if (t === ':' || t === '-') raw.push({ kind: 'sym', text: t });
    else if (/^\d/.test(t)) raw.push({ kind: 'digits', text: t });
    else raw.push({ kind: 'word', text: t });
  }

  // Step 2: merge consecutive number words into numeric tokens.
  const out: Token[] = [];
  let i = 0;
  while (i < raw.length) {
    const t = raw[i];
    if (t.kind === 'digits') {
      const m = /^(\d+)(st|nd|rd|th)?$/.exec(t.text)!;
      out.push({ kind: 'num', value: parseInt(m[1], 10), ordinal: !!m[2], text: t.text });
      i++;
      continue;
    }
    if (t.kind === 'sym') {
      out.push({ kind: 'sym', text: t.text });
      i++;
      continue;
    }
    if (isNumberWordStart(t.text)) {
      // Work over a run of word tokens. Rebuild the slice as strings.
      const words: string[] = [];
      let j = i;
      while (j < raw.length && raw[j].kind === 'word') {
        words.push((raw[j] as { kind: 'word'; text: string }).text);
        j++;
      }
      // Try parsing as many number phrases as possible from this run.
      let k = 0;
      let mergedAny = false;
      while (k < words.length) {
        if (isNumberWordStart(words[k])) {
          const parsed = parseNumberWords(words, k);
          if (parsed && parsed.value > 0 && parsed.value < 100000) {
            const text = words.slice(k, parsed.next).join(' ');
            out.push({ kind: 'num', value: parsed.value, ordinal: parsed.ordinal, text });
            k = parsed.next;
            mergedAny = true;
            continue;
          }
        }
        out.push({ kind: 'word', text: words[k] });
        k++;
      }
      i = j;
      if (!mergedAny) {
        // Shouldn't happen because start check passed, but stay safe.
      }
      continue;
    }
    out.push({ kind: 'word', text: t.text });
    i++;
  }

  return out;
}

/** Helper used by the parser. */
export function isNumberWordToken(t: Token): t is Extract<Token, { kind: 'num' }> {
  return t.kind === 'num';
}

export { isNumberWord };
