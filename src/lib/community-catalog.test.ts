// @vitest-environment node
// The whole catalog, built once and read back through the browser's own code.
import { beforeAll, describe, expect, it } from 'vitest';
import { buildCommunityData } from '../../scripts/lib/community-data';
import { loadArticles } from './articles-data';
import { Catalog, indexWords, pack, queryWords, unpack } from './community-catalog';
import { normalizeArabic } from './feed';
import { readNativePosts } from './native-posts';

let files: Map<string, string>;
let asked: string[] = [];
const serve = async (path: string) => {
    asked.push(path);
    if (path.startsWith('/_data/articles/')) return new Response('{}');
    const text = files.get(decodeURIComponent(path.replace('/community-data/', '')));
    return new Response(text ?? '', { status: text === undefined ? 404 : 200 });
};
const titles = Object.fromEntries(loadArticles().articles.map((c) => [c.category, c.title]));
const open = () => new Catalog(titles, serve);
beforeAll(async () => { files = await buildCommunityData(); }, 60_000);

describe('packing and words', () => {
    it('round-trips numbers', () => {
        for (const l of [[], [0], [0, 1, 37, 50_000]]) expect(unpack(pack(l))).toEqual(l);
    });
    it('folds spelling and the definite article', () => {
        expect(indexWords('الفلسفة وَالمدرسة في الله')).toEqual(['فلسفه', 'مدرسه', 'الله']);
        const finds = (q: string, text: string) => queryWords(q).every((starts) => indexWords(text).some((w) => starts.some((s) => w.startsWith(s))));
        expect(finds('فلسفه', 'الفلسفة')).toBe(true);
        expect(finds('الفل', 'الفلسفة')).toBe(true);
        expect(finds('والفلسفة', 'فلسفة')).toBe(true);
        expect(finds('الله', 'لهجة')).toBe(false);
        expect(queryWords('في من ا')).toEqual([]);
    });
});

describe('the catalog', () => {
    it('pages through everything newest first, without gaps or repeats', async () => {
        const c = open();
        const seen: string[] = [];
        let last = '9999';
        for (let page = 0; page < 30; page++) {
            const got = await c.feed({ page });
            expect(got.items).toHaveLength(9);
            for (const p of got.items) {
                seen.push(p.id);
                // What was written here lately comes before everything.
                if ((p.curated as any).native && last === '9999') continue;
                expect((p.date as string) <= last).toBe(true);
                last = p.date as string;
            }
        }
        expect(new Set(seen).size).toBe(270);
    });
    it('ends where a category ends', async () => {
        const c = open();
        const smallest = [...loadArticles().articles].filter((x) => x.content.length).sort((a, b) => a.content.length - b.content.length)[0]!;
        const n = new Set(smallest.content.map((a) => a.slug)).size;
        const all: unknown[] = [];
        for (let page = 0, more = true; more && page < 1000; page++) {
            const got = await c.feed({ cat: smallest.category, page, size: 30 });
            all.push(...got.items);
            more = got.more;
            expect(got.items.every((p) => (p.curated as any).cat === smallest.category)).toBe(true);
        }
        expect(all.length).toBeLessThanOrEqual(n);
        expect(all.length).toBeGreaterThan(0);
    });
    it('finds what a plain scan for whole words finds', async () => {
        const c = open();
        for (const q of ['الفلسفة', 'ابن خلدون', 'الذكاء الاصطناعي']) {
            const words = indexWords(q);
            const want = new Set<string>();
            for (const cat of loadArticles().articles) for (const a of cat.content) {
                const has = new Set(indexWords(`${a.title} ${a.screen_name} ${(a.keywords ?? []).join(' ')}`));
                if (a.slug && words.every((w) => has.has(w))) want.add(`s:${a.slug}`);
            }
            const got = new Set<string>();
            for (let page = 0, more = true; more; page++) {
                const r = await c.feed({ q, page, size: 200 });
                r.items.forEach((p) => got.add(p.id));
                more = r.more;
            }
            expect(want.size).toBeGreaterThan(5);
            expect([...want].filter((id) => !got.has(id))).toEqual([]);
        }
        expect((await c.feed({ q: 'زقزقزقزق' })).items).toEqual([]);
    });
    it('answers a search with a handful of small files', async () => {
        const c = open();
        asked = [];
        await c.feed({ q: 'تاريخ الأندلس' });
        const bytes = asked.reduce((n, p) => n + Buffer.byteLength(files.get(p.replace('/community-data/', ''))!), 0);
        expect(asked.length).toBeLessThan(16);
        expect(bytes).toBeLessThan(500_000);
    });
    it('finds posts by id, by writer, and by exact name', async () => {
        const c = open();
        const [a] = (await c.feed({ page: 60 })).items;
        const [q] = (await c.quotes({})).items;
        expect((await c.items([a!.id, q!.id, 's:nothing-like-it'])).map((p) => p.id)).toEqual([a!.id, q!.id]);
        const { writer } = a!.curated as any;
        const by = await c.feed({ by: [writer, 'no-such-writer'], size: 30 });
        expect(by.items.length).toBeGreaterThan(0);
        expect(by.items.every((p) => (p.curated as any).writer === writer)).toBe(true);
        expect((await c.feed({ by: [] })).items).toEqual([]);
        for (const p of await c.naming('ابن خلدون', 5)) expect(normalizeArabic(`${(p.curated as any).title} ${(p.tags as string[]).join(' ')}`)).toContain('ابن خلدون');
    });
    it('has what is written on elhellal, labelled, in full, under its category and writer', async () => {
        const c = open();
        // Approved articles of the community version are in the feed as their writer's posts.
        const native = readNativePosts().filter((p) => !p.communityId);
        for (const p of native) {
            const got = (await c.full(p.slug))!;
            const a = got.item!.curated as any;
            expect(a.native).toBe(p.origin === 'write' ? 'reader' : 'house');
            expect(a.name).toBeTruthy();
            expect(titles[a.cat]).toBeTruthy();
            expect((got.item as any).html).toContain('<p>');
            expect((got.item as any).html).not.toMatch(/pubDate|^---/);
            expect(got.related.length).toBeGreaterThan(0);
            if (p.origin === 'write') for (const [tag] of (got.item as any).html.matchAll(/<a [^>]*href="https?:[^>]*>/g)) expect(tag).toMatch(/nofollow ugc|elhellal\.com/);
        }
        expect((await c.feed({ by: ['omar'], size: 30 })).items).toHaveLength(native.filter((p) => p.collection === 'omar').length);
    });
    it('carries on when a deploy replaces the files', async () => {
        const c = open();
        await c.feed({});
        const old = files;
        const v = JSON.parse(old.get('meta.json')!).v;
        files = new Map([...old].map(([k, t]) => [k.replace(`v/${v}/`, 'v/new/'), k === 'meta.json' ? t.replace(v, 'new') : t]));
        expect((await c.feed({ page: 50 })).items).toHaveLength(9);
        files = old;
    });
});
