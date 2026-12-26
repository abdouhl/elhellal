/**
 * Writes what src/lib/community-catalog.ts reads (the formats are described
 * there). Returned as path → content: the build saves it under
 * dist/community-data/ (COMMUNITY_DATA=1, see build-worker-data.ts), the dev
 * server serves it from memory.
 */
import { bookCard, linkNames, MOST_QUOTES, personCard, quotedSlug, quotePage, voiceCard, type Linked, type Said, type Source } from '../../src/lib/community-pages';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMarkdownProcessor } from '@astrojs/markdown-remark';
import { PERSONAS } from '../../src/data/personal-blogs.ts';
import { loadArticles } from '../../src/lib/articles-data.ts';
import {
    BY_SHARDS, CHUNK, ID_SHARDS, TAG_SHARDS, WORD_SHARDS,
    idHash, indexWords, pack, shard, wordShard,
    type ArticleCard, type Meta, type QuoteCard, type Writer,
} from '../../src/lib/community-catalog.ts';
import { NATIVE_BOOST_DAYS } from '../../src/lib/native.ts';
import { frontmatter, readNativePosts } from '../../src/lib/native-posts.ts';
import { countWords, minutesForWords } from '../../src/lib/reading-time.ts';
import rehypeUgcLinks from '../../src/lib/rehype-ugc-links.mjs';
import { isImageUrl } from '../../src/lib/images.ts';
import { plainText } from '../../src/lib/seo-text.ts';
import { matchKey, matchNames, matchSisterLinks, sisterStrip } from '../../src/lib/sister-sites.ts';
import { linesOf, loadSisterIndex, readSpeakers, type Line, type Speaker } from './sisters';
import { buildAuthorIndex } from '../../src/utils/author-index.ts';
import { MIN_TAG_ARTICLES, slugifyTag } from '../../src/utils/tag-slug.ts';

const TEXT = 280;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')}…` : s);
const read = (file: string) => {
    const at = path.join(process.cwd(), file);
    return fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : null;
};
const need = (file: string) => {
    const text = read(file);
    if (text === null) throw new Error(`${file} is missing: the community version is built from it`);
    return JSON.parse(text);
};

/** What is written on elhellal itself (src/content/): house writers' articles, and readers' from /write/. */
async function readNative() {
    const markdown = await createMarkdownProcessor({ rehypePlugins: [rehypeUgcLinks as never] });
    // One that came from the community server is already in the feed as its writer's post.
    return Promise.all(readNativePosts().filter((p) => !p.communityId).map(async (p) => {
        const file = path.join(process.cwd(), 'src/content', p.collection, `${p.slug}.md`);
        const text = fs.readFileSync(file, 'utf8');
        const fm = frontmatter(text);
        const persona = PERSONAS.find((x) => x.slug === (p.persona ?? p.collection));
        const { code: html } = await markdown.render(text.replace(/^---\r?\n[\s\S]*?\r?\n---/, ''), { fileURL: pathToFileURL(file) } as never);
        const card: ArticleCard = {
            s: p.slug, t: p.title, x: clip(plainText((fm.description ?? '').replace(/\*\*/g, '')), TEXT), d: p.pubDate, k: [],
            w: persona?.slug ?? 'community', a: persona?.nameAr ?? p.author ?? '', n: persona ? 'house' : 'reader', c: persona?.category ?? p.category ?? '',
            i: fm.thumb || fm.large || undefined, m: minutesForWords(countWords(plainText(html))) || undefined,
        };
        return { card, html };
    }));
}

export async function buildCommunityData(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    /** Spreads entries over files that all exist, so asking for a missing key is never a 404. */
    const shards = (dir: string, count: number, entries: Iterable<[string, unknown]>, where: (key: string) => number) => {
        const files = Array.from({ length: count }, (): Record<string, unknown> => Object.create(null));
        for (const [k, v] of entries) files[where(k)]![k] = v;
        files.forEach((f, i) => out.set(`${dir}/${i}.json`, JSON.stringify(f)));
    };
    const push = <K>(map: Map<K, number[]>, k: K, n: number) => {
        const list = map.get(k);
        if (!list) map.set(k, [n]);
        else if (list.at(-1) !== n) list.push(n);
    };
    const packed = function* (map: Map<string, number[]>): Generator<[string, string]> {
        for (const [k, v] of map) yield [k, pack(v)];
    };
    const collection = (name: string, cards: Array<{ id: string; card: unknown; words: string }>) => {
        const words = new Map<string, number[]>();
        const ids = Array.from({ length: ID_SHARDS }, (): Record<string, number[]> => ({}));
        cards.forEach(({ id, words: text }, n) => {
            for (const w of indexWords(text)) push(words, w, n);
            (ids[shard(id, ID_SHARDS)]![idHash(id)] ??= []).push(n);
        });
        for (let i = 0; i * CHUNK < cards.length; i++) out.set(`${name}/${i}.json`, JSON.stringify(cards.slice(i * CHUNK, (i + 1) * CHUNK).map((c) => c.card)));
        ids.forEach((f, i) => out.set(`${name}/ids/${i}.json`, JSON.stringify(f)));
        shards(`${name}/words`, WORD_SHARDS, packed(words), wordShard);
    };

    // ---------- articles ----------
    const seen = new Set<string>();
    const names = buildAuthorIndex();
    const titles = new Map(loadArticles().articles.map((c) => [c.category, c.title]));
    const catalog = loadArticles()
        .articles.flatMap((c) => c.content.map((a) => ({ a, cat: c })))
        // First occurrence wins, as on the article pages.
        .filter(({ a }) => a.slug && !seen.has(a.slug) && !!seen.add(a.slug));
    const byCat = new Map<string, number[]>();
    const byWriter = new Map<string, number[]>();
    const byTag = new Map<string, number[]>();
    const labels = new Map<string, string>();
    const curated = catalog.map(({ a, cat }) => {
        const keywords = [a.keywords ?? []].flat();
        const title = plainText(a.title);
        const host = a.url && URL.canParse(a.url) ? new URL(a.url).hostname.replace(/^www\./, '') : undefined;
        const card: ArticleCard = {
            s: a.slug!, t: title, x: clip(plainText(a.preview_text) || (a.tldr ?? ''), TEXT), d: a.created_at, k: (keywords.length ? keywords : [cat.title]).slice(0, 4),
            w: a.screen_name, c: cat.category, h: host, i: isImageUrl(a.original_img_url) ? a.original_img_url : undefined, v: a.profile_image_url_https || undefined, m: a.minutes || undefined,
        };
        return { id: a.slug!, card, keywords, words: `${title} ${a.screen_name} ${names.get(a.screen_name)?.displayName ?? ''} ${keywords.join(' ')}` };
    });
    const speakers = readSpeakers();
    const sisters = loadSisterIndex(speakers);
    const native = (await readNative()).filter(({ card }) => !seen.has(card.s)).map(({ card, html }) => {
        const sister = sisterStrip(sisters, matchSisterLinks(sisters, [], card.t), card.s);
        out.set(`articles/native/${card.s}.json`, JSON.stringify({ html, sister }));
        return { id: card.s, card: { ...card, k: [titles.get(card.c) ?? card.c] }, keywords: [] as string[], words: `${card.t} ${card.a} ${card.x}` };
    });
    // Newest first, as in the site's own feeds: what was written here stays on top for a while (src/lib/native.ts).
    const recent = new Date(Date.now() - NATIVE_BOOST_DAYS * 86_400_000).toISOString().slice(0, 10);
    const boosted = (c: ArticleCard) => Number(!!c.n && c.d >= recent);
    const articles = [...curated, ...native].sort(({ card: x }, { card: y }) => boosted(y) - boosted(x) || (y.d || '').localeCompare(x.d || '') || (x.s < y.s ? -1 : 1));
    articles.forEach(({ card, keywords }, n) => {
        push(byCat, card.c, n);
        push(byWriter, card.w, n);
        for (const k of keywords) {
            const slug = slugifyTag(k);
            if (!slug) continue;
            push(byTag, slug, n);
            if (!labels.has(slug)) labels.set(slug, k);
        }
    });
    collection('articles', articles);
    /** Books called by one ordinary word → who wrote them. */
    const plainTitles = new Map<string, string[]>();
    for (const b of need('../elhellal-books/src/data/books.json')) {
        const key = matchKey(b.title);
        if (!key.includes(' ')) plainTitles.set(key, [...(plainTitles.get(key) ?? []), matchKey(b.author)]);
    }
    /** matchKey of a person or book → articles naming them, newest first. */
    const naming = new Map<string, Linked[]>();
    for (const { card, keywords } of [...articles].sort((x, y) => (y.card.d || '').localeCompare(x.card.d || ''))) {
        const by = card.a || names.get(card.w)?.displayName || card.w;
        const entry: Linked = card.i ? [card.s, card.t, by, card.i] : [card.s, card.t, by];
        const named = matchNames(sisters, keywords, card.t);
        for (const key of named) {
            // "تأملات" is a keyword of many articles that aren't about the book of that name, unless its author is named too.
            const writers = plainTitles.get(key);
            if (writers && !writers.some((w) => named.includes(w))) continue;
            const list = naming.get(key);
            if (!list) naming.set(key, [entry]);
            else if (list.length < 6 && !list.some((x) => x[1] === entry[1])) list.push(entry);
        }
    }
    for (const { category } of loadArticles().articles) out.set(`articles/cat/${category}.json`, JSON.stringify(pack(byCat.get(category) ?? [])));
    shards('articles/by', BY_SHARDS, packed(byWriter), (k) => shard(k, BY_SHARDS));
    const tags = [...byTag].filter(([, all]) => all.length >= MIN_TAG_ARTICLES).map(([slug, all]): [string, unknown] => {
        const links = matchSisterLinks(sisters, [labels.get(slug)!], '').slice(0, 3);
        return [slug, [pack(all), ...(links.length ? [links] : [])]];
    });
    shards('articles/tags', TAG_SHARDS, tags, (k) => shard(k, TAG_SHARDS));

    // ---------- quotes: what people said, and lines from their books ----------
    const books: any[] = need('../elhellal-books/src/data/books.json');
    /** The quoted book a summary is about. Two authors can have a book of the same name. */
    const sources = new Map(books.map((b) => {
        const same = speakers.flatMap((who) => who.books.filter((x) => x.slug === b.quotesSlug).map((book) => ({ who, book })));
        return [b.slug as string, same.find((x) => x.who.slug === b.authorSlug) ?? same[0]] as const;
    }));
    const summaryOf = (who: Speaker, book: Speaker['books'][number]) => [...sources].find(([, x]) => x?.who === who && x.book === book)?.[0];
    const quotes: QuoteCard[] = speakers.flatMap((who) => {
        const odd = quotePage('', who.name) !== quotePage('', who.name, who.slug);
        const page = odd ? who.slug : '';
        return [
            ...who.quotes.map((q): QuoteCard => (page ? [q.id, q.text, who.name, page] : [q.id, q.text, who.name])),
            ...who.books.flatMap((b) => {
                const summary = summaryOf(who, b);
                const at = b.slug === quotedSlug(b.title) ? undefined : b.slug;
                return b.quotes.map((q): QuoteCard =>
                    at ? [q.id, q.text, who.name, page, b.title, summary ?? '', at] : summary ? [q.id, q.text, who.name, page, b.title, summary] : [q.id, q.text, who.name, page, b.title]);
            }),
        ];
    });
    // A fixed shuffle: neighbours in the file share an author.
    const order = new Map(quotes.map((q) => [q, createHash('md5').update(q[0]).digest('hex')]));
    quotes.sort((x, y) => (order.get(x)! < order.get(y)! ? -1 : 1));
    collection('quotes', quotes.map((q) => ({ id: q[0], card: q, words: `${q[1]} ${q[2]}` })));

    // ---------- books and biographies: all their page shows, for the site Worker too ----------
    const byLikes = (lines: Line[]) => [...lines].sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0));
    const best = (lines: Line[]) => ({ quotes: byLikes(lines).slice(0, MOST_QUOTES).map((q): Said => [q.id, q.text]), total: lines.length });
    /** All someone said, the most liked first, each with its place in `from`: the books they are from. */
    const saidBy = (who: Speaker) => {
        const shelf = who.books.filter((b) => b.quotes.length).sort((a, b) => b.quotes.length - a.quotes.length);
        const book = new Map(shelf.flatMap((b, i) => b.quotes.map((q) => [q, i] as const)));
        return {
            all: byLikes(linesOf(who)).map((q): Said => (book.has(q) ? [q.id, q.text, book.get(q)!] : [q.id, q.text])),
            from: shelf.map((b): Source => { const summary = summaryOf(who, b); return summary ? [b.slug, b.title, b.quotes.length, summary] : [b.slug, b.title, b.quotes.length]; }),
        };
    };
    const lives = new Map<string, any>(need('../elhellal-biographies/src/data/authors.json').map((p: any) => [p.slug, p]));
    const voices = new Map(speakers.map((who) => [who.slug, who]));
    const tile = (b: any) => ({ slug: b.slug, title: b.title, author: b.author, cover: b.cover });
    const linkable: Array<[string, string]> = [
        ...[...lives.values()].filter((p) => p.name.includes(' ')).map((p): [string, string] => [p.name, `person/${p.slug}`]),
        ...books.map((b): [string, string] => [`«${b.title}»`, `book/${b.slug}`]),
    ];
    /** Links the names in a text, except to `self`, and to each page once over all of a page's texts. */
    const linker = (self: string) => {
        let left = linkable.filter(([, to]) => to !== self);
        return (text: string) => {
            const out = linkNames(text, left);
            left = left.filter(([, to]) => !out.includes(`](${to})`));
            return out;
        };
    };
    /** The newest articles naming any of these, the first name's before the others'. */
    const about = (...of: string[]) => [...new Set(of.flatMap((name) => naming.get(matchKey(name)) ?? []))].filter((x, i, all) => all.findIndex((y) => y[1] === x[1]) === i).slice(0, 6);
    const topics = (b: any) => String(b.genre ?? '').split(/\s*\/\s*/);
    /** The most alike; where few are, the ones after it in the list. */
    const like = <T,>(all: T[], self: T, score: (x: T) => number, n = 6) => {
        const at = all.indexOf(self);
        return [...all.slice(at + 1), ...all.slice(0, at)].map((x) => ({ x, s: score(x) })).sort((a, b) => b.s - a.s).slice(0, n).map((y) => y.x);
    };
    for (const b of books) {
        const link = linker(`book/${b.slug}`);
        const similar = like(books, b, (x) => (x.authorSlug === b.authorSlug ? 4 : 0) + (x.genre === b.genre ? 2 : 0) + (topics(x).some((t) => topics(b).includes(t)) ? 1 : 0)).map(tile);
        out.set(`books/${b.slug}.json`, JSON.stringify({ ...bookCard(b), award: b.award, ideas: b.keyIdeas ?? [], who: b.whoShouldRead, text: link(read(`../elhellal-books/src/content/summaries/${b.slug}.md`) ?? ''), articles: about(b.title, b.author), similar, said: sources.get(b.slug) && `${sources.get(b.slug)!.who.slug}/${sources.get(b.slug)!.book.slug}`, ...best(sources.get(b.slug)?.book.quotes ?? []) }));
    }
    // Those with only quotes, in a ring: each page leads to the next ones, so all can be reached.
    const ring = speakers.filter((who) => !lives.has(who.slug)).sort((a, b) => linesOf(b).length - linesOf(a).length);
    const place = new Map(ring.map((who, i) => [who.slug, i]));
    for (const slug of new Set([...lives.keys(), ...voices.keys()])) {
        const life = lives.get(slug);
        const who = voices.get(slug);
        const written = books.filter((b) => b.authorSlug === slug).map(tile);
        const link = linker(`person/${slug}`);
        const { all, from } = who ? saidBy(who) : { all: [], from: [] };
        if (all.length > MOST_QUOTES) out.set(`said/${slug}.json`, JSON.stringify(all));
        const similar = life
            ? like([...lives.values()], life, (x) => (x.nationality === life.nationality ? 2 : 0) + (x.roles ?? []).filter((r: string) => life.roles?.includes(r)).length).map((x) => ({ slug: x.slug, name: x.name, image: x.image, years: personCard(x).years }))
            : Array.from({ length: Math.min(6, ring.length - 1) }, (_, i) => voiceCard(ring[(place.get(slug)! + 1 + i) % ring.length]));
        out.set(`people/${slug}.json`, JSON.stringify({ ...(life ? { ...personCard(life), born: life.born, died: life.died, roles: life.roles, sections: (life.sections ?? []).map((x: any) => ({ ...x, text: link(x.text) })), works: life.works } : voiceCard(who)), books: written, articles: about(life?.name ?? who!.name), similar, quotes: all.slice(0, MOST_QUOTES), from, total: all.length }));
    }

    // ---------- writers to suggest ----------
    const active = new Map<string, Writer & { n: number }>();
    for (const { card: c } of articles.filter((x) => !x.card.n).slice(0, 3000)) {
        const w = active.get(c.w) ?? { name: c.w, category: titles.get(c.c)!, image: c.v ?? '', n: 0 };
        w.n++;
        active.set(w.name, w);
    }
    // One writer per category, the most active first (dozens of posts in weeks is a content farm).
    const taken = new Set<string>();
    const writers = [...active.values()].filter((w) => w.n <= 30).sort((a, b) => b.n - a.n).filter((w) => !taken.has(w.category) && !!taken.add(w.category)).slice(0, 5).map(({ n: _, ...w }) => w);

    const hash = createHash('md5');
    for (const [k, v] of out) hash.update(k).update(v);
    const v = hash.digest('hex').slice(0, 12);
    const meta: Meta = { v, articles: articles.length, quotes: quotes.length, writers };
    return new Map([['meta.json', JSON.stringify(meta)], ...[...out].map(([k, text]): [string, string] => [`v/${v}/${k}`, text])]);
}

/** Saves the files under `dir`, in place of any earlier version. */
export async function writeCommunityData(dir: string): Promise<{ files: number; bytes: number; v: string }> {
    const data = await buildCommunityData();
    fs.rmSync(dir, { recursive: true, force: true });
    let bytes = 0;
    for (const [file, text] of data) {
        const at = path.join(dir, file);
        fs.mkdirSync(path.dirname(at), { recursive: true });
        fs.writeFileSync(at, text);
        bytes += Buffer.byteLength(text);
    }
    return { files: data.size, bytes, v: (JSON.parse(data.get('meta.json')!) as Meta).v };
}
