/**
 * GPTWall Prompt Templates
 * Expands slash commands into full prompts before sending.
 *
 * Two formats:
 *   Single-param:  /command content here
 *   Multi-param:   /command [Email] email text [Draft] draft text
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
    fields: ['input'],
    template: 'Rewrite the following to be clear and well-structured. Preserve the original meaning:\n\n{input}',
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
 * @returns {{ expanded: string, matched: boolean, commandName: string }}
 */
function expandTemplate(text, customTemplates) {
  const trimmed = text.trim();
  if (!trimmed.startsWith('%')) return { expanded: text, matched: false, commandName: '' };

  // Extract command name (first word after %)
  const spaceIdx = trimmed.indexOf(' ');
  const newlineIdx = trimmed.indexOf('\n');
  let endIdx = trimmed.length;
  if (spaceIdx > 0) endIdx = spaceIdx;
  if (newlineIdx > 0 && newlineIdx < endIdx) endIdx = newlineIdx;

  const commandName = trimmed.substring(1, endIdx).toLowerCase();
  const body = trimmed.substring(endIdx).trim();

  // Find matching template
  const allTemplates = [...BUILTIN_TEMPLATES, ...(customTemplates || [])];
  const template = allTemplates.find(t => t.name.toLowerCase() === commandName);

  if (!template) return { expanded: text, matched: false, commandName };

  // Parse fields from body
  const values = parseFields(body, template.fields);

  // Substitute into template
  let expanded = template.template;
  for (const [field, value] of Object.entries(values)) {
    expanded = expanded.split(`{${field}}`).join(value.trim());
  }

  return { expanded, matched: true, commandName };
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
function parseFields(body, fields) {
  // Single-field: everything is "input"
  if (fields.length === 1) {
    return { [fields[0]]: body };
  }

  // Multi-field: split on [FieldName] markers
  const values = {};
  for (const field of fields) {
    values[field] = '';
  }

  // Build regex to find [FieldName] markers (case-insensitive)
  const markerPattern = fields.map(f => `\\[${escapeRegex(f)}\\]`).join('|');
  const regex = new RegExp(`(${markerPattern})`, 'gi');

  const parts = body.split(regex).filter(s => s.length > 0);

  let currentField = null;
  for (const part of parts) {
    // Check if this part is a field marker
    const markerMatch = part.match(/^\[(.+)\]$/);
    if (markerMatch) {
      const fieldName = markerMatch[1];
      // Find matching field (case-insensitive)
      const matched = fields.find(f => f.toLowerCase() === fieldName.toLowerCase());
      if (matched) {
        currentField = matched;
        continue;
      }
    }

    // Append content to current field
    if (currentField) {
      values[currentField] += part;
    } else if (fields.length > 0) {
      // Content before any marker goes to first field
      values[fields[0]] += part;
    }
  }

  // Trim all values
  for (const key of Object.keys(values)) {
    values[key] = values[key].trim();
  }

  return values;
}

/**
 * Get autocomplete suggestions for a partial command.
 * @param {string} partial - Text starting with /
 * @param {Array} customTemplates
 * @returns {Array<{name, label, fields}>}
 */
function getCommandSuggestions(partial, customTemplates) {
  if (!partial.startsWith('%')) return [];

  const query = partial.substring(1).toLowerCase();
  const allTemplates = [...BUILTIN_TEMPLATES, ...(customTemplates || [])];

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
  if (template.fields.length === 1 && template.fields[0] === 'input') {
    return `%${template.name} <text>`;
  }
  return `%${template.name} ${template.fields.map(f => `[${f}] ...`).join(' ')}`;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ─── Exports (for content script IIFE, attached to a namespace) ──────────────

if (typeof window !== 'undefined') {
  window.__gptwall_templates = {
    expandTemplate,
    getCommandSuggestions,
    getUsageHint,
    BUILTIN_TEMPLATES,
  };
}
