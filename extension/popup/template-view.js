/** Pure template-catalog rendering for the popup. */

export function renderTemplateCatalog(builtinTemplates = [], customTemplates = [], editingIndex = null) {
  const builtins = normalizeTemplates(builtinTemplates, 'Built-in');
  const customs = normalizeTemplates(customTemplates, 'Custom');
  return [
    renderGroup('Built-in templates', builtins),
    customs.length ? renderGroup('Your templates', customs, true, editingIndex) : '',
  ].join('');
}

export function countTemplateEntries(builtinTemplates = [], customTemplates = []) {
  return normalizeTemplates(builtinTemplates, 'Built-in').length
    + normalizeTemplates(customTemplates, 'Custom').length;
}

export function getTemplateUsage(template) {
  if (template?.usage) return String(template.usage);
  const name = String(template?.name || 'template');
  const fields = Array.isArray(template?.fields) ? template.fields : [];
  if (fields.length === 1 && String(fields[0]).toLowerCase() === 'input') {
    return `%${name} <text>`;
  }
  return `%${name} ${fields.map(field => `[${field}] …`).join(' ')}`.trim();
}

export function validateCustomTemplate(draft, builtinTemplates = [], customTemplates = [], editingIndex = null) {
  const name = String(draft?.name || '').trim().toLowerCase().replace(/\s+/g, '-');
  const label = String(draft?.label || '').trim() || name;
  const fields = normalizeDraftFields(draft?.fields);
  const template = String(draft?.template || '').trim();

  if (!/^[a-z][a-z0-9-]*$/.test(name)) {
    return { valid: false, error: 'Template command must start with a letter and use only letters, numbers, or hyphens.' };
  }
  if (!template) return { valid: false, error: 'Add the full prompt template.' };
  if (!fields.length) return { valid: false, error: 'Add at least one field.' };
  const invalidField = fields.find(field => !/^[a-z][a-z0-9 _-]*$/i.test(field));
  if (invalidField) {
    return { valid: false, error: `Field “${invalidField}” must start with a letter and use only letters, numbers, spaces, underscores, or hyphens.` };
  }
  if (new Set(fields.map(field => field.toLowerCase())).size !== fields.length) {
    return { valid: false, error: 'Field names must be unique.' };
  }
  const missingPlaceholder = fields.find(field => !template.includes(`{${field}}`));
  if (missingPlaceholder) return { valid: false, error: `Template is missing {${missingPlaceholder}}.` };

  const builtinNames = new Set(normalizeTemplates(builtinTemplates, 'Built-in').map(item => item.name.toLowerCase()));
  if (builtinNames.has(name)) return { valid: false, error: `%${name} is a built-in command.` };
  const duplicate = (Array.isArray(customTemplates) ? customTemplates : []).some((item, index) =>
    index !== editingIndex && String(item?.name || '').trim().toLowerCase() === name
  );
  if (duplicate) return { valid: false, error: `%${name} already exists.` };

  return { valid: true, error: '', template: { name, label, fields, template } };
}

export function updateCustomTemplate(customTemplates = [], storageIndex, draft, builtinTemplates = []) {
  const validation = validateCustomTemplate(draft, builtinTemplates, customTemplates, storageIndex);
  if (!validation.valid) return { ...validation, templates: Array.isArray(customTemplates) ? [...customTemplates] : [] };
  if (!Array.isArray(customTemplates) || !customTemplates[storageIndex] || typeof customTemplates[storageIndex] !== 'object') {
    return { valid: false, error: 'This template no longer exists.', templates: Array.isArray(customTemplates) ? [...customTemplates] : [] };
  }
  return {
    valid: true,
    error: '',
    template: validation.template,
    templates: customTemplates.map((item, index) =>
      index === storageIndex ? { ...item, ...validation.template } : item
    ),
  };
}

function renderGroup(title, templates, custom = false, editingIndex = null) {
  if (!templates.length) return '';
  return `
    <section class="template-group" aria-label="${escapeAttr(title)}">
      <div class="template-group-heading"><span>${escapeHtml(title)}</span><span>${templates.length}</span></div>
      ${templates.map(template => renderEntry(
        template,
        custom ? template.storageIndex : null,
        custom && template.storageIndex === editingIndex,
      )).join('')}
    </section>
  `;
}

function renderEntry(template, customIndex, editing = false) {
  const usage = getTemplateUsage(template);
  const fields = template.fields.length ? template.fields : ['input'];
  return `
    <details class="template-entry${editing ? ' is-editing' : ''}" data-template-name="${escapeAttr(template.name)}"${editing ? ' open' : ''}>
      <summary class="template-entry-summary">
        <span class="template-entry-copy">
          <span class="template-entry-title"><code>%${escapeHtml(template.name)}</code><strong>${escapeHtml(template.label)}</strong></span>
          <span class="template-entry-usage">${escapeHtml(usage)}</span>
        </span>
        <span class="template-chevron" aria-hidden="true">⌄</span>
      </summary>
      <div class="template-entry-details">
        <div class="template-entry-meta">
          <span>${escapeHtml(template.source)}</span>
          ${fields.map(field => `<span>${escapeHtml(field)}</span>`).join('')}
        </div>
        <div class="template-prompt-preview">
          <span>Full prompt</span>
          <pre>${escapeHtml(template.template)}</pre>
        </div>
        ${customIndex == null ? '' : editing
          ? renderTemplateEditor(template, customIndex)
          : `<div class="inline-entry-actions">
              <button class="inline-action" type="button" data-template-edit="${customIndex}">Edit template</button>
              <button class="inline-action is-danger" type="button" data-template-delete="${customIndex}" aria-label="Delete ${escapeAttr(template.name)} template">Delete</button>
            </div>`}
      </div>
    </details>
  `;
}

function renderTemplateEditor(template, customIndex) {
  return `
    <form class="inline-editor template-inline-editor" data-template-edit-form="${customIndex}">
      <div class="inline-editor-heading"><strong>Edit custom template</strong><span>Changes apply to the next command.</span></div>
      <label>Command<input name="name" value="${escapeAttr(template.name)}" autocomplete="off" required></label>
      <label>Display name<input name="label" value="${escapeAttr(template.label)}" autocomplete="off"></label>
      <label>Fields<input name="fields" value="${escapeAttr(template.fields.join(', '))}" autocomplete="off" required><small>Comma-separated; every field needs a matching {placeholder}.</small></label>
      <label>Full prompt<textarea name="template" rows="5" required>${escapeHtml(template.template)}</textarea></label>
      <div class="inline-editor-actions">
        <button class="btn btn-primary btn-sm" type="submit">Save changes</button>
        <button class="btn btn-secondary btn-sm" type="button" data-template-edit-cancel>Cancel</button>
      </div>
    </form>
  `;
}

function normalizeTemplates(templates, source) {
  return (Array.isArray(templates) ? templates : [])
    .map((template, storageIndex) => template && typeof template === 'object' && template.name
      ? {
          ...template,
          name: String(template.name),
          label: String(template.label || template.name),
          fields: Array.isArray(template.fields) ? template.fields.map(String) : [],
          template: String(template.template || ''),
          source,
          storageIndex,
        }
      : null
    )
    .filter(Boolean);
}

function normalizeDraftFields(fields) {
  const values = Array.isArray(fields) ? fields : String(fields || '').split(',');
  return values.map(field => String(field).trim()).filter(Boolean);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
