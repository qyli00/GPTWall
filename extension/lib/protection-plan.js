/**
 * Pure composer protection planning.
 *
 * Converts policy matches into source ranges with risk reasons and explicit
 * conflict resolution. It has no DOM or Chrome dependencies, so live linting
 * and final-send review use exactly the same policy semantics.
 */

const LOW_CONFIDENCE_THRESHOLD = 0.8;
// Alias-based anonymization and replacement remain recoverable through the
// conversation map. These methods intentionally discard or perturb detail.
const IRREVERSIBLE_METHODS = new Set(['mask', 'noisify', 'fuzzy', 'fuzzify']);
const GENERIC_TYPE_WORDS = new Set(['data', 'detail', 'entity', 'information', 'number', 'value']);

export function buildProtectionPlan(options = {}) {
  const text = String(options.text || '');
  const graph = options.graph && typeof options.graph === 'object' ? options.graph : { nodes: [] };
  const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const policies = (Array.isArray(options.policies) ? options.policies : [])
    .filter(policy => policy?.done === true);
  const globallyAllowed = normalizedSet(options.alwaysAllowedValues);
  const knownValues = normalizedSet(options.knownValues);
  const approvedValues = normalizedSet(options.approvedValues);
  const approvedDecisions = new Set(Array.isArray(options.approvedDecisionKeys) ? options.approvedDecisionKeys : []);
  const candidates = [];

  policies.forEach((policy, policyIndex) => {
    if (!policyApplies(policy, nodes)) return;
    const targets = collectPolicyTargets(text, nodes, policy, options.backend, globallyAllowed);
    for (const target of targets) {
      for (const range of findOccurrences(text, target.value)) {
        candidates.push({
          ...range,
          policy,
          policyIndex,
          policySummary: summarizePolicy(policy, policyIndex),
          type: target.type,
          confidence: target.confidence,
          source: target.source,
        });
      }
    }
  });

  const groups = selectCandidateGroups(candidates);
  const matches = groups.map(group => {
    const ranked = [...group.candidates].sort((left, right) =>
      left.policyIndex - right.policyIndex
      || (right.end - right.start) - (left.end - left.start)
    );
    const selected = ranked[0];
    const winner = selected.policySummary;
    const policyMatches = uniquePolicies(ranked.map(candidate => candidate.policySummary));
    const competingPolicies = policyMatches.filter(policy => policy.id !== winner.id);
    const original = text.slice(group.start, group.end);
    const normalizedOriginal = normalizeValue(original);
    const decisionKey = [
      normalizedOriginal,
      winner.id,
      ...competingPolicies.map(policy => policy.id).sort(),
    ].join('|');
    const approved = approvedValues.has(normalizedOriginal) || approvedDecisions.has(decisionKey);
    const risks = [];

    if (!knownValues.has(normalizedOriginal) && !approved) {
      risks.push({
        code: 'new',
        label: 'New information',
        detail: 'This value has not been reviewed in the current conversation.',
      });
    }
    if (selected.confidence < LOW_CONFIDENCE_THRESHOLD && !approved) {
      risks.push({
        code: 'low-confidence',
        label: 'Check detection',
        detail: `Estimated detection confidence is ${Math.round(selected.confidence * 100)}%.`,
      });
    }
    if (competingPolicies.length > 0 && !approvedDecisions.has(decisionKey)) {
      risks.push({
        code: 'conflict',
        label: 'Policy conflict',
        detail: `${winner.title} takes priority over ${competingPolicies.map(policy => policy.title).join(', ')}.`,
      });
    }
    if (IRREVERSIBLE_METHODS.has(winner.method)) {
      risks.push({
        code: 'irreversible',
        label: 'Destructive transformation',
        detail: `${capitalize(winner.method)} discards or perturbs detail in the text sent to the model.`,
      });
    }

    return {
      id: `${group.start}:${group.end}:${normalizedOriginal}`,
      decisionKey,
      start: group.start,
      end: group.end,
      original,
      type: selected.type,
      confidence: selected.confidence,
      detectionSource: selected.source,
      winner,
      competingPolicies,
      policyMatches,
      resolution: competingPolicies.length
        ? `${winner.title} is applied because the first active policy wins.`
        : `${winner.title} is the only matching active policy.`,
      method: winner.method,
      param: selected.policy.param ?? '',
      risks,
      replacement: '',
      allowedOnce: false,
    };
  });

  return {
    text,
    matches,
    conflictCount: matches.filter(match => match.competingPolicies.length > 0).length,
    reviewCount: matches.filter(match => match.risks.length > 0).length,
    hasRisks: matches.some(match => match.risks.length > 0),
  };
}

export function applyProtectionPlan(text, matches) {
  let result = String(text || '');
  const selected = (Array.isArray(matches) ? matches : [])
    .filter(match => !match.allowedOnce && typeof match.replacement === 'string')
    .sort((left, right) => right.start - left.start);
  for (const match of selected) {
    if (match.start < 0 || match.end < match.start || match.end > result.length) continue;
    result = result.slice(0, match.start) + match.replacement + result.slice(match.end);
  }
  return result;
}

function collectPolicyTargets(text, nodes, policy, backend, globallyAllowed) {
  const fields = Array.isArray(policy.fields) ? policy.fields : [];
  if (fields.length === 0) return [];
  const allowed = new Set([
    ...globallyAllowed,
    ...fieldValues(fields, 'label_neg').map(normalizeValue),
  ]);
  const positiveTypes = typeValues(fields, 'pos');
  const negativeTypes = typeValues(fields, 'neg');
  const targets = new Map();

  for (const value of fieldValues(fields, 'label_pos')) {
    const key = normalizeValue(value);
    if (!key || allowed.has(key) || !normalizeValue(text).includes(key)) continue;
    const node = nodes.find(item => normalizeValue(item?.id) === key);
    targets.set(key, {
      value,
      type: node?.type || 'selected_value',
      confidence: 1,
      source: 'Explicit value policy',
    });
  }

  for (const node of nodes) {
    const value = String(node?.id || '').trim();
    const key = normalizeValue(value);
    if (!key || allowed.has(key) || targets.has(key)) continue;
    if (negativeTypes.some(type => typesMatch(node.type, type))) continue;
    if (!positiveTypes.some(type => typesMatch(node.type, type))) continue;
    targets.set(key, {
      value,
      type: String(node.type || 'sensitive_data'),
      confidence: estimateConfidence(node, backend),
      source: node.source || (backend && backend !== 'ner' ? 'Model extraction' : 'Built-in detection'),
    });
  }

  return [...targets.values()];
}

function selectCandidateGroups(candidates) {
  const byRange = new Map();
  for (const candidate of candidates) {
    const key = `${candidate.start}:${candidate.end}`;
    const group = byRange.get(key) || {
      start: candidate.start,
      end: candidate.end,
      candidates: [],
    };
    group.candidates.push(candidate);
    byRange.set(key, group);
  }

  // Resolve nested detections without widening the winner's source span. Policy
  // order wins first; within one policy, the most specific (longest) span wins.
  const rankedGroups = [...byRange.values()].sort((left, right) => {
    const leftPriority = Math.min(...left.candidates.map(candidate => candidate.policyIndex));
    const rightPriority = Math.min(...right.candidates.map(candidate => candidate.policyIndex));
    return leftPriority - rightPriority
      || (right.end - right.start) - (left.end - left.start)
      || left.start - right.start;
  });
  const selected = [];
  for (const group of rankedGroups) {
    const overlapping = selected.filter(existing => group.start < existing.end && group.end > existing.start);
    if (overlapping.length === 0) {
      selected.push(group);
      continue;
    }
    // Keep the winning range unchanged, but retain every overlapping policy so
    // conflict review can explain the rules that were superseded.
    for (const existing of overlapping) existing.candidates.push(...group.candidates);
  }
  return selected.sort((left, right) => left.start - right.start);
}

function findOccurrences(text, value) {
  const ranges = [];
  const query = normalizeValue(value);
  const haystack = text.toLocaleLowerCase();
  let cursor = 0;
  while (query && (cursor = haystack.indexOf(query, cursor)) !== -1) {
    ranges.push({ start: cursor, end: cursor + String(value).length });
    cursor += Math.max(String(value).length, 1);
  }
  return ranges;
}

function policyApplies(policy, nodes) {
  const contexts = Array.isArray(policy.context) ? policy.context.filter(Boolean) : [];
  if (contexts.length === 0) return true;
  return contexts.some(context => nodes.some(node => typesMatch(node?.type, context)));
}

function summarizePolicy(policy, index) {
  const id = policy.id ?? `policy-${index + 1}`;
  const title = policy.name || `Policy #${id}`;
  const fields = Array.isArray(policy.fields) ? policy.fields : [];
  const types = typeValues(fields, 'pos');
  const values = fieldValues(fields, 'label_pos');
  const scope = types.length
    ? types.map(humanizeType).join(', ')
    : values.length === 1
      ? `“${values[0]}”`
      : `${values.length} selected values`;
  const method = policy.method || 'anonymize';
  const contexts = Array.isArray(policy.context) ? policy.context.filter(Boolean) : [];
  const explanation = `${capitalize(method)} ${scope || 'sensitive information'}${contexts.length ? ` when ${contexts.map(humanizeType).join(', ')} is present` : ''}${policy.note ? `. Rationale: ${String(policy.note).trim()}` : ''}`;
  return { id, title, method, scope, explanation };
}

function uniquePolicies(policies) {
  const seen = new Set();
  return policies.filter(policy => {
    const key = String(policy.id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function estimateConfidence(node, backend) {
  const provided = Number(node?.confidence);
  if (Number.isFinite(provided)) return Math.max(0, Math.min(1, provided));
  if (backend && backend !== 'ner') return 0.84;
  const type = normalizeType(node?.type);
  if (['email', 'phone', 'ssn', 'credit card', 'api key', 'url', 'ip address'].includes(type)) return 0.98;
  if (['money', 'percentage', 'date'].includes(type)) return 0.9;
  if (type === 'organization') return 0.82;
  if (type === 'person' || type === 'location') return 0.72;
  return 0.78;
}

function fieldValues(fields, type) {
  return uniqueStrings(fields
    .filter(field => field?.type === type)
    .flatMap(field => Array.isArray(field.data) ? field.data : [])
    .map(item => item?.val));
}

function typeValues(fields, label) {
  return uniqueStrings(fields
    .filter(field => field?.type === 'type')
    .flatMap(field => Array.isArray(field.data) ? field.data : [])
    .filter(item => (item?.label || 'pos') === label)
    .map(item => item?.val));
}

function typesMatch(left, right) {
  const a = normalizeType(left);
  const b = normalizeType(right);
  if (!a || !b) return false;
  if (a === b) return true;
  const bWords = new Set(b.split(' '));
  return a.split(' ').some(word => bWords.has(word) && !GENERIC_TYPE_WORDS.has(word));
}

export function normalizeType(type) {
  const value = humanizeType(type);
  if (/\b(person|personal name|person name|employee name|name)\b/.test(value)) return 'person';
  if (/\b(email|email address)\b/.test(value)) return 'email';
  if (/\b(phone|telephone)\b/.test(value)) return 'phone';
  if (/\b(amount|currency|price|revenue|salary|cost|budget|money)\b/.test(value)) return 'money';
  if (/\b(year|date|birthday|timestamp|time)\b/.test(value)) return 'date';
  if (/\bage\b/.test(value)) return 'age';
  if (/\b(location|city|country|state|province|region)\b/.test(value)) return 'location';
  if (/\b(company|organisation|organization)\b/.test(value)) return 'organization';
  return value;
}

export function humanizeType(type) {
  return String(type || 'sensitive data')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizedSet(values) {
  return new Set((Array.isArray(values) ? values : []).map(normalizeValue).filter(Boolean));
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
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result;
}

function capitalize(value) {
  const text = String(value || '');
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}
