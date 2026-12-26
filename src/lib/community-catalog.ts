/**
 * The catalog as the community version reads it: static files written by
 * scripts/lib/community-data.ts, so browsing and searching 50k+ articles costs
 * no Worker or database time.
 *
 *   /community-data/meta.json          { v, writers, <collection>: size }
 *   /community-data/v/<v>/…            v = hash of the content, so these never change:
 *     <c>/<n>.json                     CHUNK cards each, newest first; a card's number is its place
 *     <c>/ids/<shard>.json             { hash of id: [numbers] }
 *     <c>/words/<shard>.json           { word: numbers }, what search looks in
 *     articles/cat/<category>.json     numbers
 *     articles/by/<shard>.json         { writer: numbers }
 *     articles/tags/<shard>.json       { tag slug: [numbers, sister links] }, tags with a page only
 *     articles/native/<slug>.json      { html, sister } of an article written on elhellal
 *     books/<slug>.json, people/<slug>.json   what their own page shows
 *   /_data/articles/<shard>.json       everything about an article (the site Worker's own data)
 *
 * with <c> = articles | quotes. Lists of numbers are packed (pack / unpack).
 *
 * Pure code: used by the build, the browser and tests.
 */
import { shardOf, type ArticleRecord } from './article-page';
import { normalizeArabic } from './feed';
import { fnv1a } from './hash';
import { isImageUrl, resizeImage } from './images';
import { plainText } from './seo-text';
import { sisterTiles, type SisterLink } from './sister-sites';
import { slugifyTag } from '../utils/tag-slug';

export const DATA_ROOT = '/community-data/';
export const CHUNK = 20;
export const ID_SHARDS = 64;
export const WORD_SHARDS = 512;
export const BY_SHARDS = 64;
export const TAG_SHARDS = 128;
/** Tags this broad say little about what two articles share (as in build-worker-data.ts). */
const BROAD_TAG = 400;

export interface ArticleCard {
    s: string;
    t: string;
    /** The excerpt, cut for a card. */
    x: string;
    d: string;
    k: string[];
    w: string;
    /** The writer's name, where `w` isn't one. */
    a?: string | undefined;
    /** Written on elhellal: by the house (with AI help), or by a reader. */
    n?: 'house' | 'reader' | undefined;
    c: string;
    /** Host of the original. */
    h?: string | undefined;
    i?: string | undefined;
    v?: string | undefined;
    m?: number | undefined;
}
/** `page`: the author's address on the quotes site, where it isn't just the name (quotePage). `book`: the title it is from; `summary`: that book's slug, where its summary is here. `at`: the slug of its quotes, where it isn't just the title (quotedSlug). */
export type QuoteCard = [id: string, text: string, author: string, page?: string, book?: string, summary?: string, at?: string];
type Collection = 'articles' | 'quotes';
export interface Writer {
    name: string;
    category: string;
    image: string;
}
export interface Meta {
    v: string;
    articles: number;
    quotes: number;
    writers: Writer[];
}

// ---------- lists of numbers ----------
/** Ascending numbers as base-36 steps: "0,1,1,a". */
export function pack(list: number[]): string {
    let last = 0;
    return list.map((n) => { const step = n - last; last = n; return step.toString(36); }).join(',');
}
export function unpack(text: string | undefined): number[] {
    if (!text) return [];
    let n = 0;
    return text.split(',').map((step) => (n += parseInt(step, 36)));
}
const both = (a: number[], b: number[]) => { const set = new Set(b); return a.filter((n) => set.has(n)); };
const either = (lists: number[][]) => (lists.length === 1 ? lists[0]! : [...new Set(lists.flat())].sort((a, b) => a - b));

// ---------- words ----------
const COMMON = new Set('في من علي الي عن ان ما لا هل هو هي مع او ثم قد كل هذا هذه ذلك التي الذي كيف the of and to in a'.split(' '));
const ARTICLE = /^(?:وال|بال|كال|فال|لل|ال)(?=.{3})/;
const split = (text: string) => normalizeArabic(text).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !COMMON.has(w));
/** What a text is found by: its words, without "ال" and the like. */
export const indexWords = (text: string) => [...new Set(split(text).map((w) => w.replace(ARTICLE, '')))];
/** Each word of a query, as the beginnings of words that would match it. */
export const queryWords = (q: string) =>
    [...new Set(split(q))].slice(0, 8).map((w) => {
        // Half-typed: "الف" may be on its way to "الفلسفة".
        const bare = /^ا?لله$/.test(w) ? w : w.replace(/^(?:وال|بال|كال|فال|لل|ال)(?=.{2})/, '');
        return bare === w ? [w] : w.replace(ARTICLE, '') === bare ? [bare] : [w, bare];
    });
export const wordShard = (word: string) => fnv1a(word.slice(0, 2)) % WORD_SHARDS;
export const idHash = (id: string) => fnv1a(id).toString(36);
export const shard = (key: string, of: number) => fnv1a(key) % of;

// ---------- posts, as the page shows them ----------
/** thin: 1 = enough for a card, 2 = title and picture only, absent = everything. */
export interface Post {
    id: string;
    type: 'article' | 'quote';
    thin?: 1 | 2 | undefined;
    [k: string]: unknown;
}
const picture = (url: string | undefined, width: number) => (isImageUrl(url) ? resizeImage(url, width) : '');
const hostOf = (url: string | undefined) => (url && URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '') : '');
const quotePost = ([id, text, author, page, book, summary, at]: QuoteCard): Post => ({ id: `q:${id}`, type: 'quote', by: 'hilal', q: { text, author, page, book: book ? { title: book, slug: summary ?? '', at } : undefined }, tags: [author] });

export interface Feed {
    items: Post[];
    more: boolean;
}

export class Catalog {
    private meta: Promise<Meta> | undefined;
    private files = new Map<string, Promise<unknown>>();
    constructor(
        /** category key → title */
        private titles: Record<string, string>,
        private load: (path: string) => Promise<Response> = (path) => fetch(path)
    ) {}

    private async json<T>(path: string): Promise<T> {
        const res = await this.load(path);
        if (!res.ok) throw new Error(`${path}: ${res.status}`);
        return (await res.json()) as T;
    }
    private about(): Promise<Meta> {
        return (this.meta ??= this.json<Meta>(`${DATA_ROOT}meta.json`).catch((e) => {
            this.meta = undefined;
            throw e;
        }));
    }
    private keep<T>(path: string): Promise<T> {
        let got = this.files.get(path) as Promise<T> | undefined;
        if (!got) {
            got = this.json<T>(path);
            this.files.set(path, got);
            got.catch(() => this.files.delete(path));
            // The oldest go first: a long scroll shouldn't fill the memory of a phone.
            if (this.files.size > 200) this.files.delete(this.files.keys().next().value!);
        }
        return got;
    }
    /**
     * Runs `read` on the current version. A deploy while the page is open removes
     * the files of the last one: then it starts over on the new.
     */
    private async on<T>(read: (file: <F>(path: string) => Promise<F>, meta: Meta) => Promise<T>): Promise<T> {
        const run = async (meta: Meta) => read((path) => this.keep(`${DATA_ROOT}v/${meta.v}/${path}`), meta);
        const meta = await this.about();
        try {
            return await run(meta);
        } catch (e) {
            const now = await this.json<Meta>(`${DATA_ROOT}meta.json`);
            if (now.v === meta.v) throw e;
            this.meta = Promise.resolve(now);
            this.files.clear();
            return run(now);
        }
    }

    private article(c: ArticleCard): Post {
        return {
            id: `s:${c.s}`, type: 'article', thin: 1, date: c.d, tags: c.k,
            curated: { slug: c.s, title: c.t, text: c.x, tldr: '', why: '', who: '', image: picture(c.i, 800), avatar: c.v ? resizeImage(c.v, 96) : '', writer: c.w, name: c.a ?? '', native: c.n ?? '', category: this.titles[c.c] ?? c.c, cat: c.c, url: '', host: c.h ?? '', minutes: c.m ?? 0 },
        };
    }
    /** The cards with these numbers, in this order. */
    private async cards(file: <F>(path: string) => Promise<F>, c: Collection, numbers: number[]): Promise<Post[]> {
        const chunks = [...new Set(numbers.map((n) => Math.floor(n / CHUNK)))];
        const got = new Map(await Promise.all(chunks.map(async (n) => [n, await file<unknown[]>(`${c}/${n}.json`)] as const)));
        return numbers.flatMap((n) => {
            const card = got.get(Math.floor(n / CHUNK))![n % CHUNK];
            return card ? [c === 'articles' ? this.article(card as ArticleCard) : quotePost(card as QuoteCard)] : [];
        });
    }
    /** Numbers whose text has every word of `q`; null when `q` has nothing to look for. */
    private async search(file: <F>(path: string) => Promise<F>, c: Collection, q: string): Promise<number[] | null> {
        const words = queryWords(q);
        if (!words.length) return null;
        const lists = await Promise.all(
            words.map(async (starts) =>
                either(await Promise.all(starts.map(async (start) => {
                    const all = await file<Record<string, string>>(`${c}/words/${wordShard(start)}.json`);
                    return either([[], ...Object.keys(all).filter((w) => w.startsWith(start)).map((w) => unpack(all[w]))]);
                })))
            )
        );
        return lists.sort((a, b) => a.length - b.length).reduce(both);
    }
    private async slice(file: <F>(path: string) => Promise<F>, c: Collection, found: number[] | null, total: number, page: number, size: number): Promise<Feed> {
        const from = page * size;
        const n = found?.length ?? total;
        const numbers = found ? found.slice(from, from + size) : Array.from({ length: Math.max(0, Math.min(size, n - from)) }, (_, i) => from + i);
        return { items: await this.cards(file, c, numbers), more: n > from + size };
    }

    /** Articles, newest first, under any of: a search, a category, some writers. */
    feed(o: { q?: string; cat?: string; by?: string[] | null; page?: number; size?: number }): Promise<Feed> {
        return this.on(async (file, meta) => {
            const lists = await Promise.all([
                o.q ? this.search(file, 'articles', o.q) : null,
                o.cat ? file<string>(`articles/cat/${o.cat}.json`).then(unpack) : null,
                o.by ? Promise.all(o.by.map(async (name) => unpack((await file<Record<string, string>>(`articles/by/${shard(name, BY_SHARDS)}.json`))[name]))).then((all) => either([[], ...all])) : null,
            ]);
            const limits = lists.filter((l) => l !== null);
            return this.slice(file, 'articles', limits.length ? limits.reduce(both) : null, meta.articles, o.page ?? 0, o.size ?? 9);
        });
    }
    quotes(o: { q?: string; page?: number; size?: number }): Promise<Feed> {
        return this.on(async (file, meta) => this.slice(file, 'quotes', o.q ? await this.search(file, 'quotes', o.q) : null, meta.quotes, o.page ?? 0, o.size ?? 9));
    }
    /** Articles naming exactly this book or person, not just its words somewhere. */
    naming(name: string, size: number): Promise<Post[]> {
        return this.on(async (file) => {
            const found = (await this.search(file, 'articles', name)) ?? [];
            const as = normalizeArabic(name).trim();
            const posts = await this.cards(file, 'articles', found.slice(0, 40));
            return posts.filter((p) => normalizeArabic(`${(p.curated as { title: string }).title} ${(p.tags as string[]).join(' ')}`).includes(as)).slice(0, size);
        });
    }
    /** Posts by id ("s:<slug>", "q:<id>"), for what was saved, shared or linked. */
    items(ids: string[]): Promise<Post[]> {
        return this.on(async (file) => {
            const got = await Promise.all(ids.map(async (id) => {
                const c: Collection = id.startsWith('q:') ? 'quotes' : 'articles';
                const key = id.slice(2);
                const at = await file<Record<string, number[]>>(`${c}/ids/${shard(key, ID_SHARDS)}.json`);
                return (await this.cards(file, c, at[idHash(key)] ?? [])).find((p) => p.id === id);
            }));
            return got.filter((p) => p !== undefined);
        });
    }
    writers = async (): Promise<Writer[]> => (await this.about()).writers.map((w) => ({ ...w, image: w.image && resizeImage(w.image, 96) }));
    /** The parts of a book summary or biography that only its page shows. */
    entry = <T = Record<string, unknown>>(kind: 'books' | 'people' | 'said', slug: string) => this.on((file) => file<T>(`${kind}/${encodeURIComponent(slug)}.json`));

    /** An article in full, and what surrounds it on its page. Null when there is none. */
    async full(slug: string) {
        const r = (await this.keep<Record<string, ArticleRecord>>(`/_data/articles/${shardOf(slug)}.json`))[slug];
        if (!r) return this.native(slug);
        const words = r.keywords ?? [];
        const near = (x: [string, string] | undefined) => x && { id: `s:${x[0]}`, title: x[1] };
        const keyOf = (title: string) => Object.keys(this.titles).find((k) => this.titles[k] === title) ?? '';
        const item: Post = {
            id: `s:${slug}`, type: 'article', thin: undefined, date: r.created_at, tags: (words.length ? words.map(([w]) => w) : [r.categoryTitle]).slice(0, 4),
            curated: {
                slug, title: plainText(r.title), text: plainText(r.preview_text), tldr: r.tldr ?? '', why: r.whyThisMatters ?? '', who: r.whoShouldRead ?? '',
                image: picture(r.original_img_url, 800), avatar: r.profile_image_url_https ? resizeImage(r.profile_image_url_https, 96) : '',
                writer: r.screen_name, category: r.categoryTitle, cat: r.category, url: /^https?:\/\//.test(r.url ?? '') ? r.url : '', host: hostOf(r.url), minutes: r.minutes ?? 0,
            },
        };
        const related = r.related.map(([s, title, image, writer, category]): Post => ({
            id: `s:${s}`, type: 'article', thin: 2, date: '', tags: [],
            curated: { slug: s, title: plainText(title), text: '', tldr: '', why: '', who: '', image: picture(image, 800), avatar: '', writer: writer ?? '', category, cat: keyOf(category), url: '', host: '', minutes: 0 },
        }));
        return { item, tags: words.map(([w, page]): [string, boolean] => [w, !!page]), related, sister: sisterTiles(r.sister), newer: near(r.newer), older: near(r.older) };
    }
    /** An article written on elhellal: the site Worker has no record of those. */
    private async native(slug: string) {
        const [item] = await this.items([`s:${slug}`]);
        const c = item?.curated as { native: string; cat: string } | undefined;
        if (!item || !c?.native) return null;
        const { html, sister } = await this.on((file) => file<{ html: string; sister: SisterLink[] }>(`articles/native/${encodeURIComponent(slug)}.json`));
        const near = await this.around({ id: item.id, cat: c.cat, tags: [] });
        return { ...near, related: near.related.filter((p) => p.id !== item.id), item: { ...item, thin: undefined, html } as Post, sister: sisterTiles(sister) };
    }
    /** The same surroundings for an article a reader wrote: by its tags first, then its category. */
    around(o: { id: string; cat: string; tags: string[] }) {
        return this.on(async (file) => {
            const found = await Promise.all(o.tags.map(async (t) => {
                const slug = slugifyTag(t);
                const [numbers, sister] = (await file<Record<string, [string, SisterLink[]?]>>(`articles/tags/${shard(slug, TAG_SHARDS)}.json`))[slug] ?? [];
                return { t, numbers: unpack(numbers), sister: sister ?? [] };
            }));
            const scores = new Map<number, number>();
            for (const { numbers } of found) if (numbers.length <= BROAD_TAG) for (const n of numbers) scores.set(n, (scores.get(n) ?? 0) + 1 / Math.log2(numbers.length + 1));
            const picks = [...scores].sort(([a, x], [b, y]) => y - x || a - b).slice(0, 6).map(([n]) => n);
            const peers = picks.length < 6 && o.cat ? unpack(await file<string>(`articles/cat/${o.cat}.json`)) : [];
            for (let i = 0; peers.length && picks.length < 6 && i < 50; i++) {
                const n = peers[fnv1a(`${o.id}|${i}`) % peers.length]!;
                if (!picks.includes(n)) picks.push(n);
            }
            const sister = new Map(found.flatMap((f) => f.sister).map((l) => [l[4], l]));
            return {
                item: null, tags: found.map(({ t, numbers }): [string, boolean] => [t, numbers.length > 0]), related: await this.cards(file, 'articles', picks),
                sister: sisterTiles([...sister.values()].slice(0, 3)), newer: undefined, older: undefined,
            };
        });
    }
}
