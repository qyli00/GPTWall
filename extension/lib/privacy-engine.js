/**
 * GPTWall Privacy Engine
 * Core logic for policy generation, entity targeting, and differential privacy mechanisms.
 */

const EPSILON = 1.0;
const SENSITIVITY = 1.0;
const TOP_K = 3;

/** Snowball algorithm — generates policy suggestions from positive/negative examples. */
export function snowball(triplets, posExamples, negExamples, currentPolicy) {
  if (posExamples.length === 0) return [];
  if (currentPolicy) return []; // refinement not yet implemented

  const parameterList = [];

  const posTypes = uniqueTypes(triplets, posExamples);
  const negTypes = uniqueTypes(triplets, negExamples);

  if (posTypes.length > 0) {
    // Type-based suggestion with allowlist
    parameterList.push([
      { type: 'type', label: posTypes[0], data: posTypes.map(t => ({ label: 'pos', val: t })) },
      { type: 'label_neg', label: 'Allowlist', data: negExamples.map(n => ({ val: n.id })) },
    ]);
    // Explicit denylist suggestion
    parameterList.push([
      { type: 'label_pos', label: 'Denylist', data: posExamples.map(p => ({ val: p.id })) },
    ]);
  }

  return parameterList;
}

/** Resolve which graph nodes a policy targets. */
export function getTargets(graph, policy) {
  if (!policy) return [];

  const targets = [];

  for (const node of graph.nodes) {
    // Explicit denylist match
    const denyField = policy.fields.find(f => f.type === 'label_pos');
    if (denyField && denyField.data.some(e => e.val === node.id)) {
      targets.push(node.id);
      continue;
    }

    // Explicit allowlist skip
    const allowField = policy.fields.find(f => f.type === 'label_neg');
    if (allowField && allowField.data.some(e => e.val === node.id)) continue;

    // Type-based match
    for (const field of policy.fields) {
      if (field.type === 'type' && field.data.some(e => e.val === node.type && e.label === 'pos')) {
        targets.push(node.id);
        break;
      }
    }
  }

  return targets;
}

/** Seeded watermarking — deterministic top-k selection. */
export function watermark(options, userId) {
  const rng = mulberry32(hashString(userId + ':' + options.join('|')));
  const values = options.map(() => rng());
  return argsort(values).slice(0, TOP_K);
}

/** Exponential mechanism sampling with Laplace noise. */
export function sample(options, scores) {
  const probabilities = scores.map(s => Math.exp(EPSILON * s / (2 * SENSITIVITY)));
  let p = probabilities.reduce((a, b) => a + b, 0) * Math.random();
  const idx = probabilities.findIndex((prob) => (p -= prob) <= 0);
  return options[idx >= 0 ? idx : 0];
}

/** Add Laplace noise to a numeric value. */
export function laplace(mu, b) {
  const U = Math.random() - 0.5;
  return mu - b * Math.sign(U) * Math.log(1 - 2 * Math.abs(U));
}

/** Apply differential privacy to a function value. */
export function privatize(F, deltaF, epsilon) {
  return F + laplace(0.0, deltaF / epsilon);
}

/** Noisify a numeric value in text. */
export function noisifyNumeric(label, noiseRange = 50) {
  const match = label.match(/(\d[\d.]*)/);
  if (!match) return label;
  const val = parseFloat(match[0]);
  const noisy = val + laplace(0, (noiseRange / 100) * val);
  const decimals = match[0].includes('.') ? match[0].split('.')[1].length : 0;
  return label.replace(match[0], noisy.toFixed(decimals));
}

// --- Helpers ---

function uniqueTypes(triplets, examples) {
  const types = new Set();
  for (const ex of examples) {
    const prompt = triplets.find(t => t.title === ex.prompt);
    if (!prompt) continue;
    const node = prompt.graph.nodes.find(n => n.id.includes(ex.id) || ex.id.includes(n.id));
    if (node) types.add(node.type);
  }
  return [...types].filter(Boolean);
}

function argsort(arr) {
  return arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]).map(p => p[1]);
}

/** Simple 32-bit seeded PRNG (replaces seedrandom dependency). */
function mulberry32(seed) {
  let s = seed | 0;
  return function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return hash;
}
