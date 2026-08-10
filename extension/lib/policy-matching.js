/**
 * Shared policy-matching primitives.
 *
 * Everything here answers one question: "does this policy target this piece of
 * text?" Authoring (dashboard preview, coverage) and enforcement (composer
 * interception) must answer it identically, so both sides import this module
 * rather than keeping their own copies.
 */

// Words that carry no semantic weight on their own, so they never make two
// otherwise unrelated type labels match.
const GENERIC_TYPE_WORDS = new Set([
  'data', 'detail', 'details', 'entity', 'information', 'number', 'value',
]);

// Fine-grained authoring labels (`personal_name`, `revenue_amount`) collapse
// onto the broader vocabulary the built-in detector emits. Order matters: the
// first matching rule wins, so the greediest rule (a bare "name", which appears
// inside labels like "company name") is checked last.
const TYPE_RULES = [
  ['ip_address', /\bip address\b/],
  ['address', /\b(postal|street|mailing|home) address\b/],
  ['email', /\b(email|e-mail)\b/],
  ['phone', /\b(phone|telephone)\b/],
  ['money', /\b(amount|currency|price|revenue|salary|cost|budget|money)\b/],
  ['date', /\b(year|date|birthday|timestamp|time)\b/],
  ['age', /\bage\b/],
  ['location', /\b(location|city|country|state|province|region)\b/],
  ['organization', /\b(company|organisation|organization)\b/],
  ['person', /\b(person|name)\b/],
];

/** Lowercase, single-spaced form of a type label. */
export function humanizeType(type) {
  return String(type || 'sensitive data')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Canonical key for a type label, shared by targeting, preview, and counters. */
export function normalizeType(type) {
  const value = humanizeType(type);
  for (const [canonical, pattern] of TYPE_RULES) {
    if (pattern.test(value)) return canonical;
  }
  return value;
}

/** Whether two type labels describe the same kind of information. */
export function typesMatch(left, right) {
  const a = normalizeType(left);
  const b = normalizeType(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const bWords = new Set(b.split(' '));
  return a.split(' ').some(word => bWords.has(word) && !GENERIC_TYPE_WORDS.has(word));
}

/** Coarse stand-in used by the generalize/fuzzy protection method. */
export function generalizeLabel(type) {
  switch (normalizeType(type)) {
    case 'location': return '[General area]';
    case 'date': return '[Approximate date]';
    case 'age': return '[Age range]';
    case 'money': return '[Approximate amount]';
    case 'person': return '[Person]';
    case 'organization': return '[Organization]';
    default: return `[General ${humanizeType(type)}]`;
  }
}

/**
 * Give a replacement the capitalization of the text it stands in for.
 *
 * The rule only ever raises case, never lowers it, so a deliberately
 * capitalized substitute survives a lower-case occurrence. That also makes it
 * idempotent: re-applying it to an already-adapted string is a no-op, so it is
 * safe to run after a replacement has been reused from an earlier occurrence.
 */
export function matchCase(replacement, original) {
  const value = String(replacement ?? '');
  const letters = String(original ?? '').match(/\p{L}/gu) || [];
  if (!value || letters.length === 0) return value;

  const isUpper = letter => letter !== letter.toLocaleLowerCase() && letter === letter.toLocaleUpperCase();
  // A single capital only means "start of a sentence", not "shout".
  if (letters.length > 1 && letters.every(isUpper)) return value.toLocaleUpperCase();
  if (!isUpper(letters[0])) return value;

  const index = value.search(/\p{L}/u);
  if (index === -1 || isUpper(value[index])) return value;
  return value.slice(0, index) + value[index].toLocaleUpperCase() + value.slice(index + 1);
}

/**
 * Case-adapt a replacement, but only where capitalization is meaningful.
 *
 * A fixed substitute is prose sitting inside the user's sentence, so it should
 * agree with what it replaced. Every other method emits a bracketed synthetic
 * token (`[Person_1]`, `[General area]`, `[Synthetic email]`) that must stay
 * byte-stable: response recovery finds originals by exact-matching those tokens
 * in model output, and the reverse map is keyed on the exact string.
 */
export function adaptReplacementCase(replacement, original, policy) {
  if (policy?.method !== 'replace') return replacement;
  if (!String(policy?.param ?? '').trim()) return replacement;
  return matchCase(replacement, original);
}

export function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Case-insensitive, non-overlapping occurrences of `value` in `text`.
 *
 * Offsets index the ORIGINAL string. Searching a lower-cased copy would be
 * wrong: case folding can change a string's length (U+0130 "İ" folds to two
 * code units), which shifts every later offset and makes callers slice across
 * the real span — truncating a redaction and leaking part of the value.
 */
export function findOccurrences(text, value) {
  const source = String(text ?? '');
  const needle = String(value ?? '').trim();
  if (!needle) return [];

  const pattern = new RegExp(escapeRegex(needle), 'gi');
  const ranges = [];
  let match;
  while ((match = pattern.exec(source))) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
    if (pattern.lastIndex === match.index) pattern.lastIndex += 1;
  }
  return ranges;
}
