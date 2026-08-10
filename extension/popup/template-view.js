/** Pure template-catalog rendering for the popup. */

export function renderTemplateCatalog(
  builtinTemplates = [],
  customTemplates = [],
  editingKey = null,
  templateOverrides = {},
) {
  const builtins = normalizeBuiltinTemplates(builtinTemplates, templateOverrides);
  const customs = normalizeTemplates(customTemplates, 'Custom');
  const selectedKey = normalizeEditingKey(editingKey);
  return [
    renderGroup('Built-in templates', builtins, 'builtin', selectedKey),
    customs.length ? renderGroup('Your templates', customs, 'custom', selectedKey) : '',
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

export function updateBuiltinTemplateOverride(
  overrides = {},
  name,
  draft,
  builtinTemplates = [],
  customTemplates = [],
) {
  const source = normalizeOverrideMap(overrides);
  const stock = normalizeTemplates(builtinTemplates, 'Built-in')
    .find(template => template.name.toLowerCase() === String(name || '').toLowerCase());
  if (!stock) return { valid: false, error: 'This built-in template no longer exists.', overrides: source };

  const command = String(draft?.name ?? stock.name).trim().toLowerCase().replace(/\s+/g, '-');
  if (!/^[a-z][a-z0-9-]*$/.test(command)) {
    return { valid: false, error: 'Template command must start with a letter and use only letters, numbers, or hyphens.', overrides: source };
  }

  // Copied rather than aliased so the stored override never shares a mutable
  // array with the catalog it was derived from.
  const fields = draft?.fields === undefined
    ? Array.from(stock.fields, String)
    : normalizeDraftFields(draft.fields);
  if (!fields.length) return { valid: false, error: 'Add at least one field.', overrides: source };
  const invalidField = fields.find(field => !/^[a-z][a-z0-9 _-]*$/i.test(field));
  if (invalidField) {
    return { valid: false, error: `Field “${invalidField}” must start with a letter and use only letters, numbers, spaces, underscores, or hyphens.`, overrides: source };
  }
  if (new Set(fields.map(field => field.toLowerCase())).size !== fields.length) {
    return { valid: false, error: 'Field names must be unique.', overrides: source };
  }

  const template = String(draft?.template || '').trim();
  if (!template) return { valid: false, error: 'Add the full prompt template.', overrides: source };
  const missingPlaceholder = fields.find(field => !template.includes(`{${field}}`));
  if (missingPlaceholder) {
    return { valid: false, error: `Template is missing {${missingPlaceholder}}.`, overrides: source };
  }

  // A rename must not shadow another command, or one of the two becomes
  // unreachable from the composer.
  if (command !== stock.name) {
    const taken = effectiveBuiltinNames(builtinTemplates, source, stock.name)
      .concat(normalizeTemplates(customTemplates, 'Custom').map(item => item.name.toLowerCase()));
    if (taken.includes(command)) {
      return { valid: false, error: `%${command} is already used by another template.`, overrides: source };
    }
  }

  const label = String(draft?.label || '').trim() || stock.label;
  const override = { name: command, label, fields, template };
  return {
    valid: true,
    error: '',
    override,
    overrides: { ...source, [stock.name]: override },
  };
}

/** Remove a built-in from the composer without discarding its stock definition. */
export function hideBuiltinTemplate(overrides = {}, name) {
  const key = String(name || '');
  if (!key) return normalizeOverrideMap(overrides);
  return { ...normalizeOverrideMap(overrides), [key]: { hidden: true } };
}

export function resetBuiltinTemplateOverride(overrides = {}, name) {
  const next = { ...normalizeOverrideMap(overrides) };
  delete next[String(name || '')];
  return next;
}

/** Commands the built-ins currently answer to, excluding one being edited. */
function effectiveBuiltinNames(builtinTemplates, overrides, excludeStockName) {
  return normalizeBuiltinTemplates(builtinTemplates, overrides)
    .filter(template => template.key !== excludeStockName && !template.hidden)
    .map(template => template.name.toLowerCase());
}

function renderGroup(title, templates, source, editingKey = null) {
  if (!templates.length) return '';
  return `
    <section class="template-group" aria-label="${escapeAttr(title)}">
      <div class="template-group-heading"><span>${escapeHtml(title)}</span><span>${templates.length}</span></div>
      ${templates.map(template => {
        // Built-ins key on the stock name so a renamed command keeps its
        // identity in storage and in every data-attribute below.
        const entryKey = source === 'builtin' ? `builtin:${template.key}` : `custom:${template.storageIndex}`;
        return renderEntry(template, entryKey, entryKey === editingKey);
      }).join('')}
    </section>
  `;
}

function renderEntry(template, editKey, editing = false) {
  const usage = getTemplateUsage(template);
  const fields = template.fields.length ? template.fields : ['input'];
  const builtin = editKey.startsWith('builtin:');
  const customIndex = builtin ? null : Number(editKey.slice('custom:'.length));
  const stockName = builtin ? template.key : template.name;
  return `
    <details class="template-entry${editing ? ' is-editing' : ''}${template.hidden ? ' is-hidden-template' : ''}" data-template-name="${escapeAttr(template.name)}"${editing ? ' open' : ''}>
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
          ${template.hidden ? '<span class="is-danger">Removed</span>' : ''}
          ${template.overridden ? '<span class="is-customized">Customized</span>' : ''}
          ${fields.map(field => `<span>${escapeHtml(field)}</span>`).join('')}
        </div>
        ${template.hidden
          ? `<div class="inline-entry-actions">
              <button class="inline-action" type="button" data-template-restore="${escapeAttr(stockName)}">Restore this template</button>
            </div>
            <div class="template-prompt-preview">
              <span>Removed from the composer — %${escapeHtml(template.name)} will not expand.</span>
            </div>`
          : editing
            ? renderTemplateEditor(template, editKey, builtin)
            : `<div class="inline-entry-actions">
                <button class="inline-action" type="button" data-template-edit="${escapeAttr(editKey)}">Edit template</button>
                ${builtin
                  ? `${template.overridden ? `<button class="inline-action" type="button" data-template-reset="${escapeAttr(stockName)}">Reset to default</button>` : ''}
                     <button class="inline-action is-danger" type="button" data-template-hide="${escapeAttr(stockName)}" aria-label="Remove ${escapeAttr(template.name)} template">Delete</button>`
                  : `<button class="inline-action is-danger" type="button" data-template-delete="${customIndex}" aria-label="Delete ${escapeAttr(template.name)} template">Delete</button>`}
              </div>
              <div class="template-prompt-preview">
                <span>Full prompt</span>
                <pre>${escapeHtml(template.template)}</pre>
              </div>`}
      </div>
    </details>
  `;
}

function renderTemplateEditor(template, editKey, builtin) {
  return `
    <form class="inline-editor template-inline-editor" data-template-edit-form="${escapeAttr(editKey)}">
      <div class="inline-editor-heading"><strong>Edit ${builtin ? 'built-in' : 'custom'} template</strong><span>Changes apply to the next command.</span></div>
      <label>Command<input name="name" value="${escapeAttr(template.name)}" autocomplete="off" required><small>Typed as %command in the composer.</small></label>
      <label>Display name<input name="label" value="${escapeAttr(template.label)}" autocomplete="off"></label>
      <label>Fields<input name="fields" value="${escapeAttr(template.fields.join(', '))}" autocomplete="off" required><small>Comma-separated; every field needs a matching {placeholder}.${builtin ? ' Changing these drops this built-in’s shorthand and field aliases.' : ''}</small></label>
      <label>Full prompt<textarea name="template" rows="5" required>${escapeHtml(template.template)}</textarea></label>
      <div class="inline-editor-actions">
        <button class="btn btn-primary btn-sm" type="submit">Save changes</button>
        <button class="btn btn-secondary btn-sm" type="button" data-template-edit-cancel>Cancel</button>
      </div>
    </form>
  `;
}

/**
 * Resolve built-ins for display. `key` is the stock name — the stable identity
 * the override map and every data-attribute are keyed on — while `name` is the
 * command the composer actually answers to after a rename.
 */
function normalizeBuiltinTemplates(templates, overrides) {
  const source = normalizeOverrideMap(overrides);
  return normalizeTemplates(templates, 'Built-in').map(template => {
    const stock = { ...template, key: template.name, overridden: false, hidden: false };
    const override = source[template.name];
    if (!override || typeof override !== 'object') return stock;
    if (override.hidden === true) return { ...stock, hidden: true };

    const fields = Array.isArray(override.fields)
      ? override.fields.map(field => String(field || '').trim()).filter(Boolean)
      : template.fields;
    const prompt = typeof override.template === 'string' ? override.template.trim() : '';
    // Mirrors applyBuiltinOverrides: an override the runtime would reject must
    // not be shown as active, or the catalog would advertise a prompt that
    // never expands.
    if (!fields.length
      || new Set(fields.map(field => field.toLowerCase())).size !== fields.length
      || !prompt
      || fields.some(field => !prompt.includes(`{${field}}`))) {
      return stock;
    }

    const renamed = typeof override.name === 'string' ? override.name.trim().toLowerCase() : '';
    const shadows = renamed !== template.name
      && normalizeTemplates(templates, 'Built-in').some(item => item.name === renamed);
    return {
      ...stock,
      name: !shadows && /^[a-z][a-z0-9-]*$/.test(renamed) ? renamed : template.name,
      label: typeof override.label === 'string' && override.label.trim() ? override.label.trim() : template.label,
      fields,
      template: prompt,
      usage: '',
      overridden: true,
    };
  });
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

function normalizeOverrideMap(overrides) {
  return overrides && typeof overrides === 'object' && !Array.isArray(overrides) ? { ...overrides } : {};
}

function normalizeEditingKey(value) {
  if (Number.isInteger(value)) return `custom:${value}`;
  return typeof value === 'string' ? value : null;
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
