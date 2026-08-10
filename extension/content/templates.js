/**
 * GPTWall Prompt Templates
 * Expands slash commands into full prompts before sending.
 *
 * Two formats:
 *   Single-param:  %command content here
 *   Multi-param:   %command [Email] email text [Draft] draft text
 *
 * [Field] markers appear at the beginning of each section.
 * Everything between two markers (or to end of input) is that field's content.
 */

// ─── Built-in Templates ─────────────────────────────────────────────────────

const BUILTIN_TEMPLATES = [
  {
    name: 'polish',
    label: 'Polish text',
    fields: ['input'],
    template: 'Rewrite the following to be natural, concise, and professional:\n\n{input}',
  },
  {
    name: 'rewrite',
    label: 'Rewrite text',
    fields: ['Requirement', 'Text'],
    optionalFields: ['Requirement'],
    defaults: { Requirement: 'natural, concise, and clear' },
    aliases: { Requirement: ['Style', 'Requirements', 'Instruction'], Text: ['Input', 'Content'] },
    fallbackField: 'Text',
    usage: '%rewrite <text> or %rewrite [Requirement] … [Text] …',
    template: 'Rewrite the following text while preserving its meaning. Follow this requirement: {Requirement}.\n\n{Text}',
  },
  {
    name: 'reply',
    label: 'Reply to email',
    fields: ['input'],
    template: 'Write a professional reply to the following email. Match the tone and keep it concise:\n\n{input}',
  },
  {
    name: 'reply2',
    label: 'Reply to email with draft',
    fields: ['Email', 'Draft'],
    template: 'Write a professional reply to the following email, based on my draft. Polish the draft while preserving my key points:\n\n[Email]\n{Email}\n\n[My Draft]\n{Draft}',
  },
  {
    name: 'tldr',
    label: 'Summarize',
    fields: ['input'],
    template: 'Summarize the key points of the following in a concise bulleted list:\n\n{input}',
  },
  {
    name: 'fix',
    label: 'Fix code',
    fields: ['input'],
    template: 'Fix the issues in the following code. Explain what was wrong:\n\n{input}',
  },
  {
    name: 'explain',
    label: 'Explain code',
    fields: ['input'],
    template: 'Explain the following code step by step in plain language:\n\n{input}',
  },
  {
    name: 'translate',
    label: 'Translate text',
    fields: ['Language', 'Text'],
    template: 'Translate the following into {Language}. Preserve the original tone and formatting:\n\n{Text}',
  },
  {
    name: 'compare',
    label: 'Compare two texts',
    fields: ['Text1', 'Text2'],
    template: 'Compare the following two texts. Highlight key differences and similarities:\n\n[Text 1]\n{Text1}\n\n[Text 2]\n{Text2}',
  },
  {
    name: 'formal',
    label: 'Make formal',
    fields: ['input'],
    template: 'Rewrite the following in a formal, professional tone:\n\n{input}',
  },
  {
    name: 'casual',
    label: 'Make casual',
    fields: ['input'],
    template: 'Rewrite the following in a casual, friendly tone:\n\n{input}',
  },
  {
    name: 'draft',
    label: 'Polish draft',
    fields: ['input'],
    template: 'Here is my rough draft. Polish it into a well-written message while preserving my intent and key points:\n\n{input}',
  },
];

// ─── Template Engine ─────────────────────────────────────────────────────────

/**
 * Check if text starts with a slash command and expand it.
 * @param {string} text - Raw user input
 * @param {Array} customTemplates - User-defined templates from storage
 * @param {Object} templateOverrides - Validated prompt/label overrides for built-ins
 * @returns {{ expanded: string, matched: boolean, commandName: string }}
 */
function expandTemplate(text, customTemplates, templateOverrides = {}) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('%')) return { expanded: text, matched: false, valid: false, commandName: '' };

  // Extract command name (first word after %)
  const spaceIdx = trimmed.indexOf(' ');
  const newlineIdx = trimmed.indexOf('\n');
  let endIdx = trimmed.length;
  if (spaceIdx > 0) endIdx = spaceIdx;
  if (newlineIdx > 0 && newlineIdx < endIdx) endIdx = newlineIdx;

  const commandName = trimmed.substring(1, endIdx).toLowerCase();
  const body = trimmed.substring(endIdx).trim();

  // Find matching template
  const allTemplates = [...applyBuiltinOverrides(templateOverrides), ...normalizeCustomTemplates(customTemplates)];
  const template = allTemplates.find(t => t.name.toLowerCase() === commandName);

  if (!template) return { expanded: text, matched: false, valid: false, commandName };

  // Parse fields from body
  const parsed = parseFields(body, template);
  const optionalFields = new Set(template.optionalFields || []);
  const missingFields = template.fields.filter(field =>
    !optionalFields.has(field) && !String(parsed.values[field] || '').trim()
  );
  const errors = [];
  if (missingFields.length) {
    errors.push(`Add ${missingFields.map(field => `[${field}]`).join(' and ')}.`);
  }
  if (parsed.duplicateFields.length) {
    errors.push(`Use ${parsed.duplicateFields.map(field => `[${field}]`).join(', ')} only once.`);
  }
  const valid = errors.length === 0;
  if (!valid) {
    return {
      expanded: text,
      matched: true,
      valid: false,
      error: errors.join(' '),
      missingFields,
      duplicateFields: parsed.duplicateFields,
      commandName,
    };
  }

  // Substitute into template
  let expanded = template.template;
  for (const [field, value] of Object.entries(parsed.values)) {
    expanded = expanded.split(`{${field}}`).join(value.trim());
  }

  return { expanded, matched: true, valid: true, error: '', missingFields: [], commandName };
}

/**
 * Parse field values from the body text.
 *
 * Single-field templates: everything is the field value.
 *   /polish some text here
 *
 * Multi-field templates: [FieldName] markers separate sections.
 *   /reply2 [Email] the email content [Draft] my reply draft
 *
 * @param {string} body - Text after the /command
 * @param {Array<string>} fields - Expected field names from template definition
 * @returns {Object} Map of field name → value
 */
function parseFields(body, template) {
  const fields = template.fields || ['input'];
  const values = { ...(template.defaults || {}) };
  const aliases = new Map();
  for (const field of fields) {
    values[field] = values[field] || '';
    aliases.set(field.toLowerCase(), field);
    for (const alias of template.aliases?.[field] || []) aliases.set(alias.toLowerCase(), field);
  }

  // Single-field templates remain a zero-syntax shortcut.
  if (fields.length === 1) {
    const marker = new RegExp(`^\\[${escapeRegex(fields[0])}\\]\\s*`, 'i');
    values[fields[0]] = body.replace(marker, '');
    return { values: trimValues(values, aliases), duplicateFields: [] };
  }

  const markerRegex = /\[([^\]\r\n]+)\]/g;
  const recognized = [];
  let match;
  while ((match = markerRegex.exec(body))) {
    const field = aliases.get(match[1].trim().toLowerCase());
    if (field) recognized.push({ field, start: match.index, end: markerRegex.lastIndex });
  }

  // Optional-parameter templates can still accept `%command plain text`.
  if (recognized.length === 0) {
    const fallback = template.fallbackField || fields[0];
    values[fallback] = body;
    return { values: trimValues(values, aliases), duplicateFields: [] };
  }

  const duplicateFields = [];
  const seen = new Set();
  const leadingText = body.slice(0, recognized[0].start).trim();
  if (leadingText) {
    const fallback = template.fallbackField || fields[0];
    values[fallback] = `${values[fallback] || ''} ${leadingText}`.trim();
  }

  recognized.forEach((marker, index) => {
    if (seen.has(marker.field) && !duplicateFields.includes(marker.field)) duplicateFields.push(marker.field);
    const nextStart = recognized[index + 1]?.start ?? body.length;
    const content = body.slice(marker.end, nextStart).trim();
    values[marker.field] = seen.has(marker.field)
      ? `${values[marker.field] || ''} ${content}`.trim()
      : content;
    seen.add(marker.field);
  });

  return { values: trimValues(values, aliases), duplicateFields };
}

/**
 * Get autocomplete suggestions for a partial command.
 * @param {string} partial - Text starting with /
 * @param {Array} customTemplates
 * @param {Object} templateOverrides
 * @returns {Array<{name, label, fields}>}
 */
function getCommandSuggestions(partial, customTemplates, templateOverrides = {}) {
  if (!partial.startsWith('%')) return [];

  const query = partial.substring(1).toLowerCase();
  const allTemplates = [...applyBuiltinOverrides(templateOverrides), ...normalizeCustomTemplates(customTemplates)];

  if (!query) return allTemplates;

  return allTemplates.filter(t =>
    t.name.toLowerCase().startsWith(query) ||
    t.label.toLowerCase().includes(query)
  );
}

/**
 * Format a template's usage hint.
 */
function getUsageHint(template) {
  if (template.usage) return template.usage;
  if (template.fields.length === 1 && template.fields[0] === 'input') {
    return `%${template.name} <text>`;
  }
  return `%${template.name} ${template.fields.map(f => `[${f}] ...`).join(' ')}`;
}

function trimValues(values, aliases) {
  for (const key of Object.keys(values)) {
    values[key] = String(values[key] || '')
      .replace(/\[\[([^\]\r\n]+)\]\]/g, (literal, name) =>
        aliases?.has(name.trim().toLowerCase()) ? `[${name}]` : literal
      )
      .trim();
  }
  return values;
}

function normalizeCustomTemplates(templates) {
  const builtinNames = new Set(BUILTIN_TEMPLATES.map(template => template.name));
  const seen = new Set();
  const normalized = [];
  for (const item of Array.isArray(templates) ? templates : []) {
    const name = typeof item?.name === 'string' ? item.name.trim().toLowerCase() : '';
    const fields = Array.isArray(item?.fields)
      ? item.fields.map(field => String(field || '').trim()).filter(Boolean)
      : [];
    const fieldKeys = fields.map(field => field.toLowerCase());
    if (!/^[a-z][a-z0-9-]*$/.test(name)
      || builtinNames.has(name)
      || seen.has(name)
      || typeof item?.template !== 'string'
      || !item.template.trim()
      || fields.length === 0
      || new Set(fieldKeys).size !== fields.length
      || fields.some(field => !item.template.includes(`{${field}}`))) continue;
    seen.add(name);
    normalized.push({
      name,
      label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : name,
      fields,
      template: item.template,
    });
  }
  return normalized;
}

/**
 * Resolve built-ins against the user's overrides.
 *
 * An override is keyed by the built-in's stock name, which stays its identity
 * even after the command is renamed. It may carry `name`, `label`, `fields`,
 * `template`, or `hidden`; anything absent or invalid falls back to the stock
 * definition rather than dropping the template.
 */
function applyBuiltinOverrides(overrides) {
  const source = overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? overrides : {};
  const resolved = [];
  for (const template of BUILTIN_TEMPLATES) {
    const override = source[template.name];
    if (!override || typeof override !== 'object') {
      resolved.push(template);
      continue;
    }
    if (override.hidden === true) continue;
    resolved.push(mergeBuiltinOverride(template, override));
  }

  // Two overrides renamed to the same command would make expansion depend on
  // declaration order. The first definition keeps it; the popup rejects the
  // collision up front, so this is only a backstop for hand-edited storage.
  const seen = new Set();
  return resolved.filter(template => {
    const key = template.name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mergeBuiltinOverride(template, override) {
  const fields = Array.isArray(override.fields)
    ? override.fields.map(field => String(field || '').trim()).filter(Boolean)
    : template.fields;
  if (!fields.length || new Set(fields.map(field => field.toLowerCase())).size !== fields.length) return template;

  const prompt = typeof override.template === 'string' ? override.template.trim() : '';
  if (!prompt || fields.some(field => !prompt.includes(`{${field}}`))) return template;

  // A rename onto another built-in's stock command would shadow that template
  // entirely, so it is refused here as well as in the popup.
  const renamed = typeof override.name === 'string' ? override.name.trim().toLowerCase() : '';
  const shadows = renamed !== template.name
    && BUILTIN_TEMPLATES.some(item => item.name === renamed);
  const name = !shadows && /^[a-z][a-z0-9-]*$/.test(renamed) ? renamed : template.name;
  const label = typeof override.label === 'string' && override.label.trim()
    ? override.label.trim()
    : template.label;

  const next = { ...template, name, label, fields, template: prompt };
  const fieldsChanged = fields.length !== template.fields.length
    || fields.some((field, index) => field !== template.fields[index]);
  if (fieldsChanged) {
    // optionalFields, defaults, aliases, and fallbackField are all keyed to the
    // stock field names. Once the fields change they describe a template that
    // no longer exists, and parseFields would apply them to the wrong sections.
    delete next.optionalFields;
    delete next.defaults;
    delete next.aliases;
    delete next.fallbackField;
  }
  // The stock usage string names the stock command and fields.
  if (fieldsChanged || name !== template.name) delete next.usage;
  return next;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ─── Exports (for content script IIFE, attached to a namespace) ──────────────

if (typeof window !== 'undefined') {
  window.__gptwall_templates = {
    expandTemplate,
    parseFields,
    getCommandSuggestions,
    getUsageHint,
    BUILTIN_TEMPLATES,
  };
}
