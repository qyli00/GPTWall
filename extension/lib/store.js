/**
 * GPTWall Store
 * Lightweight reactive state management — replaces React useState/useRef.
 * Prevents memory leaks by using a single state object with explicit cleanup.
 */

const listeners = new Map();
let state = createInitialState();

function createInitialState() {
  return {
    // Dataset
    prompts: [],

    // Current view: 'list' | 'local' | 'preview'
    view: 'list',

    // Annotation state
    currentPrompt: null,
    posExamples: [],
    negExamples: [],

    // Policy building
    suggestions: [],
    currentTransform: null,
    method: 'anonymize',
    paramValue: '',
    context: [],
    policyNote: '',
    editingRecordId: null,

    // Workspace UI
    sidebarCollapsed: false,
    datasetName: '',
    importStatus: null,

    // Saved policies
    records: [],

    // Session ID
    uuid: crypto.randomUUID(),
  };
}

export function getState() {
  return state;
}

export function setState(updates) {
  const prev = { ...state };
  Object.assign(state, updates);

  // Notify listeners for changed keys
  for (const key of Object.keys(updates)) {
    const keyListeners = listeners.get(key);
    if (keyListeners) {
      for (const fn of keyListeners) {
        fn(state[key], prev[key]);
      }
    }
  }

  // Notify wildcard listeners
  const wildcardListeners = listeners.get('*');
  if (wildcardListeners) {
    for (const fn of wildcardListeners) {
      fn(state, prev);
    }
  }
}

/** Subscribe to state changes. Returns an unsubscribe function. */
export function subscribe(key, fn) {
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(fn);
  return () => listeners.get(key).delete(fn);
}

/** Reset all state and remove all listeners. */
export function reset() {
  listeners.clear();
  state = createInitialState();
}

/** Load dataset into state. */
export function loadDataset(data, options = {}) {
  const prompts = normalizeDataset(data);
  setState({
    prompts,
    datasetName: options.name || state.datasetName || 'Imported dataset',
    view: 'list',
    currentPrompt: null,
    importStatus: null,
    posExamples: [],
    negExamples: [],
    suggestions: [],
    currentTransform: null,
    method: 'anonymize',
    paramValue: '',
    context: [],
    policyNote: '',
    editingRecordId: null,
  });
  return prompts;
}

/** Add a policy record. */
export function addRecord(record) {
  setState({ records: [normalizeRecord(record), ...state.records] });
  syncRecordsToStorage();
}

/** Update an existing policy without removing it during edit mode. */
export function updateRecord(id, updates) {
  setState({
    records: state.records.map(record =>
      record.id === id ? normalizeRecord({ ...record, ...updates, id }) : record
    ),
  });
  syncRecordsToStorage();
}

/** Remove a policy record. */
export function removeRecord(id) {
  setState({ records: state.records.filter(r => r.id !== id) });
  syncRecordsToStorage();
}

/** Toggle a record's done status. */
export function toggleRecord(id, done) {
  setState({
    records: state.records.map(r => r.id === id ? { ...r, done } : r),
  });
  syncRecordsToStorage();
}

/** Sync records to chrome.storage.local so the content script can access them. */
function syncRecordsToStorage() {
  if (typeof chrome !== 'undefined' && chrome.storage) {
    chrome.storage.local.set({ records: state.records });
  }
}

/** Load records from chrome.storage.local (for restoring state on dashboard open). */
export function loadRecordsFromStorage() {
  if (typeof chrome !== 'undefined' && chrome.storage) {
    chrome.storage.local.get('records', (result) => {
      if (Array.isArray(result.records) && result.records.length > 0) {
        setState({ records: result.records.map(normalizeRecord) });
      }
    });
  }
}

/** Normalize arbitrary JSON input into the shape every component expects. */
export function normalizeDataset(data) {
  const rows = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray(data.prompts)
      ? data.prompts
      : null;
  if (!rows) {
    throw new TypeError('Dataset must be a JSON array or an object with a prompts array.');
  }

  const usedIds = new Set();
  return rows.map((item, index) => {
    const source = item && typeof item === 'object' && !Array.isArray(item) ? item : { prompt: item };
    const baseId = String(source.id || `prompt-${index + 1}`);
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);

    const graph = normalizeGraph(source.graph);
    return {
      ...source,
      id,
      title: String(source.title || `Prompt ${index + 1}`),
      prompt: String(source.prompt ?? source.text ?? ''),
      user: String(source.user || 'Unknown'),
      context: String(source.context || ''),
      timestamp: String(source.timestamp || ''),
      graph,
    };
  });
}

function normalizeGraph(graph) {
  const nodes = Array.isArray(graph?.nodes)
    ? graph.nodes
      .map(node => typeof node === 'string' ? { id: node, type: 'entity' } : node)
      .filter(node => node && node.id != null)
      .map(node => ({ ...node, id: String(node.id), type: String(node.type || 'entity') }))
    : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  return { nodes, edges };
}

function normalizeRecord(record) {
  return {
    ...record,
    id: Number(record?.id) || Date.now(),
    fields: Array.isArray(record?.fields) ? record.fields : [],
    method: record?.method || 'anonymize',
    param: record?.param ?? '',
    context: Array.isArray(record?.context) ? record.context : [],
    note: String(record?.note || ''),
    done: record?.done !== false,
    examples: {
      pos: Array.isArray(record?.examples?.pos) ? record.examples.pos : [],
      neg: Array.isArray(record?.examples?.neg) ? record.examples.neg : [],
    },
  };
}
