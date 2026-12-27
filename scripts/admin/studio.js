// The Studio and Today tabs of the admin panel. Loaded after the main script of index.html,
// whose helpers (h, api, act, toast, paint, jobPoller, state, go) it uses.

/** Draws a tab from parts that may be lists or nothing. */
const draw = (tab, ...parts) => paint(tab, ...parts.flat(2).filter(Boolean));

const KIND = {
  article: { icon: '▤', name: 'Article', hint: 'An essay of 600–700 words with its sources linked.', ask: 'What about? Leave empty and Claude picks from the trends and topics' },
  book: { icon: '▣', name: 'Book summary', hint: 'What the book asks, its main ideas, and who it suits, in our own words.', ask: 'A book, or a subject to pick one for. Leave empty to let Claude choose' },
  person: { icon: '◐', name: 'Biography', hint: 'A short life: beginnings, the work, what remains of it.', ask: 'A person, or a subject to pick one for. Leave empty to let Claude choose' },
  quote: { icon: '❝', name: 'Quote', hint: 'Pick one from your own collection of quotes. Published at once, no Claude needed.', ask: 'A word, or who said it' },
  photo: { icon: '◫', name: 'Picture', hint: 'A picture card with 3–5 sourced facts, drawn in the writer’s style.', ask: 'What about? Leave empty to let Claude choose' },
};
const st = { data: null, who: '', kind: 'article', topic: '', idea: '', trend: null, count: 1, model: '', force: false, open: '', draft: null, tab: 'preview', ai: true, category: '', cardV: 0,
  quotes: null, own: null, picture: null, published: {}, editing: null, isNew: false, suggested: null, more: false, trends: null, trendsLoading: false, suggestCount: 3 };

const studioJob = jobPoller('studio', '/api/personas/job', 'studio', async (r) => {
  st.data = null;
  if (r.job?.mode === 'persona:suggest') st.trends = await api('/api/personas/trends').catch(() => st.trends);
  if (state.tab === 'studio') renderStudio();
  if (state.tab === 'today') renderToday();
});
const JOB_NAMES = { ideas: 'looking for ideas', book: 'writing a book summary', person: 'writing a biography', photo: 'writing a picture card', scene: 'drawing the header picture' };
function jobSays() {
  const [, slug, what] = studioJob.job?.mode.split(':') ?? [];
  if (slug === 'suggest') return 'Claude is designing new writers';
  return `Claude is ${JOB_NAMES[what] ?? 'writing an article'} for ${st.data?.personas.find((p) => p.slug === slug)?.nameAr ?? slug}`;
}

const artSrc = (p) => `/api/studio/art?style=${encodeURIComponent(p.style ?? '')}&accent=${encodeURIComponent(p.accent)}`;
const face = (p, size = 40) => h('img', { src: artSrc(p), alt: '', class: 'st-face', style: `width:${size}px;height:${size}px;padding:${Math.round(size * .12)}px` });
const outside = (href, text, cls = 'btn') => h('a', { class: cls, href, target: '_blank', rel: 'noopener', style: cls === 'btn' ? '' : null }, text + ' ↗');
const st_busy = () => !!studioJob.job?.running;

async function loadStudio() {
  if (!studioJob.loaded) await studioJob.poll();
  st.data ??= await api('/api/studio');
  if (!st.data.personas.some((p) => p.slug === st.who)) st.who = localStorage.getItem('studio-writer') || st.data.me;
  if (!st.data.personas.some((p) => p.slug === st.who)) st.who = st.data.me;
}
function pickWriter(slug) {
  st.who = slug; st.open = ''; st.draft = null; st.editing = null; st.topic = ''; st.idea = ''; st.trend = null; st.quotes = null;
  localStorage.setItem('studio-writer', slug);
  renderStudio();
}
/** Fills the "make" box and brings it into view. */
function use(kind, topic, { idea = '', trend = null } = {}) {
  Object.assign(st, { kind, topic, idea, trend, quotes: null, count: 1 });
  renderStudio().then(() => { document.getElementById('st-make')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); if (kind === 'quote' && topic) searchQuotes(); });
}
function start(path, body, said) {
  st.data = null;
  return studioJob.start(path, body, said);
}
/** Runs something that changes the drafts or the posts, then reads them again. */
const change = (fn, done) => act(async () => { const r = await fn(); st.data = null; delete st.published[st.who]; return r; }, done);

async function renderStudio() {
  try { await loadStudio(); } catch (e) { return paint('studio', h('div', { class: 'card bad' }, e.message)); }
  if (state.tab !== 'studio') return;
  const d = st.data;
  const p = d.personas.find((x) => x.slug === st.who);
  const drafts = d.allDrafts.filter((x) => x.writer === p.slug);
  const others = d.allDrafts.filter((x) => x.writer !== p.slug);
  draw('studio',
    d.live ? null : h('div', { class: 'banner' }, 'Practice mode: posts go to the local copy of the site, not to elhellal.com.'),
    writerStrip(d, p),
    st.editing ? writerEditor(d) : writerCard(d, p),
    st_busy() ? h('div', { class: 'banner st-busy' }, h('span', {}, `${jobSays()}… You can keep working; it appears below when ready.`), h('button', { class: 'btn', onclick: () => act(() => api('/api/personas/stop', {}), 'Stopping…') }, 'Stop')) : null,
    drafts.length ? [h('h2', {}, `Waiting for you (${drafts.length})`), h('div', { class: 'list' }, drafts.map((x) => draftRow(d, x)))] : null,
    makeCard(d, p),
    ideasCard(d, p),
    publishedCard(p),
    others.length ? [h('h2', {}, `Waiting, by other writers (${others.length})`), h('div', { class: 'list' }, others.map((x) => draftRow(d, x, true)))] : null,
    allWriters(d),
    h('details', { open: st_busy() }, h('summary', { class: 'meta', style: 'margin-top:20px' }, 'What Claude is doing (log)'), studioJob.view()));
  studioJob.update(true);
}

// ── Who ──
function writerStrip(d, now) {
  const waiting = (slug) => d.allDrafts.filter((x) => x.writer === slug).length;
  return h('div', { class: 'st-writers' }, d.personas.map((p) => h('button', { class: 'st-writer' + (p.slug === now.slug ? ' on' : '') + (p.active === false ? ' off' : ''), title: p.tagline, onclick: () => pickWriter(p.slug) },
    face(p, 44), h('span', { dir: 'auto' }, p.slug === d.me ? 'You' : p.nameAr), waiting(p.slug) ? h('span', { class: 'badge' }, waiting(p.slug)) : null)),
    h('button', { class: 'st-writer', onclick: () => { st.editing = { ...WRITER_BLANK, category: d.categories[0]?.category ?? '' }; st.isNew = true; renderStudio(); } }, h('span', { class: 'st-face st-plus' }, '+'), h('span', {}, 'New')));
}

function writerCard(d, p) {
  const me = p.slug === d.me;
  return h('div', { class: 'card st-head', style: `--c:${p.accent}` },
    face(p, 96),
    h('div', { class: 'body', dir: 'rtl' },
      h('b', { class: 'st-name' }, p.nameAr), h('div', { class: 'st-sub' }, p.tagline),
      h('div', { class: 'st-topics' }, (p.topics ?? []).map((t) => h('button', { class: 'chip', title: 'Make something about this', onclick: () => use(st.kind === 'quote' ? 'article' : st.kind, t) }, t)))),
    h('div', { class: 'actions' },
      outside(`https://elhellal.com/authors/${p.slug}/`, 'Page'),
      h('button', { class: 'btn', onclick: () => { st.editing = { ...p }; st.isNew = false; renderStudio(); } }, me ? 'Edit topics & style' : 'Edit'),
      me ? h('button', { class: 'btn', title: 'Puts your emblem as header, and your bio, on your page. It replaces the header picture there now.', onclick: () => {
        if (confirm('Put this header design and bio on your page? They replace what is there now.')) change(() => api('/api/studio/banner', {}), 'Your page has its new header');
      } }, 'Put header on my page') : null));
}

const WRITER_BLANK = { slug: '', nameAr: '', nameLatin: '', tagline: '', bio: '', accent: '#0d9488', style: 'moon', category: '', voice: '', topics: [], active: true };
function writerEditor(d) {
  const e = st.editing;
  const me = e.slug === d.me && !st.isNew;
  const preview = h('img', { src: artSrc(e), alt: '', class: 'st-face', style: 'width:96px;height:96px;padding:12px' });
  const box = (key, label, { rows, ...props } = {}) => h('label', { class: 'st-field' }, h('span', { class: 'meta' }, label),
    h(rows ? 'textarea' : 'input', { dir: 'auto', rows, value: rows ? null : e[key], ...props, oninput: (ev) => { e[key] = ev.target.value; } }, rows ? (Array.isArray(e[key]) ? e[key].join('\n') : e[key] ?? '') : null));
  const designs = h('div', { class: 'st-designs' }, d.designs.map((x) => h('button', { type: 'button', class: e.style === x.id ? 'on' : '', title: x.label, 'aria-label': x.label, onclick: () => { e.style = x.id; renderStudio(); } }, face({ style: x.id, accent: e.accent }, 56))));
  return h('div', { class: 'card st-form' },
    h('div', { class: 'toolbar', style: 'margin:0' }, preview, h('h3', { style: 'margin:0' }, st.isNew ? 'New writer' : me ? 'Your subjects and style' : `Edit ${e.nameAr}`)),
    h('div', { class: 'meta' }, me ? 'Used for ideas, drafts and pictures. Your name and photo are changed on the site itself, on your page.' : 'Emblem: used on their page and picture cards. Article headers are drawn scenes, in the art style described below.'),
    designs,
    h('div', { class: 'grid2' },
      st.isNew ? box('slug', 'Address in English: /authors/<this>/. It can’t change later', { dir: 'ltr', placeholder: 'sara' }) : null,
      box('nameAr', 'Name'), box('nameLatin', 'Name in Latin letters', { dir: 'ltr' }), box('tagline', 'Subject, in 2–4 words')),
    box('topics', 'Topics, one per line', { rows: 6 }),
    box('bio', me ? 'Bio (“Put header on my page” shows it there, up to 160 letters)' : 'Bio, shown on their page', { rows: 2 }),
    box('voice', 'How they write (for Claude, never shown)', { rows: 3 }),
    box('scene', 'Art style of the article headers (for Claude, never shown): technique, colours, light, usual objects', { rows: 5 }),
    h('div', { class: 'toolbar' },
      h('label', { class: 'meta' }, 'Colour ', h('input', { type: 'color', value: e.accent, onchange: (ev) => { e.accent = ev.target.value; renderStudio(); } })),
      h('label', { class: 'meta' }, 'Category ', h('select', { onchange: (ev) => { e.category = ev.target.value; } }, d.categories.map((c) => h('option', { value: c.category, selected: c.category === e.category }, c.title)))),
      me ? null : h('label', { class: 'meta' }, h('input', { type: 'checkbox', checked: e.active !== false, onchange: (ev) => { e.active = ev.target.checked; } }), 'Active')),
    h('div', { class: 'toolbar' },
      h('button', { class: 'btn primary', onclick: () => change(async () => {
        await api('/api/personas/save', { persona: e, isNew: st.isNew });
        if (st.isNew && st.suggested) { await api('/api/personas/suggestions/remove', { slug: st.suggested }).catch(() => {}); st.trends = null; }
        st.who = e.slug.trim().toLowerCase(); st.editing = null; st.suggested = null;
      }, me ? 'Saved' : 'Saved. Publish the site to update their page') }, 'Save'),
      h('button', { class: 'btn', onclick: () => { st.editing = null; st.suggested = null; renderStudio(); } }, 'Cancel'),
      !st.isNew && e.collection === 'house' ? h('button', { class: 'btn danger', onclick: () => { if (confirm(`Delete the writer ${e.nameAr}?`)) change(async () => { await api('/api/personas/remove', { slug: e.slug }); st.editing = null; st.who = d.me; }, 'Deleted'); } }, 'Delete') : null));
}

// ── Make ──
function makeCard(d, p) {
  const k = KIND[st.kind];
  const input = h('input', { id: 'st-topic', dir: 'auto', placeholder: k.ask, value: st.topic, class: 'st-topic', oninput: (e) => { st.topic = e.target.value; st.idea = ''; st.trend = null; }, onkeydown: (e) => { if (e.key === 'Enter') make(); } });
  const make = () => {
    if (st.kind === 'quote') return searchQuotes();
    if (st_busy()) return toast('Claude is still busy with the last one', true);
    const body = { writer: p.slug, kind: st.kind, topic: st.topic, idea: st.idea, trend: st.trend, count: st.count, model: st.model, force: st.force };
    start('/api/studio/make', body, 'Claude has started. It takes a few minutes').then(() => { if (st_busy()) { st.topic = st.idea = ''; st.trend = null; renderStudio(); } });
  };
  return h('div', { class: 'card', id: 'st-make' },
    h('h3', {}, `Make something for ${p.slug === d.me ? 'your page' : p.nameAr}`),
    h('div', { class: 'st-kinds', role: 'group' }, Object.entries(KIND).map(([id, x]) => h('button', { class: id === st.kind ? 'on' : '', 'aria-pressed': String(id === st.kind), onclick: () => { st.kind = id; st.quotes = null; renderStudio(); } }, h('span', { class: 'ic' }, x.icon), x.name))),
    h('p', { class: 'meta' }, k.hint),
    h('div', { class: 'toolbar' }, input, h('button', { class: 'btn primary big', disabled: st.kind !== 'quote' && (st_busy() || p.active === false), onclick: make }, st.kind === 'quote' ? 'Find quotes' : `Write ${st.count > 1 ? st.count + ' drafts' : 'a draft'}`)),
    st.idea ? h('p', { class: 'meta' }, `Idea: ${st.idea}`) : null,
    st.kind === 'quote' ? quotePicker(p) : h('details', {}, h('summary', { class: 'meta' }, 'Options'), h('div', { class: 'toolbar', style: 'margin-top:8px' },
      h('label', { class: 'meta' }, 'How many ', h('input', { type: 'number', min: 1, max: 3, value: st.count, style: 'width:56px', onchange: (e) => { st.count = Math.min(3, Math.max(1, Number(e.target.value) || 1)); renderStudio(); } })),
      h('label', { class: 'meta' }, 'Claude model ', h('select', { onchange: (e) => { st.model = e.target.value; } }, d.models.map((m) => h('option', { value: m, selected: m === st.model }, m || 'default')))),
      st.kind === 'article' && p.slug !== d.me ? h('label', { class: 'meta' }, h('input', { type: 'checkbox', checked: st.force, onchange: (e) => { st.force = e.target.checked; } }), `Go over the weekly limit (${p.week + p.drafts} of ${d.caps.perPersona} used)`) : null)),
    st.kind === 'photo' ? ownPicture(p) : null);
}

async function searchQuotes() {
  if (!st.topic.trim()) return toast('Type a word, or a name', true);
  try { st.quotes = (await api('/api/studio/quotes?q=' + encodeURIComponent(st.topic))).quotes; } catch (e) { return toast(e.message, true); }
  renderStudio();
}
function quotePicker(p) {
  const share = (body) => change(() => api('/api/studio/quote', { writer: p.slug, ...body }), 'Published');
  const own = st.own;
  return h('div', {},
    st.quotes ? (st.quotes.length ? h('div', { class: 'st-quotes' }, st.quotes.map((q) => h('div', { class: 'row', dir: 'rtl' },
      h('div', { class: 'body' }, h('div', {}, `«${q.text}»`), h('div', { class: 'meta' }, q.who, q.source ? h('span', {}, q.source) : null, h('span', {}, `♥ ${q.likes.toLocaleString()}`))),
      st.published[p.slug]?.posts?.some((x) => x.type === 'quote' && x.title === q.text) ? h('span', { class: 'meta ok' }, '✓ Published') : h('button', { class: 'btn primary', onclick: () => share({ id: q.id }) }, 'Publish')))) : h('p', { class: 'meta' }, 'Nothing found. Try one word, or only the family name.')) : null,
    own ? h('div', { class: 'st-form', style: 'margin-top:10px' },
      h('textarea', { dir: 'rtl', rows: 3, placeholder: 'الاقتباس', oninput: (e) => { own.text = e.target.value; } }, own.text),
      h('div', { class: 'grid2' }, h('input', { dir: 'rtl', placeholder: 'قائله', value: own.author, oninput: (e) => { own.author = e.target.value; } }), h('input', { dir: 'rtl', placeholder: 'المصدر (كتاب، خطاب…)', value: own.source, oninput: (e) => { own.source = e.target.value; } })),
      h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: () => share(own).then(() => { if (!st.data?.allDrafts) return; st.own = null; renderStudio(); }) }, 'Publish'), h('button', { class: 'btn', onclick: () => { st.own = null; renderStudio(); } }, 'Cancel')))
      : h('button', { class: 'btn', onclick: () => { st.own = { text: '', author: '', source: '' }; renderStudio(); } }, 'Type one yourself'));
}

function ownPicture(p) {
  const x = st.picture;
  const pick = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', onchange: (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const r = new FileReader();
    r.onload = () => { st.picture = { data: r.result, caption: '', tags: '' }; renderStudio(); };
    r.readAsDataURL(file);
  } });
  return h('details', { open: !!x, style: 'margin-top:8px' }, h('summary', { class: 'meta' }, 'Or publish a picture of your own'),
    h('div', { class: 'st-form', style: 'margin-top:8px' }, pick, x ? [
      h('img', { src: x.data, alt: '', style: 'max-width:240px;border-radius:8px' }),
      h('textarea', { dir: 'rtl', rows: 2, placeholder: 'تعليق على الصورة', oninput: (e) => { x.caption = e.target.value; } }, x.caption),
      h('input', { dir: 'rtl', placeholder: 'وسوم، بينها فواصل', value: x.tags, oninput: (e) => { x.tags = e.target.value; } }),
      h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onclick: () => change(async () => { await api('/api/studio/picture', { writer: p.slug, ...x }); st.picture = null; }, 'Published') }, 'Publish'), h('button', { class: 'btn', onclick: () => { st.picture = null; renderStudio(); } }, 'Cancel')),
    ] : null));
}

// ── Ideas ──
function ideasCard(d, p) {
  const ideas = d.ideas[p.slug] ?? [];
  const trends = d.trending[p.slug] ?? [];
  const trendOf = (t) => ({ keyword: t.keyword, source: t.where.startsWith('Google') ? 'google' : 'catalog', geos: t.where.replace('Google ', ''), context: t.titles });
  return h('div', { class: 'card' },
    h('div', { class: 'toolbar', style: 'margin:0' }, h('h3', { style: 'margin:0;flex:1' }, 'Ideas'),
      h('button', { class: 'btn' + (ideas.length ? '' : ' primary'), disabled: st_busy(), onclick: () => start('/api/studio/ideas', { writer: p.slug, model: st.model }, 'Claude is reading the trends') }, ideas.length ? 'New ideas' : 'Get ideas from the trends')),
    trends.length ? h('div', { style: 'margin-top:10px' }, h('div', { class: 'meta' }, 'Trending now, for this writer. Press one to use it.'),
      h('div', { class: 'st-topics', dir: 'rtl' }, trends.map((t) => h('button', { class: 'chip', title: [t.where, ...t.titles.slice(0, 2)].join('\n'), onclick: () => use(st.kind, t.keyword, st.kind === 'article' ? { trend: trendOf(t) } : {}) }, t.keyword))))
      : h('p', { class: 'meta' }, 'Nothing trending fits this writer today. Ideas will come from their topics.'),
    ideas.length ? h('div', { style: 'margin-top:8px' }, ideas.map((i) => h('div', { class: 'row' },
      h('span', { class: 'st-kind', title: KIND[i.kind].name }, KIND[i.kind].icon),
      h('div', { class: 'body' }, h('div', { class: 'title', dir: 'auto' }, i.title), h('div', { class: 'meta', dir: 'auto' }, KIND[i.kind].name, h('span', {}, i.why), i.trend ? h('span', { class: 'pill' }, `📈 ${i.trend}`) : null)),
      h('button', { class: 'btn primary', onclick: () => use(i.kind, i.title, { idea: i.why }) }, 'Use'),
      h('button', { class: 'btn', 'aria-label': 'Remove this idea', title: 'Remove', onclick: () => change(() => api('/api/studio/idea/remove', { writer: p.slug, id: i.id })) }, '✕')))) : null);
}

// ── Drafts ──
async function openDraft(x) {
  if (st.open === x.file) { st.open = ''; st.draft = null; return renderStudio(); }
  try { st.draft = await api('/api/studio/draft?file=' + encodeURIComponent(x.file)); } catch (e) { return toast(e.message, true); }
  st.open = x.file; st.tab = 'preview'; st.ai = true; st.category = ''; st.cardV++;
  renderStudio();
}
const pictureOf = (x) => (x.kind === 'article' ? `/api/personas/draft/header?file=${encodeURIComponent(x.file)}&v=${st.cardV}-${x.modified}` : x.kind === 'photo' ? `/api/studio/card?file=${encodeURIComponent(x.file)}&v=${st.cardV}-${x.modified}` : '');
function draftRow(d, x, named = false) {
  const p = d.personas.find((y) => y.slug === x.writer);
  const isOpen = st.open === x.file;
  const row = h('div', { class: 'row' },
    pictureOf(x) ? h('img', { src: pictureOf(x), loading: 'lazy', alt: '', style: x.kind === 'photo' ? 'width:52px;height:65px' : 'width:120px;height:63px' }) : h('span', { class: 'st-kind' }, KIND[x.kind].icon),
    h('div', { class: 'body' },
      h('div', { class: 'title', dir: 'auto' }, x.title), h('div', { class: 'preview', dir: 'auto' }, x.sub),
      h('div', { class: 'meta', dir: 'auto' }, named ? h('b', {}, p?.nameAr ?? x.writer) : null, KIND[x.kind].name, x.kind === 'photo' ? null : h('span', {}, `${x.words} words, ${x.links} sources`), x.trend ? h('span', { class: 'pill' }, `📈 ${x.trend}`) : null),
      x.stop.length ? h('div', { class: 'meta bad' }, 'Fix first: ' + x.stop.join(' · ')) : x.warn.length ? h('div', { class: 'meta' }, '⚠ ' + x.warn.join(' · ')) : h('div', { class: 'meta ok' }, '✓ Checks pass')),
    h('button', { class: 'btn' + (isOpen ? '' : ' primary'), onclick: () => openDraft(x) }, isOpen ? 'Close' : 'Review'));
  return isOpen && st.draft ? h('div', {}, row, draftBox(d, p, x)) : row;
}

const LABELS = { title: 'Title', description: 'Two-sentence summary', author: 'Author', genre: 'Genre', year: 'Year', tags: 'Tags, with commas', name: 'Name', tagline: 'Known as', nationality: 'Nationality', years: 'Years', caption: 'Text under the picture', source: 'Source, in Arabic', url: 'Source’s address' };
function draftBox(d, p, x) {
  const dr = st.draft;
  const me = x.writer === d.me;
  const keys = x.kind === 'article' ? (me ? ['title', 'tags'] : ['title', 'description']) : d.fields[x.kind];
  const save = () => api('/api/studio/save', { file: x.file, fields: Object.fromEntries(keys.map((k) => [k, dr.fields[k] ?? ''])), body: dr.body });
  const reread = async () => { dr.html = (await api('/api/studio/draft?file=' + encodeURIComponent(x.file))).html; st.cardV++; };
  const publish = () => {
    if (!confirm(`Publish it on ${me ? 'your page' : `${p.nameAr}’s page`} now? Everyone sees it at once.`)) return;
    change(async () => {
      await save();
      const r = x.kind === 'article'
        ? await api('/api/personas/draft/approve', { file: x.file, force: st.force, ai: st.ai, category: st.category })
        : await api('/api/studio/publish', { file: x.file, ai: st.ai });
      st.open = ''; st.draft = null;
      return r;
    }, (r) => (r.problem ? `Saved, but not live yet: ${r.problem}` : 'It’s live'));
  };
  // Sandboxed with nothing allowed: the text comes from the web through Claude.
  const frame = h('iframe', { sandbox: '', class: 'st-preview', title: 'Preview', srcdoc: `<!doctype html><meta charset="utf-8"><style>body{font:17px/2 "Geeza Pro",Tahoma,sans-serif;max-width:680px;margin:20px auto;padding:0 18px;color:#e9e6e0;background:#111}a{color:#ffa94d}h2{font-size:21px}blockquote{border-inline-start:3px solid #ff8c00;margin:0;padding-inline-start:14px}</style><body dir="rtl">${dr.html}` });
  const words = (dr.body.match(/[^.!؟\n(\[\]]{50,120}/)?.[0] ?? x.title).trim();
  return h('div', { class: 'st-draft' },
    h('p', { class: 'meta' }, x.kind === 'photo' ? 'Open the source and check each line against it.' : 'Before publishing: open two or three of its links and check the names, dates and numbers.', me ? ' It goes out under your name, so make it yours.' : ''),
    pictureOf(x) ? h('img', { src: pictureOf(x), alt: 'Its picture', class: x.kind === 'photo' ? 'st-card' : 'st-cover' }) : null,
    x.kind === 'article' ? h('div', { class: 'toolbar' },
      h('input', { dir: 'auto', class: 'st-topic', placeholder: 'What should the picture show? Leave empty to let Claude choose', value: st.note ?? '', oninput: (e) => { st.note = e.target.value; } }),
      h('button', { class: 'btn', disabled: st_busy(), onclick: () => start('/api/studio/scene', { file: x.file, note: st.note }, 'Claude is drawing. It takes a few minutes').then(() => { st.note = ''; renderStudio(); }) }, x.scene ? 'Draw another picture' : 'Draw the picture')) : null,
    x.kind === 'photo' ? null : h('div', { class: 'subtabs' }, [['preview', 'Read'], ['edit', 'Edit']].map(([id, label]) => h('button', { class: st.tab === id ? 'active' : '', onclick: async () => {
      if (id === 'preview' && st.tab === 'edit') { try { await save(); await reread(); } catch (e) { return toast(e.message, true); } }
      st.tab = id; renderStudio();
    } }, label))),
    x.kind === 'photo' || st.tab === 'edit' ? h('div', { class: 'st-form' },
      h('div', { class: 'grid2' }, keys.map((k) => h('label', { class: 'st-field' }, h('span', { class: 'meta' }, LABELS[k] ?? k), h('input', { dir: k === 'url' ? 'ltr' : 'auto', value: dr.fields[k] ?? '', oninput: (e) => { dr.fields[k] = e.target.value; } })))),
      h('label', { class: 'st-field' }, h('span', { class: 'meta' }, x.kind === 'photo' ? 'Lines on the picture, one each' : 'Text (## starts a section, **bold**, [words](address))'), h('textarea', { dir: 'rtl', rows: x.kind === 'photo' ? 6 : 24, oninput: (e) => { dr.body = e.target.value; } }, dr.body)))
      : frame,
    x.kind === 'photo' && dr.fields.url && /^https?:\/\//.test(dr.fields.url) ? outside(dr.fields.url, 'Open the source', 'link') : null,
    h('div', { class: 'toolbar', style: 'margin-top:10px' },
      h('button', { class: 'btn primary big', onclick: publish }, 'Publish now'),
      h('button', { class: 'btn', onclick: () => change(async () => { await save(); await reread(); }, 'Saved') }, x.kind === 'photo' ? 'Save & redraw' : 'Save'),
      me && x.kind === 'article' ? h('select', { 'aria-label': 'Category', onchange: (e) => { st.category = e.target.value; } }, d.categories.map((c) => h('option', { value: c.category, selected: c.category === (st.category || p.category) }, c.title))) : null,
      me ? h('label', { class: 'meta', title: 'Readers see “بمساعدة الذكاء الاصطناعي” on it. Untick it only if you rewrote it yourself.' }, h('input', { type: 'checkbox', checked: st.ai, onchange: (e) => { st.ai = e.target.checked; } }), 'Say it was made with AI help') : null,
      x.kind === 'photo' ? null : outside('https://www.google.com/search?q=' + encodeURIComponent(`"${words}"`), 'Is it copied?'),
      h('button', { class: 'btn danger', style: 'margin-inline-start:auto', onclick: () => { if (confirm('Delete this draft?')) change(async () => { await api('/api/studio/remove', { file: x.file }); st.open = ''; st.draft = null; }, 'Deleted'); } }, 'Delete')));
}

// ── Published ──
function publishedCard(p) {
  const got = st.published[p.slug];
  if (!got) {
    st.published[p.slug] = { loading: true };
    api('/api/studio/published?writer=' + p.slug).catch((e) => ({ error: e.message })).then((r) => { st.published[p.slug] = r; if (state.tab === 'studio' && st.who === p.slug && !document.activeElement?.matches('input, textarea')) renderStudio(); });
  }
  const articles = (p.latest ?? []).filter((a) => !a.communityId).map((a) => ({ type: 'article', title: a.title, slug: a.slug, date: a.pubDate, waiting: got?.waiting?.includes(a.slug), url: `https://elhellal.com/articles/${encodeURIComponent(a.slug)}/` }));
  const posts = [...(got?.posts ?? []), ...articles].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12);
  return h('div', { class: 'card' }, h('h3', {}, 'Published'),
    got?.error ? h('p', { class: 'meta bad' }, got.error) : null,
    posts.length ? posts.map((x) => h('div', { class: 'row' }, h('span', { class: 'st-kind' }, KIND[x.type]?.icon ?? '·'),
      h('div', { class: 'body' }, h('a', { class: 'link', dir: 'auto', href: x.url, target: '_blank', rel: 'noopener' }, x.title.slice(0, 140)), h('div', { class: 'meta' }, KIND[x.type]?.name ?? x.type, h('span', {}, new Date(x.date).toLocaleDateString('en-GB', { dateStyle: 'medium' })), x.waiting ? h('span', { class: 'pill bad' }, 'Not live yet') : null)),
      x.waiting ? h('button', { class: 'btn primary', onclick: () => change(() => api('/api/studio/golive', { writer: p.slug, slug: x.slug }), 'It’s live') }, 'Publish now') : null,
      x.id && x.type === 'article' ? h('button', { class: 'btn', onclick: () => { const title = prompt('New title', x.title)?.trim(); if (title && title !== x.title) change(() => api('/api/studio/retitle', { writer: p.slug, id: x.id, title }), 'Renamed'); } }, 'Rename') : null))
      : h('p', { class: 'meta' }, !got || got.loading ? 'Reading…' : 'Nothing yet.'),
    got?.posts?.length ? h('p', { class: 'meta' }, 'To take a post down or delete it: ', h('a', { class: 'link', onclick: () => { com.state = 'live'; com.data = null; go('community'); } }, 'To review → Live')) : null);
}

// ── Everything about the writers as a group ──
function allWriters(d) {
  const caps = { ...d.caps };
  const t = st.trends;
  const running = st_busy();
  const suggest = (category) => start('/api/personas/suggest', { count: st.suggestCount, model: st.model, category }, 'Claude is designing writers');
  const load = async (refresh) => { st.trendsLoading = true; renderStudio(); try { st.trends = await api('/api/personas/trends' + (refresh ? '?refresh=1' : '')); } catch (e) { toast(e.message, true); } st.trendsLoading = false; st.data = null; renderStudio(); };
  return h('details', { open: st.more, ontoggle: (e) => { st.more = e.target.open; } }, h('summary', { style: 'margin:22px 0 10px;font-weight:600' }, 'Weekly limit and new writers'),
    h('div', { class: 'card' }, h('h3', {}, 'Weekly limit for house articles'),
      h('p', { class: 'meta' }, `${d.weekTotal} of ${d.caps.total} approved in the last 7 days. The limit protects the site: search engines distrust many AI-made articles at once. Your own page has none.`),
      h('div', { class: 'toolbar' },
        h('label', { class: 'meta' }, 'Each writer ', h('input', { type: 'number', min: 0, max: 100, value: caps.perPersona, style: 'width:64px', oninput: (e) => { caps.perPersona = e.target.value; } })),
        h('label', { class: 'meta' }, 'All together ', h('input', { type: 'number', min: 0, max: 100, value: caps.total, style: 'width:64px', oninput: (e) => { caps.total = e.target.value; } })),
        h('button', { class: 'btn', onclick: () => change(() => api('/api/personas/caps', caps), 'Saved') }, 'Save'))),
    h('div', { class: 'card' },
      h('div', { class: 'toolbar', style: 'margin:0' }, h('h3', { style: 'margin:0;flex:1' }, 'Rising subjects nobody writes about'),
        h('button', { class: 'btn', disabled: st.trendsLoading, onclick: () => load(!!t) }, st.trendsLoading ? 'Loading…' : t ? 'Refresh' : 'Show')),
      t ? [t.gaps.length ? t.gaps.slice(0, 8).map((g) => h('div', { class: 'row' }, h('div', { class: 'body' }, h('div', { class: 'title', dir: 'auto' }, g.title), h('div', { class: 'meta', dir: 'auto' }, g.keywords.slice(0, 10).join('، '))),
          h('button', { class: 'btn', disabled: running, onclick: () => suggest(g.category) }, 'Suggest a writer'))) : h('p', { class: 'meta' }, 'Every rising subject has a writer.'),
        t.suggestions.map((s) => h('div', { class: 'row' }, face({ style: s.style, accent: s.accent || '#888888' }, 48),
          h('div', { class: 'body' }, h('div', { class: 'title', dir: 'auto' }, `${s.nameAr ?? s.slug} · ${s.tagline ?? ''}`), h('div', { class: 'meta', dir: 'auto' }, s.why ?? s.bio ?? '')),
          h('button', { class: 'btn primary', onclick: () => { const { why, keywords, ...rest } = s; st.editing = { ...WRITER_BLANK, ...rest, topics: Array.isArray(s.topics) ? s.topics : [], active: true }; st.isNew = true; st.suggested = s.slug; renderStudio(); scrollTo(0, 0); } }, 'Look & add'),
          h('button', { class: 'btn', onclick: () => change(async () => { await api('/api/personas/suggestions/remove', { slug: s.slug }); st.trends = await api('/api/personas/trends'); }) }, '✕')))] : null));
}

// ─── Today ───
const td = { queue: null, git: null, at: 0 };
async function renderToday() {
  if (Date.now() - td.at > 30_000) {
    if (!td.at) paint('today', h('div', { class: 'empty' }, 'Looking…'));
    td.at = Date.now();
    const [queue, git] = await Promise.all([api('/api/community/queue?state=pending').catch((e) => ({ error: e.message })), api('/api/publish/git').catch(() => null), loadStudio().catch((e) => toast(e.message, true)), publish.poll()]);
    Object.assign(td, { queue, git });
  } else await loadStudio().catch((e) => toast(e.message, true));
  if (state.tab !== 'today' || !st.data) return;
  const d = st.data;
  const me = d.personas.find((p) => p.slug === d.me);
  const { counts = {}, error } = td.queue ?? {};
  const files = (td.git?.totalFiles ?? 0) + (td.git?.otherChanges ?? 0);
  const box = (label, value, sub, on, cls = '') => h('button', { class: `kpi ${cls}`, onclick: on }, h('div', { class: 'kpi-label' }, label), h('div', { class: 'kpi-value' }, value), h('div', { class: 'kpi-sub' }, sub));
  const open = (slug, then) => { st.who = slug; localStorage.setItem('studio-writer', slug); st.editing = null; st.open = ''; go('studio'); then?.(); };
  const trends = (d.trending[d.me] ?? []).slice(0, 12);
  draw('today',
    d.live ? null : h('div', { class: 'banner' }, 'Practice mode: this admin is connected to the local copy of the site.'),
    h('div', { class: 'kpis' },
      box('From readers', error ? '–' : counts.pending ?? 0, error ? 'The posts server didn’t answer' : 'to approve', () => { com.state = 'pending'; com.data = null; go('community'); }, counts.pending ? 'warn' : ''),
      box('Reported', error ? '–' : counts.reported ?? 0, 'by readers', () => { com.state = 'reported'; com.data = null; go('community'); }, counts.reported ? 'warn' : ''),
      box('Drafts', d.allDrafts.length, 'to review in the Studio', () => open(d.allDrafts[0]?.writer ?? d.me), d.allDrafts.length ? 'warn' : ''),
      box('Changed files', files, publish.last?.builtAt ? `last build ${new Date(publish.last.builtAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}` : 'no complete build yet', () => go('publish'))),
    h('div', { class: 'card' }, h('h3', {}, 'Make something for your page'),
      h('div', { class: 'st-kinds' }, Object.entries(KIND).map(([id, k]) => h('button', { onclick: () => open(d.me, () => use(id, '')) }, h('span', { class: 'ic' }, k.icon), k.name))),
      trends.length ? [h('div', { class: 'meta', style: 'margin-top:12px' }, 'Trending in your subjects'), h('div', { class: 'st-topics', dir: 'rtl' }, trends.map((t) => h('button', { class: 'chip', title: t.titles.slice(0, 2).join('\n'), onclick: () => open(d.me, () => use('article', t.keyword)) }, t.keyword)))] : null,
      (d.ideas[d.me] ?? []).slice(0, 3).map((i) => h('div', { class: 'row' }, h('span', { class: 'st-kind' }, KIND[i.kind].icon), h('div', { class: 'body' }, h('div', { class: 'title', dir: 'auto' }, i.title), h('div', { class: 'meta' }, i.why)), h('button', { class: 'btn', onclick: () => open(d.me, () => use(i.kind, i.title, { idea: i.why })) }, 'Use')))),
    h('div', { class: 'card' }, h('h3', {}, 'House writers'),
      h('p', { class: 'meta' }, 'Those with something trending today come first.'),
      h('div', { class: 'st-writers', style: 'margin:0' }, d.personas.filter((p) => p.slug !== d.me && p.active !== false).sort((a, b) => (d.trending[b.slug]?.length ?? 0) - (d.trending[a.slug]?.length ?? 0)).slice(0, 12).map((p) => h('button', { class: 'st-writer', title: p.tagline, onclick: () => open(p.slug) }, face(p, 44), h('span', { dir: 'auto' }, p.nameAr), d.trending[p.slug]?.length ? h('span', { class: 'badge', title: 'Trends that fit' }, d.trending[p.slug].length) : null)))),
    h('div', { class: 'card' }, h('h3', {}, 'The site'),
      h('div', { class: 'toolbar', style: 'margin:0' }, [['', 'Home'], ['articles/', 'Articles'], ['books/', 'Books'], ['sayings/', 'Quotes'], ['people/', 'Biographies'], ['authors/', 'Writers'], [`authors/${me.slug}/`, 'Your page']].map(([at, label]) => outside('https://elhellal.com/' + at, label)))));
}
