const chromeApi = typeof chrome !== 'undefined' ? chrome : undefined;
const runtimeApi = chromeApi?.runtime;

// chrome.i18n.getMessage with a fallback to the key — every string in options.html has
// default English text, so a missing translation is harmless.
const i18n = (key, substitutions) => {
  try {
    const m = chromeApi?.i18n?.getMessage(key, substitutions);
    if (m) return m;
  } catch {}
  return '';
};

// Walks [data-i18n*] attributes and fills localized strings into textContent,
// placeholder, title or aria-label. Called once on DOMContentLoaded.
function applyI18n(root = document) {
  const map = [
    [
      'data-i18n',
      (el, v) => {
        el.textContent = v;
      },
    ],
    [
      'data-i18n-html',
      (el, v) => {
        el.innerHTML = v;
      },
    ],
    [
      'data-i18n-placeholder',
      (el, v) => {
        el.setAttribute('placeholder', v);
      },
    ],
    [
      'data-i18n-title',
      (el, v) => {
        el.setAttribute('title', v);
      },
    ],
    [
      'data-i18n-aria-label',
      (el, v) => {
        el.setAttribute('aria-label', v);
      },
    ],
  ];
  for (const [attr, apply] of map) {
    for (const el of root.querySelectorAll(`[${attr}]`)) {
      const v = i18n(el.getAttribute(attr));
      if (v) apply(el, v);
    }
  }
  // <html lang="…"> — set from the browser UI locale so that CSS :lang and
  // screen readers correctly detect the page's direction and language.
  try {
    const ui = chromeApi?.i18n?.getUILanguage();
    if (ui) document.documentElement.lang = ui;
  } catch {}
}

const memoryStore = {};

// Settings are read and written by background (getPrefs/setPrefs): only it knows which
// keys are secret (SECRET_PREF_KEYS) and which storage — sync or local — they
// belong in (docs/adr/0001-secrets-storage.md). Without chrome.runtime — in memory.
async function prefsRequest(msg) {
  const r = await runtimeApi.sendMessage(msg);
  if (!r?.ok) throw new Error(storageErrorText(r?.error));
  return r;
}

// chrome.storage.sync quota errors → readable text instead of «QUOTA_BYTES…».
function storageErrorText(raw) {
  const s = String(raw || 'unknown error').replace(/^Error: /, '');
  if (s.includes('QUOTA_BYTES_PER_ITEM'))
    return (
      i18n('err_sync_quota_item') ||
      'One setting is larger than Chrome sync allows (8 KB). Turn off sync above to keep settings on this device only.'
    );
  if (s.includes('QUOTA_BYTES'))
    return (
      i18n('err_sync_quota_total') ||
      'Chrome sync storage is full (100 KB for all TweAI settings). Shorten custom personas or turn off sync above.'
    );
  if (s.includes('MAX_WRITE_OPERATIONS'))
    return (
      i18n('err_sync_rate') ||
      'Too many saves in a short time; Chrome sync paused writes. Wait a minute and save again.'
    );
  return s;
}

function showStorageError(e) {
  const hint = $('storageError');
  if (!hint) return;
  hint.textContent = (i18n('msg_save_failed_hint') || 'Chrome refused to save: ') + e.message;
  hint.hidden = false;
}

const storageGet = async defaults => {
  if (!runtimeApi?.sendMessage) return { ...defaults, ...memoryStore };
  return (await prefsRequest({ type: 'TTA_PREFS_GET', defaults })).prefs;
};

// Rejects with the Chrome error (e.g. sync quota exceeded: 8 KB per item,
// 100 KB total — long custom personas don't fit).
const storageSet = async values => {
  if (!runtimeApi?.sendMessage) {
    Object.assign(memoryStore, values);
    return;
  }
  await prefsRequest({ type: 'TTA_PREFS_SET', patch: values });
};

async function loadStorageStatus() {
  if (!runtimeApi?.sendMessage) return;
  const st = await prefsRequest({ type: 'TTA_STORAGE_STATUS' });
  if ($('syncSettings')) $('syncSettings').checked = st.syncSettings;
  if ($('syncSecrets')) {
    $('syncSecrets').checked = st.syncSecrets;
    $('syncSecrets').disabled = !st.syncSettings;
  }
  if ($('secretsNotice')) $('secretsNotice').hidden = !st.notice;
}

const sendMessage = msg => {
  if (!chromeApi?.runtime?.sendMessage) return Promise.resolve(null);
  return chromeApi.runtime.sendMessage(msg).catch(() => null);
};

const baseDefaults = {
  fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial',
  fontColor: '#D1D5DB',
  bgStyle: 'transparent',
  // OpenAI
  apiKey: '',
  translateModel: 'gpt-6-luna',
  explainModel: 'gpt-6.2-sol',
  replyModel: 'gpt-6.2-sol',
  // Grok
  grokApiKey: '',
  grokModel: 'grok-4.3',
  // Gemini
  geminiApiKey: '',
  geminiModel: 'gemini-3.5-flash-lite',
  // DeepSeek
  deepseekApiKey: '',
  deepseekModel: 'deepseek-flash',
  // Anthropic Claude
  anthropicApiKey: '',
  anthropicModel: 'claude-haiku-5-5',
  // Custom OpenAI-compatible endpoint
  customBaseUrl: '',
  customApiKey: '',
  customModel: '',
  // Per-feature routing
  translateAiProvider: 'openai',
  explainProvider: 'openai',
  replyProvider: 'openai',
  // Google Translate API
  translationProvider: 'openai',
  googleApiKey: '',
  // Timeline
  autoTranslateTweets: true,
  autoTranslateMode: 'except',
  autoTranslateLangs: [],
  targetLanguage: 'auto',
  // Personas
  persona: 'default',
  customPersonas: [],
  accountPreferences: {},
  // Token budget
  dailyTokenBudget: 0,
  modelPrices: {},
  // Reply drafts per click (1–3)
  replyVariants: 1,
  replyLanguage: 'tweet', // 'tweet' | 'mine' (translated on insert)
  // MCP
  mcpUrl: '',
  mcpToken: '',
};

const $ = id => document.getElementById(id);

// Base persona descriptions are in English as the default-locale fallback.
// Localized label/hint come from chrome.i18n.getMessage('persona_<id>_label' / '_hint'),
// see ru/messages.json and en/messages.json.
const BUILTIN_PERSONAS = [
  {
    id: 'default',
    label: 'Default',
    hint: 'Neutral and balanced. No pronounced voice.',
    builtin: true,
  },
  {
    id: 'tech_founder',
    label: 'Founder',
    hint: 'Startup voice: concrete numbers, optimism, no buzzwords.',
    builtin: true,
  },
  {
    id: 'engineer',
    label: 'Engineer',
    hint: 'Precision with mild skepticism. Spots edge cases, asks for evidence.',
    builtin: true,
  },
  {
    id: 'ai_researcher',
    label: 'AI Researcher',
    hint: 'Nuanced and cautious. Separates facts from speculation, no hype.',
    builtin: true,
  },
  {
    id: 'casual_tech',
    label: 'Friendly',
    hint: 'Warm and human. Like writing to a friend.',
    builtin: true,
  },
  {
    id: 'skeptic',
    label: 'Skeptic',
    hint: 'Questions everything. Finds the weak point. Short and direct.',
    builtin: true,
  },
  {
    id: 'diplomat',
    label: 'Diplomat',
    hint: 'Finds common ground. Softens conflict, shows both sides.',
    builtin: true,
  },
  {
    id: 'flirt',
    label: 'Flirt',
    hint: 'Playful and charming, with light innuendo and humor. Strictly SFW.',
    builtin: true,
  },
  {
    id: 'troll',
    label: 'Troll 🔥',
    hint: 'Chaos for the lulz. Provokes, twists, escalates. For flame wars.\n⚡ Recommended with Grok — less self-censorship.',
    builtin: true,
  },
];

async function loadPersonas() {
  const r = await sendMessage({ type: 'TTA_LIST_PERSONAS' });
  return r?.ok ? r.personas : BUILTIN_PERSONAS;
}

function updatePersonaHint(personaId) {
  const el = $('persona-hint');
  if (!el) return;
  const found = BUILTIN_PERSONAS.find(p => p.id === personaId);
  el.replaceChildren();
  if (!found?.hint) return;
  const [main, note] = found.hint.split('\n');
  el.append(document.createTextNode(main));
  if (note) {
    el.append(document.createElement('br'));
    const span = document.createElement('span');
    span.style.color = '#a78bfa';
    span.style.fontWeight = '500';
    span.textContent = note;
    el.append(span);
  }
}

let currentState = null;

async function load() {
  const prefs = await storageGet(baseDefaults);
  await loadStorageStatus();
  currentState = {
    customPersonas: Array.isArray(prefs.customPersonas) ? prefs.customPersonas : [],
    accountPreferences:
      prefs.accountPreferences && typeof prefs.accountPreferences === 'object'
        ? prefs.accountPreferences
        : {},
  };

  // OpenAI
  $('apiKey').value = prefs.apiKey || '';
  setModelSelect('translateModel', prefs.translateModel || baseDefaults.translateModel);
  setModelSelect('explainModel', prefs.explainModel || baseDefaults.explainModel);
  setModelSelect('replyModel', prefs.replyModel || baseDefaults.replyModel);
  // Grok
  $('grokApiKey').value = prefs.grokApiKey || '';
  setModelSelect('grokModel', prefs.grokModel || baseDefaults.grokModel);
  // Gemini
  $('geminiApiKey').value = prefs.geminiApiKey || '';
  setModelSelect('geminiModel', prefs.geminiModel || baseDefaults.geminiModel);
  // DeepSeek
  $('deepseekApiKey').value = prefs.deepseekApiKey || '';
  setModelSelect('deepseekModel', prefs.deepseekModel || baseDefaults.deepseekModel);
  // Anthropic
  $('anthropicApiKey').value = prefs.anthropicApiKey || '';
  setModelSelect('anthropicModel', prefs.anthropicModel || baseDefaults.anthropicModel);
  // Custom
  $('customBaseUrl').value = prefs.customBaseUrl || '';
  $('customApiKey').value = prefs.customApiKey || '';
  $('customModel').value = prefs.customModel || '';
  await loadCachedModelLists(prefs.customBaseUrl);
  // Routing
  $('translateAiProvider').value = prefs.translateAiProvider || 'openai';
  $('explainProvider').value = prefs.explainProvider || 'openai';
  $('replyProvider').value = prefs.replyProvider || 'openai';
  // Translation
  $('autoTranslateTweets').checked = !!prefs.autoTranslateTweets;
  const savedLang = prefs.targetLanguage || 'auto';
  $('targetLanguage').value = savedLang;
  if (!$('targetLanguage').value) $('targetLanguage').value = 'auto';
  $('autoTranslateMode').value = prefs.autoTranslateMode === 'only' ? 'only' : 'except';
  renderTranslateLangs(prefs.autoTranslateLangs || []);
  $('translationProvider').value = prefs.translationProvider || 'openai';
  $('googleApiKey').value = prefs.googleApiKey || '';
  // Appearance
  $('fontFamily').value = prefs.fontFamily;
  $('fontColor').value = prefs.fontColor;
  $('bgStyle').value = prefs.bgStyle || 'transparent';
  // Other
  $('dailyTokenBudget').value = prefs.dailyTokenBudget || 0;
  $('replyVariants').value = String(
    Math.min(3, Math.max(1, parseInt(prefs.replyVariants, 10) || 1)),
  );
  $('replyLanguage').value = prefs.replyLanguage === 'mine' ? 'mine' : 'tweet';
  $('mcpUrl').value = prefs.mcpUrl || '';
  $('mcpToken').value = prefs.mcpToken || '';

  await refreshPersonaUi(prefs.persona);
  updatePersonaHint(prefs.persona);
  renderCustomPersonas();
  renderAccountPrefs();
  await refreshUsage();
  syncFontPicker(prefs.fontFamily);
  updateAppearancePreview();
  syncToggleButtons();
  updateProviderDisplay();
}

async function refreshPersonaUi(selectedPersonaId) {
  const personas = await loadPersonas();
  for (const selectId of ['persona', 'apPersona']) {
    const sel = $(selectId);
    clear(sel);
    for (const { id, label } of personas) {
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = label;
      sel.appendChild(opt);
    }
  }
  if (selectedPersonaId) $('persona').value = selectedPersonaId;
}

// === Custom personas ===

function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}
function emptyHint(parent, text) {
  const div = document.createElement('div');
  div.className = 'hint muted';
  div.textContent = text;
  parent.appendChild(div);
}

function renderCustomPersonas() {
  const list = $('customPersonasList');
  clear(list);
  if (!currentState.customPersonas.length) {
    emptyHint(list, 'No custom personas yet.');
    return;
  }
  for (const p of currentState.customPersonas) {
    const card = document.createElement('div');
    card.className = 'persona-card';
    const head = document.createElement('div');
    head.className = 'persona-card-head';
    const title = document.createElement('strong');
    title.textContent = p.label;
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn';
    del.textContent = 'Delete';
    del.addEventListener('click', () => deleteCustomPersona(p.id));
    head.append(title, del);
    const body = document.createElement('div');
    body.className = 'persona-card-body';
    body.textContent = p.prompt;
    card.append(head, body);
    list.appendChild(card);
  }
}

async function addCustomPersona() {
  const label = $('cpLabel').value.trim();
  const prompt = $('cpPrompt').value.trim();
  if (!label || !prompt) {
    alert('Label and system prompt are both required.');
    return;
  }
  const id = 'custom_' + Date.now().toString(36);
  currentState.customPersonas.push({ id, label, prompt });
  try {
    await storageSet({ customPersonas: currentState.customPersonas });
  } catch (e) {
    currentState.customPersonas.pop();
    showStorageError(e);
    return;
  }
  $('cpLabel').value = '';
  $('cpPrompt').value = '';
  renderCustomPersonas();
  await refreshPersonaUi($('persona').value);
}

async function deleteCustomPersona(id) {
  currentState.customPersonas = currentState.customPersonas.filter(p => p.id !== id);
  // If any per-account rule pointed at this persona, fall back to default
  for (const handle of Object.keys(currentState.accountPreferences)) {
    if (currentState.accountPreferences[handle]?.persona === id) {
      currentState.accountPreferences[handle].persona = 'default';
    }
  }
  await storageSet({
    customPersonas: currentState.customPersonas,
    accountPreferences: currentState.accountPreferences,
  });
  renderCustomPersonas();
  renderAccountPrefs();
  await refreshPersonaUi($('persona').value);
}

// === Persona from my posts ===

// Posts in the box are separated by blank lines.
const voicePosts = () =>
  $('voicePosts')
    .value.split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(Boolean);

function showVoiceStatus(text) {
  $('voiceStatus').textContent = text;
  $('voiceStatus').style.color = '';
}

function showVoiceCount() {
  const n = String(voicePosts().length);
  showVoiceStatus(
    i18n('voice_count', [n]) || `Posts: ${n} (at least 5 needed, the first 40 are used)`,
  );
}

function voiceErrorText(r) {
  switch (r?.code) {
    case 'OPEN_OWN_PROFILE': {
      const page = r.handle ? `x.com/${r.handle}` : 'x.com';
      return (
        i18n('msg_voice_open_profile', [page]) ||
        `Open your own profile on X in a tab (${page}), then press Collect again. Only your own posts can be collected.`
      );
    }
    case 'NO_POSTS':
      return i18n('msg_voice_no_posts') || 'No posts found on your profile. Paste them here.';
    case 'TOO_FEW_POSTS':
      return i18n('msg_voice_too_few') || 'At least 5 posts are needed to catch your voice.';
    default:
      return (
        (i18n('msg_voice_failed') || 'It did not work: ') +
        String(r?.error || 'error').replace(/^Error:\s*/, '')
      );
  }
}

// Both buttons stay disabled until the request ends, so a second click can't start another one.
async function voiceRequest(msg, progress, onOk) {
  const buttons = [$('voiceCollect'), $('voiceBuild')];
  for (const b of buttons) b.disabled = true;
  showVoiceStatus(progress);
  try {
    const r = await sendMessage(msg);
    if (r?.ok) onOk(r);
    else showStatus($('voiceStatus'), false, voiceErrorText(r));
  } finally {
    for (const b of buttons) b.disabled = false;
  }
}

const collectVoicePosts = () =>
  voiceRequest(
    { type: 'TTA_VOICE_COLLECT' },
    i18n('msg_voice_collecting') || 'Collecting posts from your X tab…',
    r => {
      // A blank line inside a post would split it in two here.
      const found = r.posts.map(p => p.replace(/\n\s*\n/g, '\n'));
      // Added to what is already in the box: Posts and Replies can be collected in turn.
      $('voicePosts').value = [...new Set([...voicePosts(), ...found])].join('\n\n');
      showVoiceCount();
    },
  );

const buildVoicePersona = () =>
  voiceRequest(
    { type: 'TTA_VOICE_BUILD', posts: voicePosts() },
    i18n('msg_voice_building') || 'Building the persona, this can take up to a minute…',
    r => {
      // Only a draft in the usual form: the user edits it and presses Add.
      $('cpLabel').value = i18n('voice_persona_name') || 'My voice';
      $('cpPrompt').value = r.prompt;
      $('cpPrompt').rows = 14;
      $('customPersonaForm').open = true;
      $('cpPrompt').focus();
      showStatus(
        $('voiceStatus'),
        true,
        i18n('msg_voice_ready') || 'The draft is in the form above: edit it and press Add.',
      );
    },
  );

// === Per-account personas ===

function renderAccountPrefs() {
  const list = $('accountPrefsList');
  clear(list);
  const handles = Object.keys(currentState.accountPreferences);
  if (!handles.length) {
    emptyHint(list, 'No per-account rules yet.');
    return;
  }
  for (const handle of handles) {
    const row = document.createElement('div');
    row.className = 'account-row';
    const h = document.createElement('span');
    h.textContent = handle;
    h.className = 'account-handle';
    const persona = document.createElement('span');
    persona.className = 'account-persona';
    persona.textContent = currentState.accountPreferences[handle]?.persona || 'default';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn';
    del.textContent = 'Remove';
    del.addEventListener('click', () => deleteAccountPref(handle));
    row.append(h, persona, del);
    list.appendChild(row);
  }
}

async function addAccountPref() {
  let handle = $('apHandle').value.trim().toLowerCase();
  const persona = $('apPersona').value;
  if (!handle) {
    alert('Enter a handle, e.g. @yourname');
    return;
  }
  if (!handle.startsWith('@')) handle = '@' + handle;
  if (!/^@[a-z0-9_]{1,15}$/.test(handle)) {
    alert('Handle must match @[a-z0-9_]{1,15}');
    return;
  }
  currentState.accountPreferences[handle] = { persona };
  try {
    await storageSet({ accountPreferences: currentState.accountPreferences });
  } catch (e) {
    delete currentState.accountPreferences[handle];
    showStorageError(e);
    return;
  }
  $('apHandle').value = '';
  renderAccountPrefs();
}

async function deleteAccountPref(handle) {
  delete currentState.accountPreferences[handle];
  await storageSet({ accountPreferences: currentState.accountPreferences });
  renderAccountPrefs();
}

// === Auto-translate languages ===

// The same languages as in "Translate to", so options.html keeps a single list.
function renderTranslateLangs(picked) {
  const box = $('autoTranslateLangs');
  clear(box);
  for (const { value, textContent } of $('targetLanguage').options) {
    if (value === 'auto') continue;
    const chip = document.createElement('label');
    chip.className = 'lang-chip';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = value;
    input.checked = picked.includes(value);
    const name = document.createElement('span');
    name.textContent = textContent.trim();
    chip.append(input, name);
    box.appendChild(chip);
  }
  updateTranslateLangsHint();
}

function pickedTranslateLangs() {
  return [...$('autoTranslateLangs').querySelectorAll('input:checked')].map(i => i.value);
}

function updateTranslateLangsHint() {
  let text;
  if ($('autoTranslateMode').value !== 'only')
    text =
      i18n('translate_from_except_hint') ||
      'Tick the languages you read yourself: posts in them stay as they are. 🌐 under a post still translates it on demand.';
  else if (pickedTranslateLangs().length)
    text =
      i18n('translate_from_only_hint') ||
      'Posts in other languages stay as they are. 🌐 under a post still translates it on demand.';
  else
    text =
      i18n('translate_from_only_empty') ||
      'No language is ticked yet, so every post is translated. Tick the ones you need.';
  $('autoTranslateLangsHint').textContent = text;
}

// === Token budget and spending ===

const formatNumber = n => n.toLocaleString();
const formatUsd = n => n.toLocaleString(undefined, { style: 'currency', currency: 'USD' });

function costText({ usd, unpriced }) {
  if (unpriced && !usd) return i18n('usage_price_unknown') || 'price unknown';
  const cost = usd > 0 && usd < 0.01 ? '< ' + formatUsd(0.01) : formatUsd(usd);
  if (!unpriced) return cost;
  const tokens = formatNumber(unpriced);
  return (
    i18n('usage_cost_partial', [cost, tokens]) || `${cost} + ${tokens} tokens of unknown price`
  );
}

// 'provider:model' → model; Custom is named because it can serve any provider's models.
function usageModelName(key) {
  if (!key) return i18n('usage_no_breakdown') || 'Older data, not split by model';
  const model = key.slice(key.indexOf(':') + 1);
  return key.startsWith('custom:') ? `${i18n('tab_custom') || 'Custom'}: ${model}` : model;
}

// Fields for the user's own price; the list price is the placeholder. Not needed when the
// exact cost is known.
function priceFields({ key, exact, listPrice, ownPrice }) {
  if (!key || exact) return '—';
  const model = usageModelName(key);
  const labels = [
    i18n('usage_price_in_aria', [model]) || `${model}: USD per 1M input tokens`,
    i18n('usage_price_out_aria', [model]) || `${model}: USD per 1M output tokens`,
  ];
  const box = document.createElement('div');
  box.className = 'usage-price';
  box.dataset.key = key;
  for (const [i, label] of labels.entries()) {
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.step = 'any';
    input.value = ownPrice?.[i] ?? '';
    input.placeholder = listPrice?.[i] ?? '?';
    input.setAttribute('aria-label', label);
    box.append(input);
  }
  return box;
}

// Saved prices with the table's fields applied: both empty — back to the list price.
async function editedModelPrices() {
  const { modelPrices } = await storageGet({ modelPrices: {} });
  for (const box of document.querySelectorAll('.usage-price')) {
    const inputs = [...box.children];
    if (inputs.some(el => el.value))
      modelPrices[box.dataset.key] = inputs.map(el =>
        Math.max(0, parseFloat(el.value || el.placeholder) || 0),
      );
    else delete modelPrices[box.dataset.key];
  }
  return modelPrices;
}

async function refreshUsage() {
  const r = await sendMessage({ type: 'TTA_GET_USAGE' });
  const panel = $('usagePanel');
  if (!r?.ok) {
    panel.textContent = i18n('usage_unavailable') || 'Usage unavailable.';
    return;
  }
  const used = formatNumber(r.usage.input + r.usage.output);
  const limit = formatNumber(r.budget || 0);
  panel.textContent = r.budget
    ? i18n('usage_limit_used', [used, limit]) ||
      `Counted toward today's limit: ${used} of ${limit} tokens.`
    : i18n('usage_no_limit') || 'No daily limit set.';
  $('usageReset').hidden = !r.budget;

  for (const [i, p] of r.periods.entries()) {
    const [, calls, tokens, cost] = $('usagePeriods').rows[i].cells;
    calls.textContent = formatNumber(p.calls);
    tokens.textContent = formatNumber(p.input + p.output);
    cost.textContent = costText(p);
  }

  const table = $('usageModels');
  clear(table);
  for (const m of r.models) {
    const row = table.insertRow();
    row.insertCell().append(usageModelName(m.key));
    row.insertCell().append(formatNumber(m.calls));
    row.insertCell().append(`${formatNumber(m.input)} / ${formatNumber(m.output)}`);
    row.insertCell().append(costText(m));
    row.insertCell().append(priceFields(m));
  }
  $('usageByModel').hidden = !r.models.length;
  const date = new Date(r.pricesChecked).toLocaleDateString(undefined, { timeZone: 'UTC' });
  $('usageNote').textContent =
    i18n('usage_note', [date]) ||
    `Estimate: tokens × list prices as of ${date}, without cache discounts. Grok and OpenRouter report the exact amount. If your price differs (0 on Gemini's free tier), enter it in the table and press Save.`;
}

async function resetUsage() {
  await sendMessage({ type: 'TTA_RESET_USAGE' });
  await refreshUsage();
}

// === Health check ===

async function runHealth() {
  const out = $('healthResult');
  out.textContent = 'Running…';
  const r = await sendMessage({ type: 'TTA_HEALTH_CHECK' });
  if (!r?.ok) {
    out.textContent = 'Health check failed to run.';
    return;
  }
  clear(out);
  const ul = document.createElement('ul');
  ul.className = 'health-list';
  for (const c of r.checks) {
    const li = document.createElement('li');
    li.className = c.ok ? 'health-ok' : c.warn ? 'health-warn' : 'health-fail';
    li.textContent =
      (c.ok ? '✅ ' : c.warn ? '⚠️ ' : '❌ ') + c.name + (c.detail ? ' — ' + c.detail : '');
    ul.appendChild(li);
  }
  out.appendChild(ul);
}

// === Diagnostics report for GitHub issues ===

function diagReportMarkdown(report) {
  return [
    '### TweAI diagnostics report',
    '',
    '<!-- Options → Diagnostics → Export report. No keys, tokens, URLs or tweet text. -->',
    '',
    '```json',
    JSON.stringify(report, null, 2),
    '```',
    '',
  ].join('\n');
}

async function exportDiagReport() {
  const status = $('diagExportStatus');
  status.textContent = '';
  const r = await sendMessage({ type: 'TTA_DIAG_REPORT' });
  if (!r?.ok) {
    status.textContent = i18n('msg_report_failed') || 'Could not build the report.';
    return;
  }
  const md = diagReportMarkdown(r.report);
  const url = URL.createObjectURL(new Blob([md], { type: 'text/markdown' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `tweai-report-${r.report.generatedAt.slice(0, 10)}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  try {
    await navigator.clipboard.writeText(md);
    status.textContent =
      i18n('msg_report_copied') ||
      'Report copied to the clipboard and downloaded — paste it into the issue.';
  } catch {
    status.textContent =
      i18n('msg_report_downloaded') || 'Report downloaded — attach or paste it into the issue.';
  }
}

// === Save / reset / test ===

async function save() {
  // Custom provider: ask for host access here too, not only on Test connection / ↻ —
  // otherwise a provider set up with just Save is blocked by Chrome. Must run before
  // any await so it still counts as part of the click gesture.
  const customAccess =
    $('customBaseUrl')?.value.trim() && customOriginPattern($('customBaseUrl').value)
      ? requestProviderAccess('custom')
      : null;
  try {
    await saveFields();
    if (customAccess && !(await customAccess)) {
      flashSaved(i18n('msg_access_denied') || 'Access to the provider API was not granted', true);
      return;
    }
  } catch (e) {
    flashSaved(i18n('msg_save_failed') || 'Not saved', true);
    showStorageError(e);
    return;
  }
  if ($('storageError')) $('storageError').hidden = true;
  flashSaved();
  await refreshUsage(); // the limit and prices may have changed
}

async function saveFields() {
  await storageSet({
    // OpenAI
    apiKey: $('apiKey').value.trim(),
    translateModel: $('translateModel').value,
    explainModel: $('explainModel').value,
    replyModel: $('replyModel').value,
    // Grok
    grokApiKey: $('grokApiKey').value.trim(),
    grokModel: $('grokModel').value,
    // Gemini
    geminiApiKey: $('geminiApiKey').value.trim(),
    geminiModel: $('geminiModel').value,
    // DeepSeek
    deepseekApiKey: $('deepseekApiKey').value.trim(),
    deepseekModel: $('deepseekModel').value,
    // Anthropic
    anthropicApiKey: $('anthropicApiKey').value.trim(),
    anthropicModel: $('anthropicModel').value,
    // Custom
    customBaseUrl: $('customBaseUrl').value.trim(),
    customApiKey: $('customApiKey').value.trim(),
    customModel: $('customModel').value.trim(),
    // Routing
    translateAiProvider: $('translateAiProvider').value,
    explainProvider: $('explainProvider').value,
    replyProvider: $('replyProvider').value,
    // Translation
    autoTranslateTweets: $('autoTranslateTweets').checked,
    autoTranslateMode: $('autoTranslateMode').value,
    autoTranslateLangs: pickedTranslateLangs(),
    targetLanguage: $('targetLanguage').value,
    translationProvider: $('translationProvider').value,
    googleApiKey: $('googleApiKey').value.trim(),
    // Appearance
    fontFamily: $('fontFamily').value,
    fontColor: $('fontColor').value,
    bgStyle: $('bgStyle').value,
    // Personas / budget
    persona: $('persona').value,
    dailyTokenBudget: Math.max(0, parseInt($('dailyTokenBudget').value, 10) || 0),
    modelPrices: await editedModelPrices(),
    replyVariants: Math.min(3, Math.max(1, parseInt($('replyVariants').value, 10) || 1)),
    replyLanguage: $('replyLanguage').value,
    // MCP
    mcpUrl: $('mcpUrl').value.trim(),
    mcpToken: $('mcpToken').value.trim(),
  });
}

async function reset() {
  await storageSet(baseDefaults);
  await load();
  flashSaved('Reset to defaults');
}

function flashSaved(label = 'Saved', isError = false) {
  const btn = $('save');
  const prev = btn.textContent;
  btn.textContent = label;
  btn.style.color = isError ? 'var(--bad)' : '';
  setTimeout(
    () => {
      btn.textContent = prev;
      btn.style.color = '';
    },
    isError ? 2500 : 1200,
  );
}

// If the user has a saved model that isn't in the list (custom or old),
// add it as an option — otherwise the select silently shows the first one and Save overwrites it.
function setModelSelect(id, value) {
  const sel = $(id);
  if (!sel || !value) return;
  if (![...sel.options].some(o => o.value === value)) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = value;
    sel.appendChild(opt);
  }
  sel.value = value;
}

// DeepSeek is not in the required host_permissions (otherwise Chrome would disable
// the extension for everyone until they approve the new permission on update),
// so we request access when the user enters a DeepSeek key.
// Custom: we request exactly the origin the user entered (the manifest has
// broad optional patterns https://*/* and localhost, but only this address is granted).
const OPTIONAL_PROVIDER_ORIGINS = {
  deepseek: ['https://api.deepseek.com/*'],
  anthropic: ['https://api.anthropic.com/*'],
  custom: () => {
    const origin = customOriginPattern($('customBaseUrl')?.value);
    return origin ? [origin] : null;
  },
};

// https://host/* for any https address; http — only localhost / 127.0.0.1
// (exactly what optional_host_permissions covers). Match patterns ignore the port.
function customOriginPattern(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    return null;
  }
  if (u.protocol === 'https:') return `https://${u.hostname}/*`;
  if (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))
    return `http://${u.hostname}/*`;
  return null;
}

function requestProviderAccess(provider) {
  let origins = OPTIONAL_PROVIDER_ORIGINS[provider];
  if (typeof origins === 'function') {
    origins = origins();
    if (!origins) return Promise.resolve(false);
  }
  if (!origins || !chromeApi?.permissions?.request) return Promise.resolve(true);
  // Called directly from the input handler — a user gesture is required.
  return chromeApi.permissions.request({ origins }).catch(() => false);
}

function wireAutoTest(inputId, storageKey, resultId, provider) {
  const input = $(inputId);
  const result = $(resultId);
  if (!input || !result) return;
  let timer = null;
  let access = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const val = input.value.trim();
    if (!val) {
      result.textContent = '';
      return;
    }
    if (!access) access = requestProviderAccess(provider);
    result.textContent = '…';
    result.style.color = '';
    timer = setTimeout(async () => {
      if (!(await access)) {
        access = null;
        result.textContent =
          '❌ ' + (i18n('msg_access_denied') || 'Access to the provider API was not granted');
        result.style.color = 'var(--bad)';
        return;
      }
      await storageSet({ [storageKey]: val });
      const r = await sendMessage({ type: 'TTA_TEST_KEY', provider });
      if (!result) return;
      result.textContent = r?.ok ? '✅ OK' : '❌ ' + (r?.error || 'error');
      result.style.color = r?.ok ? 'var(--ok)' : 'var(--bad)';
      updateProviderDisplay();
    }, 700);
  });
}

// === Model lists (↻) ===

// Which fields a provider's model list updates and where to write the status.
const MODEL_FIELDS = {
  openai: { selects: ['translateModel', 'explainModel', 'replyModel'], result: 'testResult' },
  grok: { selects: ['grokModel'], result: 'testGrokResult' },
  gemini: { selects: ['geminiModel'], result: 'testGeminiResult' },
  deepseek: { selects: ['deepseekModel'], result: 'testDeepseekResult' },
  anthropic: { selects: ['anthropicModel'], result: 'testAnthropicResult' },
  custom: { selects: ['customModel'], result: 'testCustomResult' },
};

// Adds the fetched ids to a separate group without touching the static options or
// the selected value (a saved custom model is kept by setModelSelect).
function populateModelField(id, models) {
  const el = $(id);
  if (!el) return;
  if (el.tagName === 'INPUT') {
    const list = el.list;
    if (!list) return;
    clear(list);
    for (const m of models) {
      const opt = document.createElement('option');
      opt.value = m;
      list.appendChild(opt);
    }
    return;
  }
  const current = el.value;
  el.querySelector('optgroup[data-fetched]')?.remove();
  const known = new Set([...el.options].map(o => o.value));
  const group = document.createElement('optgroup');
  group.label = i18n('models_from_api') || 'From provider API';
  group.dataset.fetched = '1';
  for (const m of models) {
    if (known.has(m)) continue;
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    group.appendChild(opt);
  }
  if (group.children.length) el.appendChild(group);
  if (current) el.value = current;
}

// List cache (background stores it in chrome.storage.local) — no network requests.
async function loadCachedModelLists(customBaseUrl) {
  const storageLocal = chromeApi?.storage?.local;
  if (!storageLocal) return;
  const keys = Object.keys(MODEL_FIELDS).map(p => 'tta:models:' + p);
  const cache = await new Promise(resolve => storageLocal.get(keys, resolve));
  for (const [provider, { selects }] of Object.entries(MODEL_FIELDS)) {
    const entry = cache['tta:models:' + provider];
    if (!Array.isArray(entry?.models)) continue;
    if (provider === 'custom' && entry.base !== customBaseUrl) continue;
    for (const id of selects) populateModelField(id, entry.models);
  }
}

async function refreshModelList(provider, btn) {
  const fields = MODEL_FIELDS[provider];
  const result = $(fields?.result);
  if (!fields || btn.dataset.busy) return;
  // Request access before the first await, while the user gesture is still alive.
  const access = requestProviderAccess(provider);
  if (provider === 'custom') {
    if (!customOriginPattern($('customBaseUrl').value)) {
      showStatus(
        result,
        false,
        i18n('msg_custom_bad_url') || 'Enter an https:// URL or a localhost address',
      );
      return;
    }
  }
  btn.disabled = true;
  btn.dataset.busy = '1';
  try {
    if (!(await access)) {
      showStatus(
        result,
        false,
        i18n('msg_access_denied') || 'Access to the provider API was not granted',
      );
      return;
    }
    if (provider === 'custom') {
      await storageSet({
        customBaseUrl: $('customBaseUrl').value.trim(),
        customApiKey: $('customApiKey').value.trim(),
      });
    }
    const r = await sendMessage({ type: 'TTA_LIST_MODELS', provider });
    if (r?.ok) {
      for (const id of fields.selects) populateModelField(id, r.models);
      showStatus(
        result,
        true,
        i18n('msg_models_loaded', [String(r.models.length)]) || `Models loaded: ${r.models.length}`,
      );
    } else {
      showStatus(
        result,
        false,
        (i18n('msg_models_failed') || 'Could not load models: ') + (r?.error || 'error'),
      );
    }
  } finally {
    btn.disabled = false;
    delete btn.dataset.busy;
  }
}

function showStatus(el, ok, text) {
  if (!el) return;
  el.textContent = (ok ? '✅ ' : '❌ ') + text;
  el.style.color = ok ? 'var(--ok)' : 'var(--bad)';
}

async function testCustomProvider() {
  const result = $('testCustomResult');
  if (!customOriginPattern($('customBaseUrl').value)) {
    showStatus(
      result,
      false,
      i18n('msg_custom_bad_url') || 'Enter an https:// URL or a localhost address',
    );
    return;
  }
  const access = requestProviderAccess('custom');
  result.textContent = '…';
  result.style.color = '';
  if (!(await access)) {
    showStatus(
      result,
      false,
      i18n('msg_access_denied') || 'Access to the provider API was not granted',
    );
    return;
  }
  await storageSet({
    customBaseUrl: $('customBaseUrl').value.trim(),
    customApiKey: $('customApiKey').value.trim(),
    customModel: $('customModel').value.trim(),
  });
  const r = await sendMessage({ type: 'TTA_TEST_KEY', provider: 'custom' });
  showStatus(result, !!r?.ok, r?.ok ? 'OK' : r?.error || 'error');
  updateProviderDisplay();
}

// === Font picker ===

const FONTS = [
  { label: 'System UI', value: 'system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial' },
  { label: 'Inter', value: 'Inter, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial' },
  { label: 'Roboto', value: 'Roboto, system-ui, -apple-system, Segoe UI, Helvetica, Arial' },
  { label: 'Helvetica / Arial', value: 'Helvetica, Arial, sans-serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Courier New', value: 'Courier New, monospace' },
];

function updateAppearancePreview() {
  const block = $('preview-tta-block');
  if (!block) return;
  const fontFamily = $('fontFamily').value;
  const fontColor = $('fontColor').value;
  const bgStyle = $('bgStyle').value;
  block.style.setProperty('--tta-font-family', fontFamily);
  block.style.setProperty('--tta-font-color', fontColor);
  block.classList.toggle('bg-subtle', bgStyle === 'subtle');
  block.classList.toggle('bg-transparent', bgStyle !== 'subtle');
}

function syncFontPicker(value) {
  const found = FONTS.find(f => f.value === value) || FONTS[0];
  const cur = $('fontPickerCurrent');
  if (cur) {
    cur.textContent = found.label;
    cur.style.fontFamily = found.value;
  }
  $('fontPickerList')
    ?.querySelectorAll('button')
    .forEach(btn => {
      btn.classList.toggle('selected', btn.dataset.value === found.value);
    });
}

function initFontPicker() {
  const trigger = $('fontPickerTrigger');
  const list = $('fontPickerList');
  if (!trigger || !list) return;

  FONTS.forEach(f => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = f.label;
    btn.style.fontFamily = f.value;
    btn.dataset.value = f.value;
    btn.addEventListener('click', () => {
      $('fontFamily').value = f.value;
      syncFontPicker(f.value);
      updateAppearancePreview();
      list.hidden = true;
    });
    list.appendChild(btn);
  });

  trigger.addEventListener('click', e => {
    e.stopPropagation();
    list.hidden = !list.hidden;
  });
  document.addEventListener('click', () => {
    list.hidden = true;
  });
}

// === Big-card UI helpers ===

function syncToggleButtons() {
  const translateOn = Boolean($('autoTranslateTweets')?.checked);
  $('toggle-translate')?.classList.toggle('on', translateOn);
  const txExtra = $('translate-extra');
  if (txExtra) txExtra.style.display = translateOn ? '' : 'none';

  const adOn = Boolean($('adEnabled')?.checked);
  $('toggle-ad')?.classList.toggle('on', adOn);
  const adExtra = $('ad-extra');
  if (adExtra) adExtra.style.display = adOn ? '' : 'none';
}

async function updateProviderDisplay() {
  const prefs = await storageGet({
    apiKey: '',
    grokApiKey: '',
    geminiApiKey: '',
    deepseekApiKey: '',
    anthropicApiKey: '',
    customBaseUrl: '',
    replyProvider: 'openai',
  });
  // For custom the key is optional — it counts as "connected" if the URL is set.
  const keyMap = {
    openai: prefs.apiKey,
    grok: prefs.grokApiKey,
    gemini: prefs.geminiApiKey,
    deepseek: prefs.deepseekApiKey,
    anthropic: prefs.anthropicApiKey,
    custom: prefs.customBaseUrl,
  };
  const nameMap = {
    openai: 'OpenAI',
    grok: 'Grok',
    gemini: 'Gemini',
    deepseek: 'DeepSeek',
    anthropic: 'Claude',
    custom: i18n('tab_custom') || 'Custom',
  };
  const active = prefs.replyProvider || 'openai';
  const hasKey = Boolean(keyMap[active]);
  const sub = $('card-provider-sub');
  if (!sub) return;
  if (hasKey) {
    sub.textContent =
      i18n('card_provider_sub_connected', [nameMap[active]]) || `✓ ${nameMap[active]} connected`;
    sub.className = 'feat-card-sub ok';
  } else {
    sub.textContent = i18n('card_provider_sub_no_key') || 'No API key';
    sub.className = 'feat-card-sub bad';
  }
}

// === Ad Blocker ===

const AD_KEYS = {
  enabled: 'adBlockerEnabled',
  panel: 'adBlockerPanelEnabled',
  removeCompletely: 'removeAdsCompletely',
  chillMode: 'chillModeEnabled',
  count: 'blockedAdsCount',
  last: 'lastBlockedTime',
};

async function loadAdSettings() {
  const store = await new Promise(resolve =>
    chrome.storage.local.get(
      {
        [AD_KEYS.enabled]: false, // opt-in, disabled by default
        [AD_KEYS.panel]: false,
        [AD_KEYS.removeCompletely]: true,
        [AD_KEYS.chillMode]: false,
        [AD_KEYS.count]: 0,
        [AD_KEYS.last]: null,
      },
      resolve,
    ),
  );
  const adEnabled = $('adEnabled'),
    adPanel = $('adPanel'),
    adMode = $('adMode');
  const adCount = $('adCount'),
    adLast = $('adLast');
  if (adEnabled) adEnabled.checked = Boolean(store[AD_KEYS.enabled]);
  if (adPanel) adPanel.checked = Boolean(store[AD_KEYS.panel]);
  if (adMode) {
    const remove = Boolean(store[AD_KEYS.removeCompletely]);
    const chill = Boolean(store[AD_KEYS.chillMode]);
    adMode.value = remove ? 'remove' : chill ? 'chill' : 'message';
  }
  if (adCount) adCount.textContent = String(store[AD_KEYS.count] || 0);
  if (adLast)
    adLast.textContent = store[AD_KEYS.last] ? new Date(store[AD_KEYS.last]).toLocaleString() : '—';
  syncToggleButtons();
}

async function sendToAllXTabs(message) {
  try {
    const tabs = await chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] });
    await Promise.all(
      (tabs || []).map(t => chrome.tabs.sendMessage(t.id, message).catch(() => {})),
    );
  } catch (_) {}
}

async function saveAdSettings() {
  const enabled = Boolean($('adEnabled')?.checked);
  const panel = Boolean($('adPanel')?.checked);
  const mode = String($('adMode')?.value || 'remove');
  const removeCompletely = mode === 'remove';
  const chillMode = mode === 'chill';
  await new Promise(resolve =>
    chrome.storage.local.set(
      {
        [AD_KEYS.enabled]: enabled,
        [AD_KEYS.panel]: panel,
        [AD_KEYS.removeCompletely]: removeCompletely,
        [AD_KEYS.chillMode]: chillMode,
      },
      resolve,
    ),
  );
  await sendToAllXTabs({ type: 'TTA_ADBLOCK', name: 'TOGGLE_ENABLED', enabled });
  await sendToAllXTabs({ type: 'TTA_ADBLOCK', name: 'TOGGLE_PANEL', visible: panel });
  await sendToAllXTabs({
    type: 'TTA_ADBLOCK',
    name: 'UPDATE_SETTINGS',
    removeCompletely,
    chillMode,
  });
  const btn = $('adSave');
  if (btn) {
    btn.textContent = 'Saved';
    setTimeout(() => {
      btn.textContent = 'Save';
    }, 1000);
  }
}

async function forceRefreshAds() {
  await sendToAllXTabs({ type: 'TTA_ADBLOCK', name: 'FORCE_REFRESH' });
  setTimeout(loadAdSettings, 500);
}

document.addEventListener('DOMContentLoaded', () => {
  applyI18n();
  load();
  $('save').addEventListener('click', save);
  for (const [id, field] of [
    ['syncSettings', 'syncSettings'],
    ['syncSecrets', 'syncSecrets'],
  ]) {
    $(id)?.addEventListener('change', async e => {
      const on = e.target.checked;
      try {
        await prefsRequest({ type: 'TTA_STORAGE_MODE', [field]: on });
        if ($('storageError')) $('storageError').hidden = true;
      } catch (err) {
        e.target.checked = !on; // revert the toggle
        showStorageError(err);
      }
      await load();
    });
  }
  $('secretsNoticeOk')?.addEventListener('click', async () => {
    $('secretsNotice').hidden = true;
    await sendMessage({ type: 'TTA_STORAGE_NOTICE_SEEN' });
  });
  $('reset').addEventListener('click', reset);
  wireAutoTest('apiKey', 'apiKey', 'testResult', 'openai');
  wireAutoTest('grokApiKey', 'grokApiKey', 'testGrokResult', 'grok');
  wireAutoTest('deepseekApiKey', 'deepseekApiKey', 'testDeepseekResult', 'deepseek');
  wireAutoTest('geminiApiKey', 'geminiApiKey', 'testGeminiResult', 'gemini');
  wireAutoTest('anthropicApiKey', 'anthropicApiKey', 'testAnthropicResult', 'anthropic');
  $('customTest')?.addEventListener('click', testCustomProvider);
  document.querySelectorAll('.model-refresh').forEach(btn => {
    btn.addEventListener('click', () => refreshModelList(btn.dataset.provider, btn));
  });

  // Provider card toggle
  $('provider-toggle-btn')?.addEventListener('click', () => {
    const edit = $('provider-edit');
    const isOpen = edit.style.display !== 'none';
    edit.style.display = isOpen ? 'none' : '';
    $('provider-toggle-btn').textContent = isOpen
      ? i18n('btn_configure') || 'Configure'
      : i18n('btn_done') || 'Done';
    if (isOpen) updateProviderDisplay();
  });

  // Translate big toggle
  $('toggle-translate')?.addEventListener('click', () => {
    const cb = $('autoTranslateTweets');
    cb.checked = !cb.checked;
    syncToggleButtons();
    save();
  });

  for (const id of ['autoTranslateMode', 'autoTranslateLangs'])
    $(id).addEventListener('change', updateTranslateLangsHint);

  // Ad big toggle
  $('toggle-ad')?.addEventListener('click', () => {
    const cb = $('adEnabled');
    cb.checked = !cb.checked;
    syncToggleButtons();
    saveAdSettings();
  });

  // Provider tabs
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b === btn));
      document
        .querySelectorAll('.provider-tab')
        .forEach(p => p.classList.toggle('active', p.id === 'ptab-' + tab));
    });
  });
  initFontPicker();
  $('fontColor')?.addEventListener('input', updateAppearancePreview);
  $('bgStyle')?.addEventListener('change', updateAppearancePreview);
  $('persona')?.addEventListener('change', () => updatePersonaHint($('persona').value));
  $('cpAdd').addEventListener('click', addCustomPersona);
  $('voicePosts').addEventListener('input', showVoiceCount);
  $('voiceCollect').addEventListener('click', collectVoicePosts);
  $('voiceBuild').addEventListener('click', buildVoicePersona);
  $('apAdd').addEventListener('click', addAccountPref);
  $('usageReset').addEventListener('click', resetUsage);
  $('healthRun').addEventListener('click', runHealth);
  $('diagExport')?.addEventListener('click', exportDiagReport);

  // MCP gateway
  $('mcpTest')?.addEventListener('click', async () => {
    const el = $('mcpStatus');
    el.textContent = 'Testing…';
    const r = await sendMessage({ type: 'TTA_MCP_STATUS' });
    if (r?.ok) {
      el.textContent = `✅ Online — configured: ${r.configured}`;
      el.style.color = 'var(--ok)';
    } else {
      el.textContent = `❌ Offline (${r?.code || 'no response'}) — save URL first, then test`;
      el.style.color = 'var(--bad)';
    }
  });

  // Ad blocker — show ToS warning when user tries to enable
  loadAdSettings();
  $('adEnabled')?.addEventListener('change', function () {
    $('adTosWarn').style.display = this.checked ? 'block' : 'none';
  });
  $('adSave')?.addEventListener('click', saveAdSettings);
  $('adRefresh')?.addEventListener('click', forceRefreshAds);

  // Live counter update while options page is open
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (AD_KEYS.count in changes)
        $('adCount').textContent = String(changes[AD_KEYS.count].newValue || 0);
      if (AD_KEYS.last in changes && changes[AD_KEYS.last].newValue)
        $('adLast').textContent = new Date(changes[AD_KEYS.last].newValue).toLocaleString();
    });
  } catch (_) {}

  initOnboarding();
});

// ── Onboarding ─────────────────────────────────────────────────────────────

const OB_KEY_LINKS = {
  openai: 'https://platform.openai.com/api-keys',
  grok: 'https://console.x.ai',
  gemini: 'https://aistudio.google.com/app/apikey',
};

const OB_KEY_PLACEHOLDERS = {
  openai: 'sk-…',
  grok: 'xai-…',
  gemini: 'AIza…',
};

const OB_STORAGE_KEYS = {
  openai: 'apiKey',
  grok: 'grokApiKey',
  gemini: 'geminiApiKey',
};

async function initOnboarding() {
  let done = false;
  try {
    const r = await storageGet({ onboardingDone: false });
    done = Boolean(r.onboardingDone);
  } catch (_) {}
  if (done) return;

  const overlay = $('tta-onboarding');
  if (!overlay) return;
  overlay.style.display = 'flex';

  let selectedProvider = null;
  let keyOk = false;
  let obTimer = null;

  function setStep(n) {
    [1, 2, 3].forEach(i => {
      $(`ob-pane-${i}`).style.display = i === n ? '' : 'none';
      const dot = $(`ob-dot-${i}`);
      dot.classList.toggle('active', i === n);
      dot.classList.toggle('done', i < n);
    });
  }

  // Provider card selection
  overlay.querySelectorAll('.ob-provider-card').forEach(card => {
    card.addEventListener('click', () => {
      overlay.querySelectorAll('.ob-provider-card').forEach(c => c.classList.remove('selected'));
      card.classList.add('selected');
      card.querySelector('input[type=radio]').checked = true;
      selectedProvider = card.dataset.provider;

      const keyRow = $('ob-key-row');
      keyRow.style.display = '';
      $('ob-get-key').href = OB_KEY_LINKS[selectedProvider];
      $('ob-apiKey').placeholder = OB_KEY_PLACEHOLDERS[selectedProvider];
      $('ob-apiKey').value = '';
      $('ob-key-status').textContent = '';
      keyOk = false;
      $('ob-next-1').disabled = true;
    });
  });

  // Auto-test on key input
  $('ob-apiKey').addEventListener('input', () => {
    clearTimeout(obTimer);
    const val = $('ob-apiKey').value.trim();
    const status = $('ob-key-status');
    $('ob-next-1').disabled = !val;
    if (!val) {
      status.textContent = '';
      keyOk = false;
      return;
    }
    status.textContent = '…';
    status.style.color = '';
    obTimer = setTimeout(async () => {
      const storKey = OB_STORAGE_KEYS[selectedProvider];
      await storageSet({ [storKey]: val });
      const r = await sendMessage({ type: 'TTA_TEST_KEY', provider: selectedProvider });
      keyOk = Boolean(r?.ok);
      status.textContent = keyOk
        ? '✅ ' + (i18n('msg_key_ok') || 'Key looks good')
        : '❌ ' + (r?.error || i18n('msg_key_bad') || 'Key check failed');
      status.style.color = keyOk ? 'var(--ok)' : 'var(--bad)';
      $('ob-next-1').disabled = !val;
    }, 700);
  });

  $('ob-skip').addEventListener('click', async () => {
    await storageSet({ onboardingDone: true });
    overlay.style.display = 'none';
  });

  $('ob-next-1').addEventListener('click', () => setStep(2));

  $('ob-back-2').addEventListener('click', () => setStep(1));

  $('ob-next-2').addEventListener('click', async () => {
    const lang = $('ob-lang').value;
    await storageSet({ targetLanguage: lang });
    if ($('targetLanguage')) $('targetLanguage').value = lang;

    const providerLabel =
      { openai: 'OpenAI', grok: 'Grok (xAI)', gemini: 'Google Gemini' }[selectedProvider] ||
      selectedProvider;
    const langLabel = $('ob-lang').options[$('ob-lang').selectedIndex]?.text || lang;
    $('ob-summary').textContent =
      i18n('ob_summary', [providerLabel, langLabel]) ||
      `Provider: ${providerLabel}. Translate to: ${langLabel}. All three features (translate, explain, reply) go to this provider.`;

    if (selectedProvider) {
      await storageSet({
        translateAiProvider: selectedProvider,
        explainProvider: selectedProvider,
        replyProvider: selectedProvider,
      });
      if ($('translateAiProvider')) $('translateAiProvider').value = selectedProvider;
      if ($('explainProvider')) $('explainProvider').value = selectedProvider;
      if ($('replyProvider')) $('replyProvider').value = selectedProvider;
    }

    setStep(3);
  });

  $('ob-finish').addEventListener('click', async () => {
    await storageSet({ onboardingDone: true });
    overlay.style.display = 'none';
    await load();
  });
}
