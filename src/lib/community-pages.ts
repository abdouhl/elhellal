/**
 * Pages of the community version drawn in two places: by the site Worker for
 * whoever opens the address (search engines, link previews, the first paint) and
 * by the page's own script afterwards. One markup, so nothing moves when the
 * script takes over. Pure code.
 */
import { hrefOf } from './community-routes';
import { fnv1a } from './hash';
import { resizeImage } from './images';
import { escapeHtml } from './shell-template';

type Any = any;
const esc = (v: unknown) => escapeHtml(String(v ?? ''));
const list = (...facts: unknown[]) => esc(facts.filter(Boolean).join('، '));

/** What the lists carry of a book and a person; their files in /community-data/ add the rest. */
export const bookCard = (b: Any) => ({ slug: b.slug, title: b.title, author: b.author, authorSlug: b.authorSlug, cover: b.cover, year: b.year, genre: b.genre, summary: b.summary });
/** Someone quoted here whose life isn't written yet: a page of their quotes. */
export const voiceCard = (a: Any) => ({ slug: a.slug, name: a.name, image: a.image, voice: true });
/** Where someone quoted has a page: every author on the quotes site does. */
export const voiceOf = (q: { author: string; page?: string }) => q.page || q.author.trim().replace(/\s+/g, '-');
/** A book's slug on the quotes site, as far as its title tells. */
export const quotedSlug = (title: string) => title.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
export const personCard = (a: Any) => ({ slug: a.slug, name: a.name, image: a.image, tagline: a.tagline, years: a.born ? `${a.born.year}${a.died ? ` – ${a.died.year}` : ''}` : '', nationality: a.nationality, summary: a.summary });

/** The same page on the sibling site, which search engines know: the one they should list while both exist. */
export const fullPage = (kind: 'book' | 'person' | 'voice', slug: string) => `https://${{ book: 'books', person: 'biographies', voice: 'quotes' }[kind]}.elhellal.com/${encodeURIComponent(slug)}/`;
export const quotePage = (id: string, author: string, slug?: string) => `https://quotes.elhellal.com/${encodeURIComponent(slug || author.trim().replace(/\s+/g, '-'))}/${encodeURIComponent(id)}/`;

/** «اقتباس واحد» / «اقتباسان» / «5 اقتباسات» / «12 اقتباساً» / «200 اقتباس». */
export const countQuotes = (n: number) => {
    const r = n % 100;
    return n === 1 ? 'اقتباس واحد' : n === 2 ? 'اقتباسان' : `${n} ${r >= 3 && r <= 10 ? 'اقتباسات' : r > 10 ? 'اقتباساً' : 'اقتباس'}`;
};

export const TITLES = {
    book: (title: string) => `ملخص كتاب ${title} | الهلال`,
    person: (name: string) => `سيرة ${name} | الهلال`,
    voice: (name: string) => `اقتباسات ${name} | الهلال`,
    said: (name: string, book?: string) => (book ? `اقتباسات من ${book} - ${name} | الهلال` : `كل اقتباسات ${name} | الهلال`),
    quote: (author: string) => `اقتباس من ${author} | الهلال`,
    page: (title: string) => `${title} | الهلال`,
    books: 'ملخصات الكتب | الهلال',
    people: 'السير | الهلال',
    sayings: 'اقتباسات وأقوال | الهلال',
};

/** The markdown the summaries use: headings, paragraphs, lists, bold. */
const inline = (t: string) =>
    esc(t)
        // [name](book/slug): written by linkNames.
        .replace(/\[([^\]]+)\]\(((?:book|person)\/[^)\s]+)\)/g, (_, label: string, path: string) => `<a href="${hrefOf(path)}">${label}</a>`)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
/**
 * Links the first mention of each name in a text to its page. `names`: what to
 * look for → its path. Not in headings, never one inside another, `most` at the most.
 */
export function linkNames(text: string, names: Array<[name: string, path: string]>, most = 8): string {
    const spots: Array<{ from: number; name: string; path: string }> = [];
    for (const [name, path] of [...names].sort((a, b) => b[0].length - a[0].length)) {
        for (let from = text.indexOf(name); from >= 0; from = text.indexOf(name, from + 1)) {
            const heading = text.startsWith('#', text.lastIndexOf('\n', from) + 1);
            const whole = !/[\p{L}\p{M}\p{N}]/u.test(`${text[from - 1] ?? ' '}${text[from + name.length] ?? ' '}`);
            if (heading || !whole || spots.some((s) => from < s.from + s.name.length && s.from < from + name.length)) continue;
            if (!spots.some((s) => s.path === path)) spots.push({ from, name, path });
            break;
        }
    }
    let out = text;
    for (const s of spots.sort((a, b) => a.from - b.from).slice(0, most).reverse()) out = `${out.slice(0, s.from)}[${s.name}](${s.path})${out.slice(s.from + s.name.length)}`;
    return out;
}
const blocks = (s: string) =>
    s.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean)
        .map((b) => (/^[-*] /.test(b) ? `<ul>${b.split(/\n(?=[-*] )/).map((l) => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>` : `<p>${inline(b)}</p>`)).join('');
type Section = [title: string, html: string];
const sectionsOf = (md: string): Section[] =>
    md.split(/^## /m).map((part, i): Section => {
        const end = i ? part.indexOf('\n') : 0;
        return i ? [part.slice(0, end < 0 ? undefined : end).trim(), end < 0 ? '' : blocks(part.slice(end))] : ['', blocks(part)];
    }).filter(([title, html]) => title || html);

/** What pages show of each other. */
export type Linked = [slug: string, title: string, by: string, image?: string];
export const crumbs = (list: string, name: string, title: string) => `<nav class="crumbs" aria-label="مسار التنقل"><a href="/">الرئيسية</a> › <a href="/${list}/">${name}</a> › <span>${esc(title)}</span></nav>`;
const articles = (list: Linked[] | undefined, about: string) =>
    list?.length ? `<section class="linked"><h2>مقالات عن ${esc(about)}</h2><ul>${list.map(([slug, title, by, image]) => `<li><a href="${hrefOf(`post/s:${slug}`)}">${image ? `<img src="${esc(resizeImage(image, 160))}" alt="" loading="lazy" width="80" height="80">` : ''}<span><b>${esc(title)}</b><small>${esc(by)}</small></span></a></li>`).join('')}</ul></section>` : '';
const shelf = (title: string, list: Any[] | undefined, tile: (x: Any) => string) => (list?.length ? `<section class="shelf"><h2>${title}</h2><div class="grid">${list.map(tile).join('')}</div></section>` : '');
export const minutes = (...texts: string[]) => Math.max(1, Math.round(texts.join(' ').split(/\s+/).length / 180));

/** `data-label`: what to draw in its place if the picture doesn't load. */
export const volume = (b: Any, lazy = '') => `<span class="volume"><img src="${esc(b.cover)}" alt="" ${lazy} data-label="${esc(b.title)}"></span>`;
export const glow = (b: Any, lazy = '') => `<img class="glow" src="${esc(b.cover)}" alt="" ${lazy}>`;

/** `extra`: buttons. */
export const bookHero = (b: Any, extra = '') =>
    `${b.slug ? crumbs('books', 'ملخصات الكتب', b.title) : ''}<header class="hero book">${glow(b)}${volume(b)}<div><h1>${esc(b.title)}</h1><p class="who">${b.authorSlug ? `<a href="${hrefOf(`person/${b.authorSlug}`)}">${esc(b.author)}</a>` : esc(b.author)}</p><p class="facts">${list(b.genre, b.year, b.text && `قراءة ${minutes(b.text)} د`)}</p>${extra}</div></header>`;
export const personHero = (s: Any, extra = '') =>
    `${s.slug ? crumbs('people', 'السير', s.name) : ''}<header class="hero person"><img src="${esc(s.image)}" alt="${esc(s.name)}" data-label="${esc(s.name)}"><div><h1>${esc(s.name)}</h1><p class="who">${s.voice ? countQuotes(s.total) : esc(s.tagline)}</p><p class="facts">${list(s.years, s.nationality, s.sections && `قراءة ${minutes(...s.sections.map((x: Any) => x.text))} د`)}</p>${extra}</div></header>`;

/** What a page has under its text besides more text: where its ads go (the page's script fills them in). */
type Ads = (place: string) => string;
const noAds: Ads = () => '';
const LONG = 4;
/** Sections with a table of contents, an ad after the second and, in a long one, after the sixth. */
const chapters = (list: Section[], ads: Ads) => {
    const toc = list.filter(([title]) => title).length >= LONG ? `<details class="toc"><summary>في هذه الصفحة</summary><ol>${list.map(([title], i) => (title ? `<li><a href="#s${i + 1}">${esc(title)}</a></li>` : '')).join('')}</ol></details>` : '';
    return toc + list.map(([title, html], i) => `${title ? `<h2 id="s${i + 1}">${esc(title)}</h2>` : ''}${html}${list.length >= LONG && (i === 1 || (i === 5 && list.length > 7)) ? ads(`text${i}`) : ''}`).join('');
};

/** Quotes on the page of who said them or of their book; the rest under a button, so they are there without a script. */
const FIRST_QUOTES = 20;
/** More than this and the page gets heavy: they are all in the search. */
export const MOST_QUOTES = 200;
export type Said = [id: string, text: string, from?: number];
/** A book someone is quoted from; `summary`: the slug of its summary here. */
export type Source = [slug: string, title: string, count: number, summary?: string];
const said = (list: Said[]) => list.map(([id, text]) => `<li><a href="${hrefOf(`post/q:${id}`)}">${esc(text)}</a></li>`).join('');
const quoteList = (title: string, quotes: Said[] | undefined, total: number, ads: Ads, all?: string) =>
    quotes?.length
        ? `<section class="quotes"><h2 id="quotes">${title} <small>${total}</small></h2><ul>${said(quotes.slice(0, FIRST_QUOTES))}</ul>${ads('quotes')}${quotes.length > FIRST_QUOTES ? `<details><summary>${total > quotes.length ? `أشهر ${countQuotes(quotes.length)}` : 'كل الاقتباسات'}</summary><ul>${said(quotes.slice(FIRST_QUOTES))}</ul></details>` : ''}${all && total > quotes.length ? `<p class="further"><a href="${hrefOf(`said/${all}`)}">كل الاقتباسات (${total})</a></p>` : ''}</section>`
        : '';

/** Amazon Associates tag. Empty: a plain search link, which earns nothing. */
export const AMAZON_TAG = '';
const buy = (b: Any) => `<p class="further"><a class="main" href="https://www.amazon.sa/s?k=${encodeURIComponent(`${b.title} ${b.author}`)}${AMAZON_TAG ? `&amp;tag=${AMAZON_TAG}` : ''}" target="_blank" rel="nofollow sponsored noopener">ابحث عن الكتاب في أمازون</a></p>`;

/** A book of the site's own, under its hero. */
export const bookBody = (b: Any, ads: Ads = noAds) =>
    `<div class="reading"><p class="lead">${esc(b.summary)}</p>${b.award ? `<p class="award">${esc(b.award)}</p>` : ''}${b.ideas?.length ? `<h2>أهم الأفكار</h2><ul>${b.ideas.map((i: string) => `<li>${esc(i)}</li>`).join('')}</ul>` : ''}${chapters(sectionsOf(b.text ?? ''), ads)}${b.who && !/^## لمن هذا الكتاب/m.test(b.text ?? '') ? `<h2>لمن هذا الكتاب</h2><p>${esc(b.who)}</p>` : ''}${buy(b)}${quoteList('من اقتباسات الكتاب', b.quotes, b.total, ads, b.said)}</div>${articles(b.articles, `«${b.title}» و${b.author}`)}${shelf('قد يعجبك أيضاً', b.similar, bookTile)}`;
const facts = (s: Any) => {
    const at = (x: Any) => [x.year, x.place].filter(Boolean).join('، ');
    const rows = [['الميلاد', s.born && at(s.born)], ['الوفاة', s.died && at(s.died)], ['الجنسية', s.nationality], ['المجال', s.roles?.join('، ')]].filter(([, v]) => v);
    return rows.length ? `<dl class="about">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : '';
};
/** A person: their life where the site has written it, what they said, and their books. */
export const personBody = (s: Any, ads: Ads = noAds) =>
    `<div class="reading">${s.voice ? '' : `<p class="lead">${esc(s.summary)}</p>`}${facts(s)}${chapters((s.sections ?? []).map((x: Any): Section => [x.title, blocks(x.text)]), ads)}${s.works?.length ? `<h2>أهم الأعمال</h2><ul>${s.works.map((w: Any) => `<li>${esc(w.title)}${w.year ? ` <small>${w.year}</small>` : ''}</li>`).join('')}</ul>` : ''}${quoteList(`من أقوال ${esc(s.name)}`, s.quotes, s.total, ads, s.slug)}</div>${shelf('ملخصات كتب المؤلف', s.books, bookTile)}${articles(s.articles, s.name)}${shelf('قد يهمك أيضاً', s.similar, personTile)}`;

export const bookTile = (b: Any) => `<a class="tile" href="${hrefOf(`book/${b.slug}`)}"><img src="${esc(b.cover)}" alt="" loading="lazy" data-label="${esc(b.title)}"><b>${esc(b.title)}</b><small>${esc(b.author)}</small></a>`;
export const personTile = (s: Any) => `<a class="tile face" href="${hrefOf(`person/${s.slug}`)}"><img src="${esc(s.image)}" alt="" loading="lazy" data-label="${esc(s.name)}"><b>${esc(s.name)}</b><small>${esc(s.years ?? '')}</small></a>`;
export const booksPage = (books: Any[]) => `<h1>ملخصات الكتب</h1><input class="find" type="search" placeholder="ابحث في ${books.length} كتاباً" aria-label="بحث في الكتب"><div class="grid">${books.map(bookTile).join('')}</div>`;
export const peoplePage = (people: Any[], voices: Any[]) => `<h1>السير</h1><input class="find" type="search" placeholder="ابحث عن شخصية" aria-label="بحث في السير"><div class="grid">${people.map(personTile).join('')}</div><h2>أصحاب أشهر الاقتباسات</h2><div class="grid">${voices.map(personTile).join('')}</div>`;

/** الاقتباسات: whose to read, then a stream of all of them (`stream`: its first ones). */
export const sayingsPage = (faces: Any[], stream: string) =>
    `<h1>الاقتباسات</h1><div class="faces">${faces.map((s) => `<a href="${hrefOf(`said/${s.slug}`)}"><img src="${esc(s.image)}" alt="" loading="lazy" width="72" height="72" data-label="${esc(s.name)}"><b>${esc(s.name)}</b></a>`).join('')}</div><p><a class="readmore" href="/people/">كل الشخصيات</a></p>${stream}`;
/** Whose faces: the lists alternate between those with a biography here and those without. */
export const facesOf = (people: Any[], voices: Any[]) => Array.from({ length: 8 }, (_, i) => [people[i], voices[i]]).flat().filter(Boolean);

/** A quote's sheet of colour: one per person quoted. */
export const hueOf = (x: string) => [...x].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);
export const sheet = (who: string) => `style="--sheet:${hueOf(who)}"`;
interface Quoted { text: string; author: string; page?: string; book?: { title: string; at?: string } }
/**
 * What a quote's card says. `href`: the quote's own page. `linked`: one of the site's
 * quotes, where the names lead to everything that person said, or that book.
 */
export const quoteSaid = (q: Quoted, linked = false, href = '') => {
    const who = voiceOf(q);
    const name = (text: string, path: string) => (linked ? `<a href="${hrefOf(`said/${path}`)}">${esc(text)}</a>` : esc(text));
    return `<blockquote class="${q.text.length > 160 ? 'long' : q.text.length < 60 ? 'brief' : ''}">${href ? `<a href="${esc(href)}">${esc(q.text)}</a>` : esc(q.text)}</blockquote><cite><span>${name(q.author, who)}${q.book?.title ? `، ${name(q.book.title, `${who}/${q.book.at || quotedSlug(q.book.title)}`)}` : ''}</span></cite>`;
};

/** How many quotes a page of all of them starts with, and adds each time. */
export const SAID_STEP = 40;
/** Someone's quotes, or those from one book of theirs. Undefined: they aren't quoted from it. */
export function saidOf(who: Any, all: Said[], book?: string): { quotes: Said[]; total: number; source?: Source } | undefined {
    if (!book) return { quotes: all, total: who.total };
    const at = (who.from as Source[] | undefined)?.findIndex(([slug]) => slug === book) ?? -1;
    if (at < 0) return undefined;
    const source = who.from[at] as Source;
    return { quotes: all.filter((q) => q[2] === at), total: source[2], source };
}
/** The page of all someone said, or of all that is quoted from a book. */
export function saidPage(who: Any, got: NonNullable<ReturnType<typeof saidOf>>, shown = SAID_STEP, ads: Ads = noAds): string {
    const { quotes, total, source } = got;
    const path = `said/${who.slug}`;
    const link = (to: string, text: string, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${hrefOf(to)}">${text}</a>`;
    const chip = ([slug, title, n]: Source) => link(`${path}/${slug}`, `${esc(title)} <small>${n}</small>`);
    const line = ([id, text, from]: Said) => `<li>${link(`post/q:${id}`, esc(text))}${!source && from !== undefined && who.from[from] ? link(`${path}/${who.from[from][0]}`, esc(who.from[from][1]), 'source') : ''}</li>`;
    const FEW = 8;
    const from: Source[] = source ? [] : who.from ?? [];
    return `<article class="page"><nav class="crumbs" aria-label="مسار التنقل"><a href="/">الرئيسية</a> › <a href="/sayings/">الاقتباسات</a> › ${link(`person/${who.slug}`, esc(who.name))}${source ? ` › <span>${esc(source[1])}</span>` : ''}</nav>
        <header class="said-head"><img src="${esc(who.image)}" alt="" width="84" height="84" data-label="${esc(who.name)}"><div><h1>${source ? `اقتباسات من ${esc(source[1])}` : `اقتباسات ${esc(who.name)}`}</h1><p class="facts">${source ? `${esc(who.name)}، ` : ''}${countQuotes(total)}</p></div></header>
        <p class="said-links">${source?.[3] ? link(`book/${source[3]}`, 'اقرأ ملخص الكتاب') : ''}${source ? link(path, `كل اقتباسات ${esc(who.name)}`) : ''}${who.voice ? '' : link(`person/${who.slug}`, 'اقرأ السيرة')}</p>
        ${from.length ? `<nav class="sources" aria-label="حسب الكتاب"><div>${from.slice(0, FEW).map(chip).join('')}</div>${from.length > FEW ? `<details><summary>كل الكتب (${from.length})</summary>${from.map(chip).join('')}</details>` : ''}</nav>` : ''}
        <div class="reading"><section class="quotes"><ul>${quotes.slice(0, 20).map(line).join('')}</ul>${quotes.length > 10 ? ads('said') : ''}${quotes.length > 20 ? `<ul>${quotes.slice(20, shown).map(line).join('')}</ul>` : ''}</section></div>
        ${total > shown ? `<p class="further"><button class="main" data-more-said="${shown + SAID_STEP}">المزيد من الاقتباسات</button></p>` : ''}</article>`;
}

/** Around a quote, from the page of who said it: other things they said (each quote points to different ones), their books, articles. */
export function aroundQuote(id: string, who: Any) {
    const others = (who.quotes as Said[]).filter(([q]) => q !== id);
    const from = others.length ? fnv1a(id) % others.length : 0;
    return { slug: who.slug, name: who.name, image: who.image, tagline: who.tagline, voice: who.voice, total: who.total, quotes: [...others.slice(from), ...others.slice(0, from)].slice(0, 5), books: who.books?.slice(0, 4), articles: who.articles?.slice(0, 4) };
}
export function quoteLinks(q: { book?: { slug: string; title: string } }, who: ReturnType<typeof aroundQuote>): string {
    const book = q.book?.slug ? who.books?.find((b: Any) => b.slug === q.book!.slug) ?? q.book : null;
    const panel = (path: string, image: string, over: string, title: string, under: string) =>
        `<a class="panel" href="${hrefOf(path)}">${image ? `<img src="${esc(image)}" alt="" loading="lazy" width="72" height="96" data-label="${esc(title)}">` : ''}<span><small>${over}</small><b>${esc(title)}</b><small>${esc(under)}</small></span></a>`;
    return `<div class="around"><div class="panels">${panel(`person/${who.slug}`, who.image, who.voice ? 'صاحب القول' : 'اقرأ السيرة', who.name, who.voice ? countQuotes(who.total) : (who.tagline ?? ''))}${book ? panel(`book/${book.slug}`, (book as Any).cover ?? '', 'اقرأ ملخص الكتاب', book.title, who.name) : ''}</div>${who.quotes.length ? `<section class="quotes"><h2>من أقوال ${esc(who.name)}</h2><ul>${said(who.quotes)}</ul></section>` : ''}${shelf(book ? 'ملخصات أخرى لكتب المؤلف' : 'ملخصات كتب المؤلف', who.books?.filter((b: Any) => b.slug !== book?.slug), bookTile)}${articles(who.articles, who.name)}</div>`;
}
