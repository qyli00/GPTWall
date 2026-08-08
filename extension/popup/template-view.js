/** Pure template-catalog rendering for the popup. */

export function renderTemplateCatalog(builtinTemplates = [], customTemplates = []) {
  const builtins = normalizeTemplates(builtinTemplates, 'Built-in');
  const customs = normalizeTemplates(customTemplates, 'Custom');
  return [
    renderGroup('Built-in templates', builtins),
    customs.length ? renderGroup('Your templates', customs, true) : '',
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

function renderGroup(title, templates, custom = false) {
  if (!templates.length) return '';
  return `
    <section class="template-group" aria-label="${escapeAttr(title)}">
      <div class="template-group-heading"><span>${escapeHtml(title)}</span><span>${templates.length}</span></div>
      ${templates.map(template => renderEntry(template, custom ? template.storageIndex : null)).join('')}
    </section>
  `;
}

function renderEntry(template, customIndex) {
  const usage = getTemplateUsage(template);
  const fields = template.fields.length ? template.fields : ['input'];
  return `
    <details class="template-entry" data-template-name="${escapeAttr(template.name)}">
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
        ${customIndex == null ? '' : `<button class="template-delete" data-template-delete="${customIndex}" aria-label="Delete ${escapeAttr(template.name)} template">Delete custom template</button>`}
      </div>
    </details>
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

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
