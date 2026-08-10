/**
 * GPTWall Built-in NER Module
 * Lightweight regex/heuristic entity detection — zero config, no model download.
 * Detects common PII: names, emails, phones, dates, numbers, URLs, organizations.
 */

const ENTITY_PATTERNS = [
  {
    type: 'email',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g,
  },
  {
    type: 'phone',
    regex: /\b(?:\+?1[-.\s]?)?(?:\(?\d{3}\)?[-.\s]?)?\d{3}[-.\s]?\d{4}\b/g,
  },
  {
    type: 'credit_card',
    regex: /\b(?:\d[ -]*?){13,19}\b/g,
  },
  {
    type: 'api_key',
    regex: /\b(?:sk|pk)-[A-Za-z0-9_-]{16,}\b/g,
  },
  {
    type: 'url',
    regex: /\bhttps?:\/\/[^\s<>\"]+/gi,
  },
  {
    type: 'date',
    regex: /\b(?:\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{4}[-/]\d{1,2}[-/]\d{1,2})\b/g,
  },
  {
    type: 'year',
    regex: /\b(?:19|20)\d{2}\b/g,
  },
  {
    type: 'date',
    regex: /\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+\d{1,2}(?:,?\s+\d{4})?\b/gi,
  },
  {
    type: 'money',
    // Three shapes: a currency symbol, a bare amount qualified by an ISO code,
    // and a bare amount with a magnitude word. Anchoring on `$` alone missed
    // every non-USD figure, which then fell through to the generic `number`
    // pattern below — and `number` is a generic type word, so a `money` policy
    // never matched it and the amount was sent unredacted.
    regex: /(?:[$€£¥₹]\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion|thousand))?(?:\s?(?:USD|EUR|GBP|JPY|CHF|CAD|AUD|INR))?|\b\d[\d,]*(?:\.\d+)?\s?(?:million|billion|thousand)?\s?(?:USD|EUR|GBP|JPY|CHF|CAD|AUD|INR)|\b\d[\d,]*(?:\.\d+)?\s?(?:million|billion|thousand))\b/gi,
  },
  {
    type: 'number',
    regex: /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, // formatted numbers like 1,234,567
  },
  {
    type: 'percentage',
    regex: /\b\d+(?:\.\d+)?%\b/g,
  },
  {
    type: 'ssn',
    regex: /\b\d{3}-\d{2}-\d{4}\b/g,
  },
  {
    type: 'ip_address',
    regex: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g,
  },
  {
    type: 'postal_address',
    regex: /\b\d{1,6}\s+[A-Z][A-Za-z0-9.'-]*(?:\s+[A-Z][A-Za-z0-9.'-]*){0,4}\s+(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way)\.?\b/g,
  },
  {
    type: 'organization',
    regex: /\b[A-Z][A-Za-z&']+(?: [A-Z][A-Za-z&']+)* (?:Inc|Corp|LLC|Ltd|Co|Company|Foundation|Institute|University|Hospital|Association|Group|Partners|Holdings|Technologies|Solutions|Services|Enterprises|International)\b\.?/g,
  },
];

// Common first names for person detection (top ~200, case-insensitive matching)
const COMMON_FIRST_NAMES = new Set([
  'james','john','robert','michael','david','william','richard','joseph','thomas','charles',
  'christopher','daniel','matthew','anthony','mark','donald','steven','paul','andrew','joshua',
  'kenneth','kevin','brian','george','timothy','ronald','edward','jason','jeffrey','ryan',
  'jacob','gary','nicholas','eric','jonathan','stephen','larry','justin','scott','brandon',
  'benjamin','samuel','raymond','gregory','frank','alexander','patrick','jack','dennis','jerry',
  'tyler','aaron','jose','adam','nathan','henry','peter','zachary','douglas','harold',
  'mary','patricia','jennifer','linda','barbara','elizabeth','susan','jessica','sarah','karen',
  'lisa','nancy','betty','margaret','sandra','ashley','dorothy','kimberly','emily','donna',
  'michelle','carol','amanda','melissa','deborah','stephanie','rebecca','sharon','laura','cynthia',
  'kathleen','amy','angela','shirley','anna','brenda','pamela','emma','nicole','helen',
  'samantha','katherine','christine','debra','rachel','carolyn','janet','catherine','maria','heather',
  'diane','ruth','julie','olivia','joyce','virginia','victoria','kelly','lauren','christina',
  'joan','alice','bob','charlie','diana','eve','grace','hannah','iris','julia',
]);

// Title words that precede names
const TITLE_WORDS = new Set([
  'mr','mrs','ms','miss','dr','prof','professor','president','ceo','cto','cfo',
  'director','manager','officer','judge','senator','governor','mayor','captain',
  'sergeant','lieutenant','colonel','general','reverend','pastor','father','sister','brother',
]);

// Words that are commonly capitalized but aren't names
const NOT_NAMES = new Set([
  'the','a','an','and','or','but','in','on','at','to','for','of','with','by','from','is','are',
  'was','were','be','been','being','have','has','had','do','does','did','will','would','could',
  'should','may','might','shall','can','must','need','let','i','we','you','he','she','it','they',
  'me','us','him','her','them','my','our','your','his','its','their','this','that','these','those',
  'what','which','who','whom','whose','where','when','how','why','if','then','else','also','just',
  'only','very','still','already','even','now','here','there','all','each','every','both','few',
  'more','most','other','some','such','no','not','than','too','so','because','since','before',
  'after','while','during','about','into','through','between','under','above','below','over',
  'again','further','once','new','old','first','last','long','great','little','own','same',
  'big','high','small','large','next','early','young','important','public','good','right',
  'best','well','way','use','her','make','like','time','just','know','take','people','come',
  'think','say','help','get','go','made','find','back','many','set','see','much','may',
  'said','one','two','three','four','five','six','seven','eight','nine','ten','monday','tuesday',
  'wednesday','thursday','friday','saturday','sunday','january','february','march','april',
  'june','july','august','september','october','november','december','street','avenue','road',
  'city','state','country','however','therefore','although','though','yet','thus','hence',
  'instead','meanwhile','furthermore','moreover','nevertheless','regardless','otherwise',
  'according','based','using','including','following','given','note','example','please',
]);

// Words above that are also attested surnames. They must keep blocking the
// standalone-name and location heuristics, but must never block the surname
// position: rejecting "Young" there still emits the bare first name, so the
// prompt goes out half-redacted ("[Person_1] Young") while the review panel
// reports the name as protected. Erring toward a surname match over-redacts,
// which is the safe direction for an egress filter.
const SURNAME_CAPABLE = new Set([
  'young', 'long', 'little', 'small', 'best', 'good', 'great', 'back', 'way',
  'well', 'right', 'early', 'march', 'may', 'august',
]);

// Stop-list for the surname position only: the grammatical words that can
// never follow a first name as a surname.
const NOT_SURNAMES = new Set([...NOT_NAMES].filter(word => !SURNAME_CAPABLE.has(word)));

/**
 * Extract entities from text using regex patterns and heuristics.
 * Returns a graph object: { nodes: [{id, type}], edges: [] }
 */
export function extractEntities(text) {
  const entities = new Map(); // id -> type (dedup by text)

  // 1. Pattern-based extraction
  for (const { type, regex } of ENTITY_PATTERNS) {
    const localRegex = new RegExp(regex.source, regex.flags);
    let match;
    while ((match = localRegex.exec(text))) {
      const value = match[0].trim();
      if (value && !entities.has(value)) {
        entities.set(value, type);
      }
    }
  }

  // 2. Person name detection via heuristics
  const personNames = detectPersonNames(text);
  for (const name of personNames) {
    if (!entities.has(name)) {
      entities.set(name, 'person');
    }
  }

  // 3. Location detection (capitalized words after location prepositions)
  const locations = detectLocations(text);
  for (const loc of locations) {
    if (!entities.has(loc)) {
      entities.set(loc, 'location');
    }
  }

  // Build graph
  const nodes = [];
  for (const [id, type] of removeNestedEntities(entities)) {
    nodes.push({ id, type });
  }

  return { nodes, edges: [] };
}

function detectPersonNames(text) {
  const names = new Set();

  // Pattern 1: Title + capitalized words (e.g., "Dr. John Smith")
  const titlePattern = /\b(?:Mr|Mrs|Ms|Miss|Dr|Prof|President|CEO)\.?\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)/g;
  let match;
  while ((match = titlePattern.exec(text))) {
    names.add(match[1]);
  }

  // Pattern 2: Known first name + capitalized last name (e.g., "James Wilson")
  const words = text.split(/\s+/);
  for (let i = 0; i < words.length - 1; i++) {
    const cleaned = words[i].replace(/[^A-Za-z]/g, '');
    if (COMMON_FIRST_NAMES.has(cleaned.toLowerCase())) {
      const next = words[i + 1].replace(/[^A-Za-z']/g, '');
      if (next && /^[A-Z]/.test(next) && next.length > 1 && !NOT_SURNAMES.has(next.toLowerCase())) {
        names.add(`${cleaned} ${next}`);
      }
      // Also add the first name alone if it's capitalized in context
      if (/^[A-Z]/.test(cleaned)) {
        names.add(cleaned);
      }
    }
  }

  // Pattern 3: Standalone capitalized words that are known first names
  const capWordPattern = /\b([A-Z][a-z]{2,})\b/g;
  while ((match = capWordPattern.exec(text))) {
    const word = match[1];
    if (COMMON_FIRST_NAMES.has(word.toLowerCase()) && !NOT_NAMES.has(word.toLowerCase())) {
      // Check it's not at the start of a sentence (reduce false positives)
      const idx = match.index;
      if (idx > 0 && text[idx - 1] !== '.' && text[idx - 2] !== '.') {
        names.add(word);
      }
    }
  }

  return names;
}

function detectLocations(text) {
  const locations = new Set();
  const locPrepositions = /\b(?:in|at|from|near|to|across|around|through|between|outside|within)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\b/g;
  let match;
  while ((match = locPrepositions.exec(text))) {
    const candidate = match[1];
    if (!NOT_NAMES.has(candidate.toLowerCase()) && !COMMON_FIRST_NAMES.has(candidate.toLowerCase())) {
      locations.add(candidate);
    }
  }
  return locations;
}

/**
 * Annotate text with detected entities — returns HTML with entity spans.
 */
export function annotateText(text) {
  const input = String(text || '');
  const { nodes } = extractEntities(input);
  const matches = [];

  for (const node of nodes) {
    const regex = new RegExp(escapeRegex(node.id), 'g');
    let match;
    while ((match = regex.exec(input))) {
      matches.push({ start: match.index, end: regex.lastIndex, node });
      if (regex.lastIndex === match.index) regex.lastIndex += 1;
    }
  }

  // Build HTML from source offsets so entity text is never matched inside
  // previously generated markup and special characters remain escaped.
  matches.sort((left, right) =>
    left.start - right.start || (right.end - right.start) - (left.end - left.start)
  );
  const parts = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.start < cursor) continue;
    parts.push(escapeHtml(input.slice(cursor, match.start)));
    const type = escapeHtml(match.node.type);
    parts.push(`<mark class="ner-entity" data-type="${type}" title="${type}">${escapeHtml(input.slice(match.start, match.end))}</mark>`);
    cursor = match.end;
  }
  parts.push(escapeHtml(input.slice(cursor)));
  return parts.join('');
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function removeNestedEntities(entities) {
  const entries = [...entities.entries()];
  return entries.filter(([id, type]) => !entries.some(([otherId, otherType]) =>
    otherType === type
    && otherId !== id
    && otherId.length > id.length
    && otherId.toLocaleLowerCase().includes(id.toLocaleLowerCase())
  ));
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
