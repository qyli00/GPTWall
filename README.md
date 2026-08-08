# GPTWall

A lightweight Chrome extension that acts as a **privacy-preserving firewall** for LLM prompts. Define policies to identify and protect sensitive information in text data before it reaches AI models.

## What It Does

GPTWall lets you:

- **Load prompt datasets** with or without pre-extracted entity graphs
- **Auto-detect entities** via built-in NER, in-browser LLM (WebLLM), or a local LLM server
- **Annotate text** by marking snippets as sensitive (block) or non-sensitive (allow)
- **Auto-generate privacy policies** via a snowball learning algorithm that generalizes from your annotations
- **Apply transformations** — replace, noisify, mask, fuzzy, or anonymize sensitive entities
- **Preview affected data** to see exactly which text snippets a policy will transform
- **Export policies** as JSON for integration with downstream privacy pipelines

All processing can happen **entirely locally** — no data needs to leave the device.

## Architecture

```
extension/
├── manifest.json              # Chrome Extension Manifest V3
├── background.js              # Service worker (lifecycle events)
├── content/                   # Content scripts (injected into LLM chat sites)
│   ├── content.js             # Input interception, privacy replacement, response recovery
│   └── templates.js           # Slash command prompt templates (%polish, %reply, etc.)
├── popup/                     # Extension popup (settings, templates, quick launch)
│   ├── popup.html
│   ├── popup.css
│   └── popup.js
├── app/                       # Full-page dashboard UI
│   ├── app.html               # Entry point (opens in new tab)
│   ├── app.css                # All styles (single file, no framework)
│   ├── app.js                 # App bootstrap + view router
│   └── components/            # Modular UI components
│       ├── prompt-table.js    # Paginated, searchable prompt list
│       ├── text-annotator.js  # Text annotation view
│       ├── preview-table.js   # Preview of policy-affected snippets
│       └── sidebar.js         # Policy manager + suggestion builder
├── lib/                       # Core logic (no UI dependencies)
│   ├── backend.js             # Backend orchestrator (routes NER / WebLLM / LLM server)
│   ├── ner.js                 # Built-in regex/heuristic entity detection
│   ├── webllm.js              # In-browser LLM via WebLLM (Qwen2.5-3B, optional)
│   ├── llm-client.js          # Generic OpenAI-compatible API client
│   ├── privacy-engine.js      # Snowball algorithm, differential privacy, watermarking
│   └── store.js               # Lightweight reactive state management
├── icons/                     # Extension icons (SVG)
└── sample/                    # Bundled sample dataset
    └── eval_dataset.json
```

## Backend Options

GPTWall supports three backends — choose based on your needs:

| Backend | Setup | Entity Detection | Rewriting | Privacy |
|---------|-------|-----------------|-----------|---------|
| **Built-in NER** (default) | Zero config | Regex/heuristic PII detection | Mask & anonymize only | Fully local |
| **In-Browser LLM** (WebLLM) | One-click model download (~2GB) | Full KG extraction | All methods | Fully local |
| **Local LLM Server** | Run Ollama/LM Studio | Full KG extraction | All methods | Fully local |

### Built-in NER (Default)

Works immediately with no setup. Detects common PII patterns:
- Person names, emails, phone numbers, SSNs
- Dates, monetary values, percentages
- URLs, IP addresses, organizations, locations

Limited to `mask` and `anonymize` transformations (no LLM-powered rewrites).

### In-Browser LLM (WebLLM)

Runs **Qwen2.5-3B** directly in the browser via WebGPU — no server needed. The model is only downloaded when you explicitly opt in (~2GB one-time download, cached afterward).

Enables all features: full knowledge graph extraction, spoof/noisify/flip/replace, text rewriting, and consistency checking.

**Requirements:** Chrome 113+ with WebGPU support and a GPU with 4GB+ VRAM.

### Local LLM Server

Connect to any **OpenAI-compatible** API server running on your machine:

| Server | Default URL | Install |
|--------|------------|---------|
| **Ollama** | `http://localhost:11434` | `brew install ollama && ollama run qwen2.5:3b` |
| **LM Studio** | `http://localhost:1234` | Download from lmstudio.ai |
| **vLLM** | `http://localhost:8000` | `pip install vllm` |
| **LocalAI** | `http://localhost:8080` | See localai.io |
| **OpenAI API** | `https://api.openai.com` | Requires API key |

Any model works. Recommended: `qwen2.5:3b`, `phi3`, `llama3`, `gemma2`.

## Installation

1. Clone or download this repository
2. Open Chrome and navigate to `chrome://extensions/`
3. Enable **Developer mode** (toggle in the top-right corner)
4. Click **Load unpacked** and select the `extension/` folder
5. The GPTWall icon will appear in your extensions toolbar

## Usage

### Setting Up

1. Click the GPTWall extension icon in the toolbar
2. Choose a backend:
   - **Built-in NER** — ready to go, no setup needed
   - **In-Browser LLM** — click "Download Model" to install Qwen2.5-3B (~2GB)
   - **Local LLM Server** — enter your server URL and model name
3. Click **Save Settings**
4. Click **Open GPTWall Dashboard** to launch the full interface

### Auto-Protect on LLM Sites

GPTWall automatically activates on supported chat sites:

- **ChatGPT** (chatgpt.com)
- **Claude** (claude.ai)
- **Gemini** (gemini.google.com)

When you type in the chat input:
1. GPTWall detects sensitive entities (names, emails, SSNs, etc.)
2. Before sending, it replaces them according to your saved policies
3. When the LLM responds, it recovers the original entities so you see real names

A floating toolbar in the bottom-left shows protection status and lets you:
- Toggle protection on/off
- View all active replacements (original → sent as)
- Clear mappings when starting a new conversation

### Prompt Templates (Slash Commands)

Type `%` in any supported chat site to use prompt templates:

**Single-field** — just `/command` followed by your content:
```
%polish Here is my rough draft of the quarterly report...
%reply Hey John, thanks for sending the Q3 numbers...
%tldr [paste long article here]
%fix function foo() { reutrn x + }
```

**Multi-field** — use `[Field]` markers to separate sections:
```
%reply2 [Email] Hey team, the deadline is moved to Friday...
[Draft] Thanks for letting me know, I'll adjust the schedule

%translate [Language] Spanish [Text] Please review the attached document

%compare [Text1] First version of the proposal
[Text2] Revised version with client feedback
```

**Built-in templates:**

| Command | Description | Fields |
|---------|-------------|--------|
| `%polish` | Rewrite to be natural and concise | input |
| `%rewrite` | Rewrite for clarity | input |
| `%reply` | Reply to an email | input |
| `%reply2` | Reply with your draft | Email, Draft |
| `%tldr` | Summarize key points | input |
| `%fix` | Fix code issues | input |
| `%explain` | Explain code step by step | input |
| `%translate` | Translate text | Language, Text |
| `%compare` | Compare two texts | Text1, Text2 |
| `%formal` | Make text formal | input |
| `%casual` | Make text casual | input |
| `%draft` | Polish a rough draft | input |

**Custom templates:** Add your own via the extension popup under "Prompt Templates". Define the command name, field names, and template text with `{field}` placeholders.

### Dashboard Workflow

1. **Load Data** — Click "Load Dataset" to import a JSON file, or let the bundled sample load automatically. Datasets without entity graphs are auto-annotated using your selected backend.

2. **Browse Prompts** — Scroll through the paginated table. Use the search bar to filter.

3. **Annotate** — Click a prompt row to enter the annotation view:
   - Select text and click **Sensitive** (red) to mark it as private
   - Select text and click **Non-sensitive** (green) to mark it as safe
   - The sidebar auto-generates policy suggestions via the snowball algorithm

4. **Configure Policy** — In the sidebar:
   - Choose a transformation method (replace, noisify, mask, fuzzy, anonymize)
   - Set parameters (replacement value, noise range, mask character)
   - Click a suggestion to preview affected snippets

5. **Generate Policy** — Click the checkmark to save

6. **Export** — Click the download button to export all policies as JSON

### Dataset Format

Input JSON should be an array of objects:

```json
{
  "id": "unique-id",
  "title": "Prompt Title",
  "prompt": "The full prompt text...",
  "user": "User Name",
  "context": "Use case category",
  "timestamp": "2024-01-15 10:30:00",
  "graph": {
    "nodes": [{ "id": "Entity Name", "type": "entity_type" }],
    "edges": [{ "source": "Entity1", "target": "Entity2", "label": "relationship" }]
  }
}
```

The `graph` field is optional — GPTWall will auto-extract entities using the configured backend if it's missing.

## Transformation Methods

| Method | Description | Requires LLM |
|--------|-------------|:---:|
| **Replace** | Substitute entities with a specified value | No |
| **Noisify** | Add noise to numbers, or replace text with similar words | Yes (for text) |
| **Mask** | Replace with mask characters (e.g., `***`) | No |
| **Fuzzy** | Replace with semantically opposite alternatives | Yes |
| **Anonymize** | Remove entities entirely | No |

Transformations use differential privacy mechanisms (Laplace noise, exponential mechanism) and deterministic watermarking for auditability.

## Privacy Guarantees

- **Differential Privacy** — Calibrated Laplace noise with configurable epsilon
- **Exponential Mechanism** — Text candidates selected with bounded sensitivity
- **Watermarking** — Deterministic seeded selection for audit trails
- **Local Processing** — All backends can run fully on-device

## Development

No build step required:

1. Edit files in `extension/`
2. Go to `chrome://extensions/`
3. Click the refresh icon on the GPTWall card
4. Reopen the dashboard tab

## Citation

If you use GPTWall in your research, please cite the following paper:

```bibtex
@article{li2024governing,
  title={Governing Open Vocabulary Data Leaks Using an Edge LLM Through Programming by Example},
  author={Li, Qingyun and others},
  year={2024}
}
```

> Qingyun Li et al. "Governing Open Vocabulary Data Leaks Using an Edge LLM Through Programming by Example."

## License

See repository for license information.
