# GPTWall

GPTWall is a Manifest V3 Chrome extension that helps people identify and transform personal information before a prompt is sent to an AI service. It extends the programming-by-example workflow from the [GPTWall paper](https://www.haojianj.in/resource/pdf/GPTWall.pdf) with a full policy studio, live coverage previews, prompt templates, multiple extraction backends, and protection on supported chat sites.

## What it does

- Imports prompt datasets with or without pre-extracted entity graphs.
- Detects privacy-relevant information with built-in heuristics, an on-device WebLLM model, or an OpenAI-compatible server.
- Lets an author mark examples as **Protect** or **Allow** directly in prompt text.
- Synthesizes explainable policies at three scopes: selected values, exact semantic types, and related types.
- Adds context rules based on co-occurring semantic information types.
- Shows stable before/after previews and coverage counts before activation.
- Applies replace, noise, mask, generalize, or anonymize transformations on ChatGPT, Claude, and Gemini.
- Highlights policy matches while a prompt is being written and explains why each rule applies.
- Interrupts sending only for new, uncertain, conflicting, or lossy privacy decisions.
- Expands reusable `%commands`, including a robust `%rewrite` shortcut.

The built-in detector and WebLLM operate locally. Selecting an external API server sends extraction requests to that configured server.

## Install

The checked-in `extension/vendor/` directory contains the browser-compatible WebLLM bundle, so the extension can be loaded directly:

1. Open `chrome://extensions/` in Chrome 124 or newer.
2. Enable **Developer mode**.
3. Select **Load unpacked** and choose the `extension/` directory.
4. Pin GPTWall, open its popup, and choose a backend.

WebLLM additionally requires working WebGPU support. Its model files are downloaded only after confirmation and are cached by the browser.

## Backends

| Backend | Setup | Extraction quality | Data path |
|---|---|---|---|
| **Built-in detection** | None | Fast regex and name/location heuristics | On device |
| **WebLLM** | Confirm a model download | Fine-grained semantic extraction | On device |
| **OpenAI-compatible server** | Server URL, model, optional key | Depends on selected model | Configured server |

The bundled WebLLM choices are:

- `Llama-3.2-1B-Instruct-q4f16_1-MLC` — recommended, approximately 879 MB runtime VRAM.
- `Llama-3.2-3B-Instruct-q4f16_1-MLC` — better semantic labels, approximately 2.3 GB runtime VRAM.

The WebLLM engine runs behind the extension service worker. Popup and dashboard pages reconnect to it instead of each creating an unrelated model instance. A browser may still suspend a Manifest V3 service worker; GPTWall reconnects and reloads cached model assets on demand.

For an external server, GPTWall requests the narrow host permission when the user tests or saves the URL. Requests are executed by a permission-checked extension service-worker broker, not from a chat site's content-script network context. API keys are retained only in `chrome.storage.session` and must be entered again after a browser restart.

## Policy authoring workflow

1. **Choose examples** — import a JSON dataset, search it, and open a prompt.
2. **Teach the policy** — select text and mark it **Protect** or **Allow**.
3. **Choose scope** — compare an exact-value rule with semantic-type generalizations and their coverage.
4. **Add context** — optionally restrict the rule to prompts containing another information type.
5. **Choose a method** — configure replacement text, mask character, or numeric noise.
6. **Test coverage** — inspect actual before/after output and correct false positives or negatives.
7. **Activate** — save the policy; editing updates it in place without deleting the prior version first.

The policy studio can be collapsed to a narrow rail. The floating chat-site toolbar can also be minimized, moved, and restored.

## Composer privacy review

On a supported chat site, GPTWall runs a fast local lint pass as the user types. Sensitive spans are highlighted without rewriting the host site's composer DOM. The warning badge opens an explanation for every match, including its detection confidence, the policy and rationale that matched, and any competing policies.

The first active policy in the saved-policy list wins when policies target the same span. The conflict inspector names the winner and the rules it supersedes. Sending pauses only when a decision involves:

- information not yet reviewed in the current conversation;
- a low-confidence detection;
- a policy conflict; or
- a lossy transformation such as masking, noise, or generalization.

The final review shows the exact outgoing message. Each occurrence has its own editable replacement, so changing one instance does not rewrite the policy. **Allow once** leaves only that occurrence unchanged for the current draft. **Always allow this value** creates an exact persistent exception; those exceptions can be removed from the toolbar's replacements panel.

For established reversible decisions, GPTWall applies the existing mapping and sends without another interruption. Choosing **Edit protected draft** writes the preview back into the composer for final manual changes; choosing **Send protected** sends it immediately.

## Prompt templates

Type `%` in a supported chat input to browse commands. Template expansion happens before privacy-policy processing, so sensitive information introduced through a template is still reviewed.

The popup lists every built-in and custom template separately. Expand an entry to inspect its usage, fields, and complete prompt or edit it in place. Built-in command names and fields stay fixed so their typing syntax remains predictable, while their display labels and full prompts can be customized and reset to defaults.

The popup is organized into **Settings**, **Templates**, and **Policies** views. The Policies view lists all authored rules, provides an active-only filter, shows rule details, and can activate, pause, or edit a policy without opening the dashboard. Its inline editor covers protected types and exact values, exclusions, contexts, transformation settings, and rationale.

`%rewrite` supports both a zero-syntax shortcut and named optional parameters:

```text
%rewrite This paragraph needs work.

%rewrite [Requirement] natural and concise
[Text] This paragraph needs work.
```

The optional requirement defaults to `natural, concise, and clear`. Field names are case-insensitive, may appear in either order, and accept these aliases:

- Requirement: `[Requirement]`, `[Requirements]`, `[Style]`, or `[Instruction]`
- Text: `[Text]`, `[Input]`, or `[Content]`

Missing required fields and duplicate field markers stop the send action and show a useful error rather than leaking the raw template syntax.

Square brackets inside values are preserved. If a value must contain text identical to a field marker, wrap it in doubled brackets: `[[Text]]` becomes the literal `[Text]` instead of starting a new field.

Other built-ins include `%polish`, `%reply`, `%reply2`, `%tldr`, `%fix`, `%explain`, `%translate`, `%compare`, `%formal`, `%casual`, and `%draft`. Custom commands can be created in the popup with comma-separated field names and matching `{Field}` placeholders.

## Dataset format

The import accepts either an array of prompts or an object with a `prompts` array. Each row is normalized and receives a stable unique ID.

```json
{ "prompts": [{ "id": "example", "prompt": "Text to annotate" }] }
```

```json
{
  "id": "unique-id",
  "title": "Prompt title",
  "prompt": "The full prompt text",
  "context": "Optional use-case category",
  "graph": {
    "nodes": [
      { "id": "Alice Chen", "type": "personal_name" },
      { "id": "2024", "type": "employment_start_year" }
    ],
    "edges": []
  }
}
```

`graph` is optional. Missing graphs are extracted with the selected backend. Large imports use bounded concurrency, progress reporting, cancellation, and per-row fallback to the built-in detector if model extraction fails.

## Transformation behavior

| Method | Result |
|---|---|
| **Replace** | Uses author-provided synthetic text, or a typed placeholder. |
| **Noisify** | Perturbs numbers while preserving currency, grouping, decimals, and suffixes; text becomes a similar typed placeholder. |
| **Mask** | Replaces letters and numbers while retaining punctuation and basic shape. |
| **Generalize** | Converts values to a broader label such as `[Approximate date]` or `[General area]`. |
| **Anonymize** | Uses stable typed aliases such as `[Person 1]`. |

Replacements are generated longest-first, avoid collisions, and are mapped back in model responses where practical. The chat toolbar shows exactly what was replaced and can clear conversation mappings.

### Privacy claim boundary

The code contains Laplace-noise and exponential-sampling primitives inspired by the paper, but GPTWall does **not** currently implement an end-to-end differential-privacy accounting system. There is no declared neighboring-dataset model, global privacy budget, or composition accounting across prompts. Do not describe every transformation as providing a formal differential-privacy guarantee.

## Architecture

```text
extension/
├── app/                 Policy authoring dashboard
├── content/             Chat-site interception, toolbar, and templates
├── lib/                 Extraction, policy, storage, and model logic
├── popup/               Backend and template settings
├── sample/              Bundled example dataset
├── vendor/              Generated WebLLM runtime bundle
├── background.js        Extension lifecycle and WebLLM worker entry
└── manifest.json        Manifest V3 configuration
scripts/                 WebLLM build and extension checks
tests/                   Node regression tests
```

## Development

```bash
npm install
npm run build:webllm
npm run check
```

Run `npm run build:webllm` after changing the WebLLM dependency or either entry file in `scripts/`. Reload the unpacked extension after changing extension code.

Automated checks cover policy synthesis/refinement, malformed policy data, stable import IDs, non-destructive editing, numeric formatting, NER output safety, template parsing, per-occurrence protection plans, risk gates, exact exceptions, and conflict precedence. A real-Chrome smoke test is still required to validate composer integration, WebGPU compatibility, and model download/inference on each target GPU/browser combination.

## Technical review

See [docs/technical-audit.md](docs/technical-audit.md) for the bugs found in the previous implementation, the implemented corrections, and remaining limitations.

## Citation

This project builds on:

> Qingyun Li et al. “Governing Open Vocabulary Data Leaks Using an Edge LLM Through Programming by Example.” 2024. DOI: [10.1145/3699760](https://doi.org/10.1145/3699760).

## License

See the repository for license information.
