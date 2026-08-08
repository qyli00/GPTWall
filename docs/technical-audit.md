# GPTWall technical audit

Audit date: 2026-08-07  
Baseline snapshot: `088d69f chore: snapshot browser extension rewrite`

## Outcome

The previous extension was usable as a prototype but was not robust enough for reliable policy authoring or WebLLM-backed extraction. The main problems were policy semantics that diverged between the dashboard and content script, an obsolete WebLLM loading design, and interaction paths that could silently discard user work. The current revision addresses those defects and adds regression coverage around the pure logic.

## Findings addressed

| Area | Previous behavior | Correction |
|---|---|---|
| Policy refinement | Supplying a current policy made `snowball()` return no suggestions. | Refinement preserves candidates and ranks the closest scope first. |
| Policy semantics | Fine-grained graph types did not match broad content-script NER types; context and negative examples were ignored at send time. | Shared normalization concepts, type aliases, semantic context checks, and explicit value exceptions are enforced. |
| Exact examples | A selected value was protected only if NER happened to rediscover it. | Explicit policy values are added independently of extraction and highlighted from the prompt source even when absent from its graph. |
| Authoring safety | Editing removed the existing policy before the replacement was saved. | Editing is non-destructive and updates the record in place. |
| Preview | Coverage showed matches but not the actual transformed output. | Before/after text and concrete replacements are rendered deterministically. |
| Navigation | The fixed studio and floating chat toolbar could not be minimized. | Both surfaces have persisted collapse/minimize controls; the toolbar also has bounded dragging. |
| Imports | Invalid rows could crash later code; duplicate IDs/titles were ambiguous; extraction was sequential with no cancellation. | Input is normalized, array and `{ prompts: [...] }` inputs are accepted, IDs are stable and unique, selection uses IDs, and bounded extraction exposes progress/cancellation. |
| SPA interception | Recreated send buttons were not always re-hooked, and a new chat's generated canonical URL could erase recovery mappings before its first response. | Input, button, and form references are reconnected; an armed new-to-canonical route transition preserves mappings while real conversation switches reset them. |
| Replacement recovery | Two originals could receive the same replacement and overwrite the reverse map. | Replacements are collision-safe and longest-first. |
| Numeric transformations | Formatted values such as `$10,000` were parsed as `10`. | Currency, grouping, decimal precision, signs, and suffix text are preserved. |
| Template UI | Preset buttons used a selector that did not exist; malformed multi-field templates could be sent raw. | Selectors agree, fields are validated, and invalid expansion blocks sending with an error. |
| Markup safety | Imported/custom labels, saved policy contexts, and some entity annotation paths could become HTML. | Dashboard values are escaped and NER annotation is constructed from non-overlapping source offsets. |
| API credentials | API keys were stored persistently in `chrome.storage.local`. | Keys are held in `chrome.storage.session` and are cleared on browser restart. |
| External model networking | Content-script fetches inherited chat-site CORS behavior, while CSP allowed only a few fixed hosts. | All requests use a permission-checked service-worker broker; CSP accepts HTTP(S) only after Chrome host permission is granted. |
| Exact-value preview | Selected values absent from an extracted graph appeared to have zero coverage even though live protection matched them. | Coverage and preview now resolve explicit values against raw prompt text. |
| Dataset replacement | A new dataset retained examples, candidates, and edit state from the prior dataset. | Dataset-scoped authoring state resets while saved policies and workspace preferences remain. |
| Concurrent imports | Overlapping imports shared one mutable global job and could throw or overwrite newer data. | A job-local importer cancels/supersedes older work and only lets the current job commit results. |
| Composer review | Every transformation required a second send, but sensitive spans and policy precedence were invisible and one replacement applied to all occurrences. | Debounced live linting highlights matches; risk gates pause only material decisions; each occurrence is editable; Allow once/always and a conflict inspector retain both identical and nested competing policies. |

## WebLLM assessment

### Previous implementation

The prior setup was not good enough for a production-like extension:

- It referenced `Qwen2.5-3B-Instruct-q4f16_1-MLC`, which is not present in the bundled WebLLM 0.2.84 prebuilt model configuration.
- It loaded runtime code from a remote ESM CDN, which is incompatible with the intended self-contained Manifest V3 extension packaging and content-security posture.
- The popup and dashboard each owned process-local engine state. Closing the popup destroyed its client context, while the saved “loaded” flag did not prove that a usable engine existed.
- The selected backend was not consistently used by chat-site interception.
- Large source text had no chunking, hallucinated entity strings were not verified against the source, and failures did not fall back per chunk.

### Current implementation

- WebLLM 0.2.84 is pinned and bundled locally with esbuild.
- Supported Llama 3.2 1B and 3B model IDs are drawn from that runtime's prebuilt configuration.
- The official extension-service-worker handler owns model inference; UI/content clients reconnect through the extension worker.
- Loading requires explicit confirmation, exposes progress/error state, and reconnects to cached assets on demand.
- Extraction uses concise JSON-only instructions, chunks long text, rejects entity IDs absent from the source, merges results, and falls back to local NER per failed chunk.
- The chat interceptor lazily honors the configured extraction backend and falls back visibly if it is unavailable.

The bundle, manifest references, and JavaScript syntax are verified automatically. A genuine model download and completion were **not** executed in this environment because no controllable Chrome runtime was available. WebGPU/device compatibility therefore remains a required manual smoke test.

## Policy-authoring design

The revised studio follows the paper's strongest interaction pattern: examples lead to an inspectable rule, and the rule leads to predicted outcomes. It makes these layers explicit:

1. **Examples** — users select a meaningful span and label it Protect or Allow.
2. **Rule scope** — the system offers selected-value, exact-type, and related-type candidates instead of silently choosing a generalization.
3. **Outcome** — each candidate reports coverage and opens a real before/after preview where false positives and negatives can feed another refinement round.

Context choices are based on co-occurring semantic information types rather than dataset labels alone. Saved policies also expose an explanation, activation state, and an author rationale.

### Strong next options

These are the highest-value follow-ups rather than blockers for this revision:

1. **Guided personal-data inventory** — start with “What is this?”, “Who is it about?”, “Where may it go?”, and “What should happen?” before asking for graph/type terminology.
2. **Active-learning review queue** — rank uncertain or policy-disagreement examples so a user annotates the few cases that most change precision and recall.
3. **Policy priority controls** — complement the composer conflict inspector with drag-to-reorder, an explicit priority number, and activation-time conflict simulation in the studio.
4. **Policy history and provenance** — retain versions, author decisions, dataset/model versions, and before/after coverage deltas.
5. **Data-subject facets** — distinguish “my email” from a coworker's or a public contact's email using ownership, audience, purpose, and source facets.
6. **Accessibility and user study** — keyboard-test selection/actions, run screen-reader checks, then compare completion time and error rate against the paper's workflow.

## Remaining limitations

- Built-in NER is heuristic and will have domain- and language-dependent false positives and negatives.
- LLM-generated semantic labels can vary across models even when entity values are source-grounded.
- Supported chat sites can change their DOM, requiring selector maintenance and a site-by-site Chrome smoke test.
- Reverse substitution in model responses is best-effort; an AI model may alter or split a synthetic token.
- Span-level highlighting depends on the CSS Custom Highlight API. The textarea fallback marks the composer rather than individual character ranges.
- Always-allow exceptions are exact values stored in extension-local storage; users should remove exceptions that are no longer appropriate.
- The included privacy primitives do not constitute an end-to-end differential-privacy guarantee without an adjacency definition, privacy-budget accounting, and composition analysis.
- External-server mode sends the extraction text to the configured endpoint; only built-in NER and WebLLM are fully on-device.

## Verification

Run:

```bash
npm run check
```

This executes Node regression tests and checks required extension/WebLLM runtime assets. Before release, also load `extension/` unpacked in Chrome 124+ and test model preparation, one dataset extraction, policy activation, template expansion, minimization, and send/response recovery on each supported chat site.
