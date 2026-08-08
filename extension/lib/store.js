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
    method: '',
    paramValue: '',
    mode: 'whitelist',
    context: [],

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
export function loadDataset(data) {
  setState({ prompts: data, view: 'list', currentPrompt: null });
}

/** Add a policy record. */
export function addRecord(record) {
  setState({ records: [record, ...state.records] });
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
      if (result.records && result.records.length > 0) {
        setState({ records: result.records });
      }
    });
  }
}
