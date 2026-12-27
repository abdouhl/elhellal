/**
 * Pages of the community version at addresses of their own: the home page's frame
 * (.worker-build/community-shell.html) with a title, a description and the page's
 * text already in it, for search engines, link previews and a fast first view.
 * The page's own script takes over from there (src/pages/tumblr.astro).
 *
 *   /book/<slug>/, /person/<slug>/   the site's own (dist/community-data/), else one a reader added
 *   /books/, /people/                the lists
 *   /post/q:<id>/                    a quote
 *   /post/n<id>/, /u/<handle>/       what readers wrote: from the Worker in workers/community/
 *
 * What a sibling site has in full names that page as the original (canonical), so
 * the two never compete in search. Short posts and empty profiles are noindex.
 * Everything is cached at the edge: a page is put together once a day per data
 * centre, readers' ones every few minutes.
 */
import shell from '../../../.worker-build/community-shell.html';
import books from '../../../.worker-build/community-books.html';
import people from '../../../.worker-build/community-people.html';
import sayings from '../../../.worker-build/community-sayings.html';
import meta from '../../../.worker-build/meta.json';
import { Catalog } from '../../../src/lib/community-catalog';
import { aroundQuote, bookBody, bookHero, countQuotes, crumbs, fullPage, personBody, personHero, quoteLinks, quotePage, quoteSaid, saidOf, saidPage, SAID_STEP, sheet, TITLES, voiceOf } from '../../../src/lib/community-pages';
import { COMMUNITY_PAGE, hrefOf, pathOf } from '../../../src/lib/community-routes';
import { AI_NOTE } from '../../../src/lib/native';
import { SHELL_HEAD, SHELL_VIEW } from '../../../src/lib/community-shell';
import { escapeHtml as esc } from '../../../src/lib/shell-template';

type Any = any;
interface Env {
    ASSETS: Fetcher;
    COMMUNITY?: Fetcher;
}
interface Page {
    title: string;
    description?: string;
    view: string;
    /** The original, when it isn't this address. */
    canonical?: string;
    image?: string;
    index?: boolean;
    /** A site's own book or person, so the script needn't ask for it. */
    seed?: { kind: 'book' | 'person'; entry: unknown; said?: [string, unknown] } | { kind: 'quote'; id: string; entry: unknown } | { kind: 'writer'; handle: string };
    /** Seconds at the edge. */
    keep: number;
    status?: number;
}

const SITE = 'https://elhellal.com';
const DAY = 86_400;
const READERS = 300;
/** Fewer characters than this isn't worth a search result. */
const ENOUGH = 400;

export const isCommunityPath = (path: string) => COMMUNITY_PAGE.test(path);

const plain = (html: string) => html.replace(/<\/(p|h2|h3|li|blockquote)>/g, ' ').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const clip = (text: string, max = 160) => (text.length > max ? `${text.slice(0, max).replace(/\s+\S*$/, '')}…` : text);
/** Readers' mentions of books and people are stored as "#/book/…". */
const prose = (html: string) => `<div class="prose">${html.replace(/href="#\/((?:book|person)\/[^"]+)"/g, (_, path: string) => `href="${hrefOf(path)}"`)}</div>`;
const paragraphs = (text: string) => `<p class="note">${esc(text)}</p>`;
/** Says so when the admin's Studio wrote it with AI. */
const aiNote = (p: Any) => (p.ai ? `<p class="community-note">${AI_NOTE}</p>` : '');
const absolute = (src: string | undefined) => (src ? new URL(src, SITE).href : undefined);

/** Nothing here for this visitor. The frame is still sent: a writer sees their own waiting post in it. */
const missing = (): Page => ({ title: TITLES.page('الصفحة غير موجودة'), view: '<p class="empty">هذه الصفحة غير موجودة.</p>', index: false, keep: 60, status: 404 });

/** The community server's answer; null when it has none (404). Throws when it is down. */
async function ask(env: Env, path: string): Promise<Any | null> {
    if (!env.COMMUNITY) return null;
    const res = await env.COMMUNITY.fetch(`${SITE}/api/community/${path}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`community ${path}: ${res.status}`);
    return res.json();
}

function catalogFile(request: Request, env: Env, path: string) {
    return env.ASSETS.fetch(new Request(new URL(path, request.url)));
}

async function topic(request: Request, env: Env, kind: 'book' | 'person', slug: string): Promise<Page> {
    const file = await catalogFile(request, env, `/community-data/v/${meta.community.v}/${kind === 'book' ? 'books' : 'people'}/${encodeURIComponent(slug)}.json`);
    if (file.ok) {
        const x: Any = await file.json();
        return {
            title: kind === 'book' ? TITLES.book(x.title) : x.voice ? TITLES.voice(x.name) : TITLES.person(x.name),
            description: x.voice ? `${countQuotes(x.total)} من أقوال ${x.name} وكتبه: «${x.quotes[0]?.[1] ?? ''}»` : x.summary,
            view: `<article class="page">${kind === 'book' ? bookHero(x) + bookBody(x) : personHero(x) + personBody(x)}</article>`,
            canonical: fullPage(x.voice ? 'voice' : kind, slug),
            image: x.cover ?? x.image,
            seed: { kind, entry: x },
            keep: DAY,
        };
    }
    const got = await ask(env, `posts?type=${kind}&topic=${encodeURIComponent(slug)}`);
    const p = got?.posts.findLast((x: Any) => x.entry);
    return p ? readerTopic(p) : missing();
}

/** A book or person a reader added. */
function readerTopic(p: Any): Page {
    const x = p.entry;
    const text = plain(p.html);
    return {
        title: p.type === 'book' ? TITLES.book(x.title) : TITLES.person(x.name),
        description: text,
        view: `<article class="page">${p.type === 'book' ? bookHero(x) : personHero(x)}${prose(p.html)}${aiNote(p)}</article>`,
        canonical: SITE + hrefOf(`${p.type}/${x.slug}`),
        image: absolute(x.cover ?? x.image),
        index: text.length >= ENOUGH,
        keep: READERS,
    };
}

/** All someone said, or all that is quoted from one book (`<person>/<book>`). */
async function everythingSaid(request: Request, env: Env, arg: string): Promise<Page> {
    const [slug, book] = arg.split('/') as [string, string?];
    const file = (kind: string) => catalogFile(request, env, `/community-data/v/${meta.community.v}/${kind}/${encodeURIComponent(slug)}.json`);
    const found = await file('people');
    if (!found.ok) return missing();
    const who: Any = await found.json();
    if (!who.quotes.length) return missing();
    const more = who.total > who.quotes.length ? await file('said') : null;
    const got = saidOf(who, more?.ok ? await more.json() : who.quotes, book);
    if (!got) return missing();
    const title = got.source?.[1];
    return {
        title: TITLES.said(who.name, title),
        description: `${countQuotes(got.total)} ${title ? `من ${title} - ${who.name}` : `من أقوال ${who.name} وكتبه`}: «${got.quotes[0]?.[1] ?? ''}»`,
        view: saidPage(who, got),
        canonical: book ? `https://quotes.elhellal.com/book/${encodeURIComponent(book)}/` : fullPage('voice', slug),
        image: who.image,
        seed: { kind: 'person', entry: who, ...(more ? { said: [arg, got.quotes.slice(0, SAID_STEP)] } : {}) },
        keep: DAY,
    };
}
function quote(q: { text: string; author: string; page?: string; book?: { slug: string; title: string } }, id: string, who: Any | null): Page {
    const around = who && aroundQuote(id, who);
    return {
        title: TITLES.quote(q.author),
        description: `«${q.text}» ${q.author}`,
        view: `<article class="post sheet" ${sheet(q.author)}><div class="sheet quote">${quoteSaid(q, true)}</div></article>${around ? quoteLinks(q, around) : ''}`,
        ...(around ? { seed: { kind: 'quote' as const, id, entry: around } } : {}),
        canonical: quotePage(id, q.author, q.page),
        keep: DAY,
    };
}

function readerPost(p: Any): Page {
    if (p.entry) return readerTopic(p);
    const by = p.author ? `<p class="from">كتبه <a href="${hrefOf(`u/${p.author.handle}`)}">${esc(p.author.name)}</a></p>` : '';
    const body: string =
        p.reblog ? paragraphs(p.text)
        : p.html ? prose(p.html)
        : p.type === 'quote' ? `<div class="sheet quote" ${sheet(p.q.author)}>${quoteSaid(p.q)}</div>`
        : p.type === 'chat' ? `<div class="chat">${p.lines.map((l: Any) => `<p><b>${esc(p.speakers[l.s])}</b><span>${esc(l.t)}</span></p>`).join('')}</div>`
        : p.type === 'photo' ? p.photos.map((src: string) => `<img src="${esc(src)}" alt="">`).join('') + paragraphs(p.text)
        : p.type === 'link' ? `<p class="link"><a href="${esc(p.url)}" rel="noopener nofollow ugc">${esc(p.title)}</a></p>${paragraphs(p.text)}`
        : paragraphs(p.text);
    const text = plain(body);
    const title = p.title || clip(text, 60) || 'منشور';
    return {
        title: TITLES.page(title),
        description: text,
        view: `<article class="page">${p.type === 'quote' ? '' : `<h1>${esc(title)}</h1>`}${by}${p.cover ? `<img src="${esc(p.cover)}" alt="">` : ''}${body}${aiNote(p)}</article>`,
        image: absolute(p.cover || p.photos?.[0]),
        index: !p.reblog && text.length >= ENOUGH,
        keep: READERS,
    };
}

async function profile(env: Env, handle: string): Promise<Page> {
    const got = await ask(env, `writer/${encodeURIComponent(handle)}`);
    if (!got) return missing();
    const { author, total, posts } = got;
    return {
        title: TITLES.page(author.name),
        description: author.bio || `ما نشره ${author.name} على الهلال`,
        view: `<article class="page">${crumbs('authors', 'الكتّاب', author.name)}<h1>${esc(author.name)}</h1>${author.bio ? `<p class="bio">${esc(author.bio)}</p>` : ''}<ul>${posts.filter((p: Any) => !p.reblog).map((p: Any) => `<li><a href="${hrefOf(`post/${p.id}`)}">${esc(p.title || p.entry?.title || p.entry?.name || clip(plain(p.html ?? p.text ?? ''), 80) || 'منشور')}</a></li>`).join('')}</ul></article>`,
        image: absolute(author.image),
        index: total >= 3 || posts.some((p: Any) => p.type === 'article' && !p.reblog),
        seed: { kind: 'writer', handle: author.handle },
        keep: READERS,
    };
}

async function pageFor(request: Request, env: Env, name: string, arg: string): Promise<Page | string> {
    if (name === 'books') return { title: TITLES.books, description: 'ملخصات عربية لأشهر الكتب والروايات: الفكرة، وأهم ما فيها، ولمن تناسب.', view: books, canonical: 'https://books.elhellal.com/', keep: DAY };
    if (name === 'people') return { title: TITLES.people, description: 'سير كتّاب وأعلام: النشأة، والأعمال، وأهم المحطات.', view: people, canonical: 'https://biographies.elhellal.com/', keep: DAY };
    if (name === 'book' || name === 'person') return topic(request, env, name, arg);
    if (name === 'said') return everythingSaid(request, env, arg);
    if (name === 'sayings') return { title: TITLES.sayings, description: 'ستون ألف اقتباس لكتّاب ومفكرين وأدباء، مرتّبة حسب القائل والكتاب.', view: sayings, canonical: 'https://quotes.elhellal.com/', keep: DAY };
    if (name === 'u') return hrefOf(`u/${arg}`);
    // Asked for only when the catalog has no writer of that name.
    if (name === 'w') return profile(env, arg);
    // Posts. The rest of the site's own have pages elsewhere.
    const [, kind, key] = arg.match(/^([sbp]):(.+)$/) ?? [];
    if (kind) return hrefOf(kind === 's' ? arg.replace(/^/, 'post/') : `${kind === 'b' ? 'book' : 'person'}/${key}`);
    if (arg.startsWith('q:')) {
        const catalog = new Catalog(meta.categoryTitles, (path) => catalogFile(request, env, path));
        const [post] = await catalog.items([arg]);
        if (!post) return missing();
        const who = await catalogFile(request, env, `/community-data/v/${meta.community.v}/people/${encodeURIComponent(voiceOf(post.q as Any))}.json`);
        return quote(post.q as Any, arg.slice(2), who.ok ? await who.json() : null);
    }
    if (!/^n\d{10,25}$/.test(arg)) return missing();
    const article = (meta.community.pages as Record<string, string>)[arg];
    if (article) return hrefOf(`post/s:${article}`);
    const p = (await ask(env, `posts?ids=${arg}`))?.posts[0];
    return p ? readerPost(p) : missing();
}

function draw(p: Page, address: string): string {
    const description = clip(p.description ?? '');
    const url = p.canonical ?? address;
    const tag = (key: 'name' | 'property', name: string, value: string | undefined) => (value ? `<meta ${key}="${name}" content="${esc(value)}">` : '');
    const head = [
        `<title>${esc(p.title)}</title>`,
        tag('name', 'description', description),
        // Never both: a canonical says "index that one", noindex says "index neither".
        p.index === false ? '<meta name="robots" content="noindex, follow">' : `<link rel="canonical" href="${esc(url)}">`,
        tag('property', 'og:type', 'article'),
        tag('property', 'og:site_name', 'الهلال'),
        tag('property', 'og:locale', 'ar_AR'),
        tag('property', 'og:title', p.title),
        tag('property', 'og:description', description),
        tag('property', 'og:url', address),
        tag('property', 'og:image', p.image || `${SITE}/og-image.jpg`),
        tag('name', 'twitter:card', p.image ? 'summary' : 'summary_large_image'),
    ].join('');
    const seed = p.seed ? `<script type="application/json" id="seed">${JSON.stringify(p.seed).replace(/</g, '\\u003c')}</script>` : '';
    return shell.replace(SHELL_HEAD, () => head + seed).replace(SHELL_VIEW, () => p.view);
}

export async function communityPage(request: Request, env: Env, ctx: ExecutionContext, notFound: () => Promise<Response>): Promise<Response> {
    // A build without the community version has none of these pages.
    if (!shell) return notFound();
    const url = new URL(request.url);
    if (!url.pathname.endsWith('/')) {
        url.pathname += '/';
        return Response.redirect(url.toString(), 301);
    }
    const path = pathOf({ pathname: url.pathname, hash: '' })!;
    const [name = '', ...rest] = path.split('/');
    const arg = rest.join('/');
    const key = new Request(`https://cache.elhellal.internal/${meta.buildId}${url.pathname}`);
    const cache = (caches as CacheStorage & { default: Cache }).default;
    const kept = await cache.match(key);
    if (kept) return kept;

    let page: Page | string;
    try {
        page = await pageFor(request, env, name, arg);
    } catch (e) {
        console.error(e);
        // Not a 404: search engines should come back, and the script may still manage.
        page = { title: 'الهلال', view: '', index: false, keep: 0, status: 503 };
    }
    // Temporary: a reader's post can lose its article page again.
    if (typeof page === 'string') return new Response(null, { status: 302, headers: { Location: page, 'Cache-Control': 'public, max-age=300' } });
    const address = SITE + hrefOf(path);
    const response = new Response(draw(page, address), {
        status: page.status ?? 200,
        headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': page.keep ? `public, max-age=${page.keep === DAY ? 300 : 0}, s-maxage=${page.keep}` : 'no-store',
            ...(page.status === 503 ? { 'Retry-After': '120' } : {}),
        },
    });
    if (page.keep) ctx.waitUntil(cache.put(key, response.clone()));
    return response;
}
