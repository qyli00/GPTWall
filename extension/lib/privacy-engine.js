/**
 * GPTWall Privacy Engine
 * Pure policy synthesis, targeting, preview, and privacy helpers shared by the
 * dashboard. Keep this module deterministic wherever it feeds authoring UI.
 */

const EPSILON = 1.0;
const SENSITIVITY = 1.0;
const TOP_K = 3;

const TYPE_ALIASES = new Map([
  ['name', 'person'],
  ['personal name', 'person'],
  ['person name', 'person'],
  ['employee name', 'person'],
  ['email address', 'email'],
  ['phone number', 'phone'],
  ['telephone number', 'phone'],
  ['ip address', 'ip_address'],
  ['postal address', 'address'],
  ['street address', 'address'],
  ['company', 'organization'],
  ['organisation', 'organization'],
]);

const GENERIC_TYPE_WORDS = new Set([
  'data', 'detail', 'details', 'entity', 'information', 'number', 'value',
]);

/**
 * Snowball policy synthesis from positive and negative examples.
 *
 * Candidates deliberately span three levels of generality:
 *   1. selected values only;
 *   2. exact semantic types;
 *   3. related semantic types sharing a meaningful label keyword.
 */
export function snowball(prompts, posExamples, negExamples, currentPolicy = null) {
  const corpus = Array.isArray(prompts) ? prompts : [];
  const positives = resolveExamples(corpus, posExamples);
  const negatives = resolveExamples(corpus, negExamples);
  if (positives.length === 0) return [];

  const positiveValues = uniqueStrings(positives.map(example => example.value));
  const negativeValues = uniqueStrings(negatives.map(example => example.value));
  const positiveTypes = uniqueStrings(positives.map(example => example.node?.type).filter(Boolean));
  const negativeTypes = uniqueStrings(negatives.map(example => example.node?.type).filter(Boolean));
  const candidates = [];

  // The safest candidate: only redact values the author explicitly selected.
  candidates.push([
    { type: 'label_pos', label: 'Selected values', data: positiveValues.map(val => ({ val })) },
    exceptionField(negativeValues),
  ].filter(Boolean));

  if (positiveTypes.length > 0) {
    // Exact semantic labels provide broad coverage without keyword expansion.
    candidates.push(buildTypeCandidate(
      positiveTypes,
      negativeTypes,
      negativeValues,
      friendlyTypeList(positiveTypes),
    ));

    // One candidate per meaningful keyword mirrors the paper's one-round
    // snowball expansion while keeping the set explainable.
    const allTypes = collectCorpusTypes(corpus);
    const keywords = uniqueStrings(positiveTypes.flatMap(typeKeywords));
    for (const keyword of keywords) {
      const related = allTypes.filter(type => typeKeywords(type).includes(keyword));
      if (related.length === 0) continue;
      candidates.push(buildTypeCandidate(
        related,
        negativeTypes,
        negativeValues,
        `${humanizeType(keyword)} related`,
      ));
    }
  }

  const deduped = dedupeCandidates(candidates);

  // During refinement, keep the candidate closest to the selected policy at
  // the top rather than erasing the list (the previous implementation's bug).
  if (currentPolicy?.fields) {
    const currentTypes = policyPositiveTypes(currentPolicy);
    deduped.sort((a, b) => {
      const aScore = overlapScore(candidatePositiveTypes(a), currentTypes);
      const bScore = overlapScore(candidatePositiveTypes(b), currentTypes);
      return bScore - aScore;
    });
  }

  return deduped;
}

/** Resolve graph nodes or explicit source values targeted by a policy. */
export function getTargets(graph, policy, sourceText = '') {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const fields = Array.isArray(policy?.fields) ? policy.fields : [];
  if (fields.length === 0) return [];

  const denyValues = valueSet(fields, 'label_pos');
  const allowValues = valueSet(fields, 'label_neg');
  const positiveTypes = typeSet(fields, 'pos');
  const negativeTypes = typeSet(fields, 'neg');
  const targets = [];

  // A user's selected value remains valid even when an extractor does not
  // classify it as a graph node. This mirrors live content-script enforcement.
  const source = normalizeValue(sourceText);
  for (const value of fieldValues(fields, 'label_pos')) {
    if (source && source.includes(normalizeValue(value))) targets.push(value);
  }

  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || !node.id.trim()) continue;
    const valueKey = normalizeValue(node.id);

    // Explicit examples have precedence over inferred type rules.
    if (denyValues.has(valueKey)) {
      targets.push(node.id);
      continue;
    }
    if (allowValues.has(valueKey)) continue;

    if (negativeTypes.some(type => typesMatch(node.type, type))) continue;
    if (positiveTypes.some(type => typesMatch(node.type, type))) {
      targets.push(node.id);
    }
  }

  return uniqueStrings(targets);
}

/** Check whether a policy's optional dataset context includes this prompt. */
export function policyAppliesToPrompt(policy, prompt) {
  const contexts = Array.isArray(policy?.context) ? policy.context.filter(Boolean) : [];
  if (contexts.length === 0) return true;
  if (contexts.some(context => normalizeValue(context) === normalizeValue(prompt?.context || ''))) return true;
  const nodeTypes = Array.isArray(prompt?.graph?.nodes)
    ? prompt.graph.nodes.map(node => node?.type).filter(Boolean)
    : [];
  return contexts.some(context => nodeTypes.some(type => typesMatch(type, context)));
}

/** Coverage numbers used by suggestion cards and policy summaries. */
export function getPolicyCoverage(prompts, policy) {
  let promptCount = 0;
  let targetCount = 0;
  const types = new Set();

  for (const prompt of Array.isArray(prompts) ? prompts : []) {
    if (!policyAppliesToPrompt(policy, prompt)) continue;
    const targets = getTargets(prompt?.graph, policy, prompt?.prompt);
    if (targets.length === 0) continue;
    promptCount += 1;
    targetCount += targets.length;
    for (const target of targets) {
      const node = prompt?.graph?.nodes?.find(item => normalizeValue(item.id) === normalizeValue(target));
      if (node?.type) types.add(node.type);
    }
  }

  return { promptCount, targetCount, typeCount: types.size };
}

/** Human-readable policy sentence for authoring and debugging. */
export function describePolicy(policy) {
  const method = humanizeType(policy?.method || 'anonymize');
  const fields = Array.isArray(policy?.fields) ? policy.fields : [];
  const typeField = fields.find(field => field.type === 'type');
  const values = fields.find(field => field.type === 'label_pos')?.data || [];
  const exceptions = fields.find(field => field.type === 'label_neg')?.data || [];
  const target = typeField?.label
    ? typeField.label
    : values.length === 1
      ? `“${values[0].val}”`
      : `${values.length || 0} selected values`;
  const contexts = Array.isArray(policy?.context) ? policy.context.filter(Boolean) : [];
  const contextText = contexts.length ? ` in ${contexts.join(', ')}` : '';
  const exceptionText = exceptions.length ? ` except ${exceptions.length} allowed value${exceptions.length === 1 ? '' : 's'}` : '';
  return `${capitalize(method)} ${target}${contextText}${exceptionText}`;
}

/**
 * Deterministic before/after preview of a policy. LLM-backed methods can replace
 * these placeholders at send time, but policy authors always see stable output.
 */
export function applyPolicyPreview(text, graph, policy, prompt = null) {
  const original = String(text || '');
  if (!policyAppliesToPrompt(policy, prompt)) {
    return { original, transformed: original, replacements: [] };
  }

  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const targets = getTargets(graph, policy, original)
    .map(id => ({
      id,
      type: nodes.find(node => normalizeValue(node.id) === normalizeValue(id))?.type || 'sensitive data',
    }))
    .sort((a, b) => b.id.length - a.id.length);
  const counters = new Map();
  const replacements = [];
  let transformed = original;

  for (const target of targets) {
    const replacement = previewReplacement(target.id, target.type, policy, counters);
    const regex = new RegExp(escapeRegex(target.id), 'gi');
    if (!regex.test(transformed)) continue;
    transformed = transformed.replace(regex, replacement);
    replacements.push({ original: target.id, replacement, type: target.type });
  }

  return { original, transformed, replacements };
}

/** Seeded watermarking — deterministic top-k selection. */
export function watermark(options, userId) {
  if (!Array.isArray(options) || options.length === 0) return [];
  const rng = mulberry32(hashString(String(userId) + ':' + options.join('|')));
  const values = options.map(() => rng());
  return argsort(values).slice(0, Math.min(TOP_K, options.length));
}

/** Exponential mechanism sampling with numerically stable weights. */
export function sample(options, scores) {
  if (!Array.isArray(options) || options.length === 0) return undefined;
  const safeScores = options.map((_, index) => Number(scores?.[index]) || 0);
  const maxScore = Math.max(...safeScores);
  const probabilities = safeScores.map(score =>
    Math.exp(EPSILON * (score - maxScore) / (2 * SENSITIVITY))
  );
  let p = probabilities.reduce((a, b) => a + b, 0) * Math.random();
  const index = probabilities.findIndex(probability => (p -= probability) <= 0);
  return options[index >= 0 ? index : options.length - 1];
}

/** Add Laplace noise to a numeric value. */
export function laplace(mu, b) {
  if (!Number.isFinite(b) || b === 0) return mu;
  const U = Math.random() - 0.5;
  return mu - b * Math.sign(U) * Math.log(1 - 2 * Math.abs(U));
}

/** Apply differential privacy to a function value. */
export function privatize(F, deltaF, epsilon) {
  if (!Number.isFinite(epsilon) || epsilon <= 0) return F;
  return F + laplace(0.0, deltaF / epsilon);
}

/** Noisify a number while preserving currency, grouping, decimals and suffixes. */
export function noisifyNumeric(label, noisePercent = 10) {
  const input = String(label || '');
  const match = input.match(/[-+]?\d[\d,]*(?:\.\d+)?/);
  if (!match) return input;

  const raw = match[0];
  const value = Number(raw.replace(/,/g, ''));
  const percent = Number(noisePercent);
  if (!Number.isFinite(value) || !Number.isFinite(percent) || percent === 0) return input;

  const noisy = value + laplace(0, Math.abs(value) * Math.abs(percent) / 100);
  const decimals = raw.includes('.') ? raw.split('.')[1].length : 0;
  const useGrouping = raw.includes(',');
  const formatted = new Intl.NumberFormat('en-US', {
    useGrouping,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(noisy);

  return input.slice(0, match.index) + formatted + input.slice(match.index + raw.length);
}

// --- Synthesis helpers ------------------------------------------------------

function resolveExamples(prompts, examples) {
  const resolved = [];
  for (const example of Array.isArray(examples) ? examples : []) {
    const prompt = prompts.find(item =>
      item?.id === example.promptId || item?.title === example.prompt
    );
    if (!prompt) continue;
    const value = String(example.id || '').trim();
    if (!value) continue;
    resolved.push({ example, prompt, value, node: findExampleNode(prompt.graph, value) });
  }
  return resolved;
}

function findExampleNode(graph, value) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const normalized = normalizeValue(value);
  return nodes.find(node => normalizeValue(node.id) === normalized)
    || nodes.find(node => {
      const nodeValue = normalizeValue(node.id);
      return nodeValue.includes(normalized) || normalized.includes(nodeValue);
    });
}

function buildTypeCandidate(types, negativeTypes, negativeValues, label) {
  const positive = uniqueStrings(types).map(val => ({ label: 'pos', val }));
  const positiveKeys = new Set(positive.map(item => normalizeType(item.val)));
  const negative = uniqueStrings(negativeTypes)
    .filter(type => !positiveKeys.has(normalizeType(type)))
    .map(val => ({ label: 'neg', val }));
  return [
    { type: 'type', label, data: [...positive, ...negative] },
    exceptionField(negativeValues),
  ].filter(Boolean);
}

function exceptionField(values) {
  return values.length
    ? { type: 'label_neg', label: 'Allowed values', data: values.map(val => ({ val })) }
    : null;
}

function collectCorpusTypes(prompts) {
  return uniqueStrings(prompts.flatMap(prompt =>
    (Array.isArray(prompt?.graph?.nodes) ? prompt.graph.nodes : [])
      .map(node => node?.type)
      .filter(Boolean)
  ));
}

function typeKeywords(type) {
  return humanizeType(type)
    .split(/\s+/)
    .filter(word => word.length > 2 && !GENERIC_TYPE_WORDS.has(word));
}

function dedupeCandidates(candidates) {
  const seen = new Set();
  return candidates.filter(fields => {
    if (!Array.isArray(fields) || fields.length === 0) return false;
    const key = JSON.stringify(fields.map(field => ({
      type: field.type,
      data: [...(field.data || [])]
        .map(item => `${item.label || ''}:${normalizeValue(item.val)}`)
        .sort(),
    })));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function policyPositiveTypes(policy) {
  return typeSet(policy?.fields || [], 'pos');
}

function candidatePositiveTypes(fields) {
  return typeSet(fields, 'pos');
}

function overlapScore(left, right) {
  if (left.length === 0 || right.length === 0) return 0;
  const rightKeys = new Set(right.map(normalizeType));
  return left.filter(type => rightKeys.has(normalizeType(type))).length;
}

// --- Targeting and preview helpers -----------------------------------------

function valueSet(fields, type) {
  return new Set(fields
    .filter(field => field?.type === type)
    .flatMap(field => Array.isArray(field.data) ? field.data : [])
    .map(item => normalizeValue(item?.val))
    .filter(Boolean));
}

function fieldValues(fields, type) {
  return uniqueStrings(fields
    .filter(field => field?.type === type)
    .flatMap(field => Array.isArray(field.data) ? field.data : [])
    .map(item => item?.val)
    .filter(Boolean));
}

function typeSet(fields, label) {
  return uniqueStrings((Array.isArray(fields) ? fields : [])
    .filter(field => field?.type === 'type')
    .flatMap(field => Array.isArray(field.data) ? field.data : [])
    .filter(item => (item?.label || 'pos') === label)
    .map(item => item?.val)
    .filter(Boolean));
}

function typesMatch(left, right) {
  const a = normalizeType(left);
  const b = normalizeType(right);
  if (!a || !b) return false;
  if (a === b) return true;
  // Fine-grained authoring labels should still match the content script's
  // broader local NER types (personal_name -> person, revenue_amount -> money).
  const aWords = new Set(a.split(' '));
  const bWords = new Set(b.split(' '));
  return [...aWords].some(word => bWords.has(word) && !GENERIC_TYPE_WORDS.has(word));
}

function normalizeType(type) {
  let value = humanizeType(type);
  for (const [alias, canonical] of TYPE_ALIASES) {
    if (value === alias || value.includes(alias)) return canonical;
  }
  if (/\b(amount|currency|price|revenue|salary|cost|budget|money)\b/.test(value)) return 'money';
  if (/\b(year|date|birthday|birth year|timestamp|time)\b/.test(value)) return 'date';
  if (/\b(age)\b/.test(value)) return 'age';
  if (/\b(location|city|country|state|province|region)\b/.test(value)) return 'location';
  return value;
}

function previewReplacement(value, type, policy, counters) {
  const method = policy?.method || 'anonymize';
  const parameter = String(policy?.param || '').trim();
  switch (method) {
    case 'mask': {
      const character = parameter || '•';
      return value.replace(/[\p{L}\p{N}]/gu, () => character);
    }
    case 'replace':
      return parameter || `[Synthetic ${humanizeType(type)}]`;
    case 'noisify': {
      if (/[-+]?\d[\d,]*(?:\.\d+)?/.test(value)) {
        return noisifyNumericSeeded(value, Number(parameter) || 10, `${value}:${type}`);
      }
      return `[Similar ${humanizeType(type)}]`;
    }
    case 'fuzzy':
    case 'fuzzify':
      return fuzzyLabel(type);
    case 'anonymize':
    default: {
      const key = normalizeType(type) || 'sensitive data';
      const count = (counters.get(key) || 0) + 1;
      counters.set(key, count);
      return `[${capitalize(humanizeType(type))} ${count}]`;
    }
  }
}

function noisifyNumericSeeded(label, percent, seed) {
  const rng = mulberry32(hashString(seed));
  const originalRandom = Math.random;
  Math.random = rng;
  try {
    return noisifyNumeric(label, percent);
  } finally {
    Math.random = originalRandom;
  }
}

function fuzzyLabel(type) {
  const normalized = normalizeType(type);
  if (normalized === 'location') return '[General area]';
  if (normalized === 'date') return '[Approximate date]';
  if (normalized === 'age') return '[Age range]';
  if (normalized === 'money') return '[Approximate amount]';
  if (normalized === 'person') return '[Person]';
  if (normalized === 'organization') return '[Organization]';
  return `[General ${humanizeType(type)}]`;
}

function friendlyTypeList(types) {
  const labels = uniqueStrings(types.map(humanizeType));
  if (labels.length <= 2) return labels.join(' & ');
  return `${labels.slice(0, 2).join(', ')} +${labels.length - 2}`;
}

function humanizeType(type) {
  return String(type || 'sensitive data')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeValue(value) {
  return String(value || '').trim().toLocaleLowerCase();
}

function uniqueStrings(values) {
  const seen = new Set();
  const result = [];
  for (const value of values) {
    const text = String(value || '').trim();
    const key = normalizeValue(text);
    if (!text || seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result;
}

function capitalize(value) {
  return value ? value[0].toUpperCase() + value.slice(1) : '';
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function argsort(values) {
  return values.map((value, index) => [value, index])
    .sort((a, b) => a[0] - b[0])
    .map(pair => pair[1]);
}

/** Simple 32-bit seeded PRNG. */
function mulberry32(seed) {
  let state = seed | 0;
  return function random() {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(value) {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
  }
  return hash;
}
