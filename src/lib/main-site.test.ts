// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepOff, livePosts, mainPages, pageOf, setMainCategory, syncMain, type LivePost } from '../../scripts/lib/community-main';
import { communityShell, mainHome, splitData } from '../../scripts/lib/main-home';
import { SHELL_HEAD, SHELL_VIEW } from './community-shell';

const BOOK = 'https://books.elhellal.com/x/';
const img = '/api/community/image/81d47a8138a254221cf11329.jpg';
const post = (o: Partial<LivePost> = {}): LivePost => ({ id: 'n1798248086592281660', type: 'article', title: 'عنوان "مقتبس"', html: '<p>أول &amp; ثانٍ.</p>\n\n<p>آخر</p>', cover: img, category: 'education', author: { handle: 'abd', name: 'عبد' }, ...o });
const opts = { category: 'education', pubDate: '2026-12-26', sisters: new Set([BOOK]) };
const API = 'https://site/api/community';
const serve = (posts: LivePost[]) => async () => new Response(JSON.stringify({ posts }));

describe('a reader\'s article as a page', () => {
    it('keeps the body in one HTML block and drops what is not allowed', () => {
        const md = pageOf(post({ html: '<p>أ</p>\n\n<script>x</script><p onclick="x">ب</p>' }), opts);
        expect(md.split('---\n')[2]).toBe('<div><p>أ</p> <p>ب</p></div>\n');
        expect(md).toContain('title: "عنوان \\"مقتبس\\""');
        expect(md).toContain(`large: "https://elhellal.com${img}"`);
    });
    it('describes it with plain words', () => expect(pageOf(post(), opts)).toContain('description: "أول & ثانٍ. آخر"'));
    it('points book links at pages that exist', () => {
        const md = pageOf(post({ html: '<p><a href="#/book/x">x</a><a href="#/book/y">y</a></p>' }), opts);
        expect(md).toContain(`href="${BOOK}"`);
        expect(md).toContain('href="https://elhellal.com/book/y/"');
    });
    it('names nobody who chose not to be named', () => {
        const { author: _, ...hidden } = post();
        expect(pageOf(hidden, opts)).not.toMatch(/authorUrl|عبد/);
    });
});

describe('keeping pages in step', () => {
    let root: string;
    let file: string;
    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'main-'));
        fs.mkdirSync(path.join(root, 'src/content/community'), { recursive: true });
        fs.mkdirSync(path.join(root, 'src/data'), { recursive: true });
        fs.writeFileSync(path.join(root, 'src/data/sister-sites.json'), '{}');
        file = path.join(root, 'src/content/community/a.md');
        fs.writeFileSync(file, pageOf(post(), opts));
        fs.writeFileSync(path.join(root, 'src/content/community/from-write.md'), '---\ntitle: "x"\n---\n');
    });
    afterEach(() => fs.rmSync(root, { recursive: true }));

    it('gives a house article one page, and takes it back to the drafts when it is taken down', async () => {
        fs.mkdirSync(path.join(root, 'src/content/omar'), { recursive: true });
        const own = path.join(root, 'src/content/omar/npm.md');
        fs.writeFileSync(own, '---\ncommunityId: "n1798248086592281999"\ntitle: "حزم npm"\n---\nنص\n');
        const omar = post({ id: 'n1798248086592281999', title: 'حزم npm', author: { handle: 'omar', name: 'عمر' } });
        expect(await syncMain(root, API, serve([post(), omar]))).toEqual({ added: [], updated: [], removed: [] });
        expect(await syncMain(root, API, serve([post()]))).toEqual({ added: [], updated: [], removed: ['npm'] });
        expect(fs.existsSync(own)).toBe(false);
        expect(fs.readFileSync(path.join(root, '.drafts/house/omar--npm.md'), 'utf8')).toBe('---\npersona: omar\ntitle: "حزم npm"\n---\nنص\n');
    });
    it('leaves an unchanged article alone', async () => expect(await syncMain(root, API, serve([post()]))).toEqual({ added: [], updated: [], removed: [] }));
    it('takes over an edit, keeping address, date and category', async () => {
        expect(await syncMain(root, API, serve([post({ title: 'جديد', category: 'ai' })]))).toEqual({ added: [], updated: ['a'], removed: [] });
        expect(fs.readFileSync(file, 'utf8')).toContain('جديد');
        expect(mainPages(path.dirname(file))).toMatchObject([{ slug: 'a', category: 'education', pubDate: '2026-12-26' }]);
    });
    it('removes only what is no longer public', async () => {
        expect(await syncMain(root, API, serve([]))).toEqual({ added: [], updated: [], removed: ['a'] });
        expect(fs.readdirSync(path.dirname(file))).toEqual(['from-write.md']);
    });
    it('gives every approved article a page of its own, once, unless it is kept off', async () => {
        const both = [post({ id: 'n2000000000000', title: 'مقال جديد', category: 'ai' }), post()];
        expect(await syncMain(root, API, serve(both))).toEqual({ added: ['مقال-جديد'], updated: [], removed: [] });
        expect(await syncMain(root, API, serve(both))).toEqual({ added: [], updated: [], removed: [] });
        expect(mainPages(path.dirname(file)).find((p) => p.id === 'n2000000000000')).toMatchObject({ slug: 'مقال-جديد', category: 'ai' });
        setMainCategory(root, 'n2000000000000', 'health');
        await syncMain(root, API, serve(both));
        expect(mainPages(path.dirname(file)).find((p) => p.id === 'n2000000000000')?.category).toBe('health');
        keepOff(root, 'n2000000000000', true);
        expect(await syncMain(root, API, serve(both))).toEqual({ added: [], updated: [], removed: ['مقال-جديد'] });
        expect(await syncMain(root, API, serve(both))).toEqual({ added: [], updated: [], removed: [] });
    });
    it('never takes an address that is used, and skips what is not an article', async () => {
        const got = await syncMain(root, API, serve([post(), post({ id: 'n3', title: 'a' }), post({ id: 'n4', type: 'photo' }), post({ id: 'n5', reblog: 'n3' })]));
        expect(got.added).toEqual(['a-2']);
    });
    it('changes nothing when the server fails or is a local one', async () => {
        await expect(syncMain(root, API, async () => new Response('{}', { status: 500 }))).rejects.toThrow();
        await expect(syncMain(root, API, async () => new Response('<html>'))).rejects.toThrow();
        await expect(syncMain(root, 'http://localhost:4321/api/community', serve([]))).rejects.toThrow();
        expect(fs.existsSync(file)).toBe(true);
    });
    it('asks for many in batches', async () => {
        let n = 0;
        await livePosts(API, Array.from({ length: 81 }, (_, i) => `n${i}`), async () => (n++, new Response('{"posts":[]}')));
        expect(n).toBe(3);
    });
});

describe('the new version as the home page', () => {
    const old = '<html><head><title>الهلال</title><meta name="description" content="قديم"><meta property="og:title" content="o"><meta name="viewport" content="v"><link rel="sitemap" href="/s.xml"><script type="application/ld+json">{"@type":"WebSite"}</script></head><body><script type="application/ld+json">{"@type":"ItemList"}</script></body></html>';
    const fresh = '<!DOCTYPE html><html lang="ar"><head><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>ت</title><meta name="description" content="جديد"><link rel="canonical" href="https://elhellal.com/"></head><body><main></main></body></html>';
    it('is open to search engines and described like the site', () => {
        const html = mainHome(fresh, old);
        expect(html).not.toMatch(/noindex|no-referrer|ItemList|جديد/);
        expect(html).toContain('lang="ar">');
        for (const s of ['قديم', 'og:title', 'sitemap', 'WebSite', 'canonical']) expect(html.split(s).length).toBe(2);
    });
    it('stops the build when the page changed shape', () => expect(() => mainHome(fresh.replace('name="robots"', 'name="robot"'), old)).toThrow('robots'));
    it('makes a frame for the other pages that says nothing of the home page', () => {
        const html = communityShell(mainHome(fresh.replace('<main></main>', '<main id="view"></main>'), old));
        expect(html).not.toMatch(/<title>|canonical|قديم|og:title|ld\+json/);
        expect(html).toContain(`${SHELL_HEAD}</head>`);
        expect(html).toContain(`<main id="view">${SHELL_VIEW}</main>`);
    });
    it('moves the lists to a file named after them', () => {
        const json = JSON.stringify({ books: [{ title: 'أ "ب" \u2028' }], people: [], pages: {} });
        const got = splitData(`<head><meta charset="UTF-8"></head><script type="application/json" id="data">${json}</script>`);
        expect(got.html).toContain(`<script defer src="${got.file}">`);
        expect(got.html).not.toContain('application/json');
        const self: { homeData?: unknown } = {};
        new Function('self', got.script)(self);
        expect(self.homeData).toEqual(JSON.parse(json));
    });
});
