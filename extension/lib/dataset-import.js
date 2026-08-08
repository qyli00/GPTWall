/** Race-safe dataset preparation with job-local extraction state. */

export function createDatasetImporter({ normalizeDataset, getSettings, extractGraph }) {
  let activeJob = null;
  let nextJobId = 0;

  async function prepare(raw, options = {}) {
    // Validate before superseding useful work with a malformed replacement.
    const data = normalizeDataset(raw);
    const pending = data.filter(entry => entry.graph.nodes.length === 0 && entry.prompt.trim());

    if (activeJob) {
      activeJob.cancelled = true;
      activeJob.superseded = true;
    }
    const job = {
      id: nextJobId += 1,
      fileName: options.fileName || 'Imported dataset',
      done: 0,
      total: pending.length,
      cancelled: false,
      superseded: false,
      status: 'extracting',
    };
    activeJob = job;
    options.onProgress?.(job);

    try {
      const settings = await getSettings();
      const concurrency = settings.backend === 'ner' ? 4 : 1;
      let cursor = 0;
      const workers = Array.from(
        { length: Math.min(concurrency, Math.max(1, pending.length)) },
        async () => {
          while (cursor < pending.length && !job.cancelled) {
            const index = cursor;
            cursor += 1;
            const graph = await extractGraph(pending[index].prompt);
            if (job.superseded) return;
            pending[index].graph = graph;
            job.done += 1;
            if (activeJob === job) options.onProgress?.(job);
          }
        },
      );
      await Promise.all(workers);

      if (activeJob !== job) return { status: 'superseded', data: null, job };
      activeJob = null;
      return { status: job.cancelled ? 'cancelled' : 'complete', data, job };
    } catch (error) {
      if (activeJob !== job) return { status: 'superseded', data: null, job };
      job.cancelled = true;
      activeJob = null;
      throw error;
    }
  }

  function cancel(job = activeJob) {
    if (job && activeJob === job) job.cancelled = true;
  }

  return {
    prepare,
    cancel,
    getActiveJob: () => activeJob,
  };
}
