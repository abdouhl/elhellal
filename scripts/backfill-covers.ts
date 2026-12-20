/**
 * Finds covers for catalog articles that have none: the first usable picture
 * in the post's body (scripts/lib/substack-cover.ts). The importers do this
 * for new posts; this is for the ones imported before.
 *
 *   bun run backfill-covers             each author's RSS feed (one request per
 *                                       author, reaches their latest ~20 posts)
 *   bun run backfill-covers -- --deep   also every older post, one request each (hours)
 *
 * What was checked is kept in .cache/covers.json, so it can be stopped and
 * re-run. The catalog is only read and written in one go at the end (or on
 * Ctrl-C), so an admin import running meanwhile isn't overwritten.
 */

import fs from 'node:fs';
import { readArticles, writeArticles } from '../src/lib/articles-store.ts';
import { firstBodyImage } from './lib/substack-cover.ts';

const CACHE = '.cache/covers.json';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; elhellal/1.0)' };
const WORKERS = 2;
const DELAY_MS = 700;
const RATE_LIMIT_WAIT_MS = 30_000;
const deep = process.argv.includes('--deep');

/** Checked posts ("<host>/<post slug>") → image URL, or '' when the body has none. */
const found: Record<string, string> = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, 'utf-8')) : {};
const feedsRead = new Set<string>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function postKey(url: string | undefined): string | null {
    const m = url?.match(/^https?:\/\/([^/]+\.substack\.com)\/p\/([^/?#]+)/);
    return m ? `${m[1]}/${m[2]}` : null;
}

function saveCache() {
    fs.mkdirSync('.cache', { recursive: true });
    fs.writeFileSync(CACHE, JSON.stringify(found));
}

async function get(url: string): Promise<Response | null> {
    for (let attempt = 0; attempt < 4; attempt++) {
        const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15_000) }).catch(() => null);
        if (res?.status !== 429) return res;
        await sleep(RATE_LIMIT_WAIT_MS * (attempt + 1));
    }
    return null;
}

async function pool<T>(items: T[], label: string, run: (item: T) => Promise<void>) {
    let next = 0;
    await Promise.all(
        Array.from({ length: WORKERS }, async () => {
            while (next < items.length) {
                const i = next++;
                await run(items[i]!).catch(() => {});
                if ((i + 1) % 100 === 0) {
                    saveCache();
                    console.log(`${label} ${i + 1}/${items.length} — ${Object.values(found).filter(Boolean).length} images`);
                }
                await sleep(DELAY_MS);
            }
        })
    );
    saveCache();
}

function apply() {
    saveCache();
    // A picture an author puts in several posts is a logo or signature, not a cover.
    const uses = new Map<string, number>();
    for (const img of Object.values(found)) if (img) uses.set(img, (uses.get(img) ?? 0) + 1);
    const data = readArticles();
    let filled = 0;
    for (const cat of data.articles) {
        for (const a of cat.content) {
            const img = a.original_img_url ? '' : found[postKey(a.url) ?? ''];
            if (!img || uses.get(img)! > 1) continue;
            a.original_img_url = img;
            filled++;
        }
    }
    if (filled) writeArticles(data);
    console.log(`✅ ${filled} covers added, ${Object.keys(found).length} posts checked`);
}

const wanted = new Set<string>();
for (const cat of readArticles().articles) {
    for (const a of cat.content) {
        const key = a.original_img_url ? null : postKey(a.url);
        if (key && !(key in found)) wanted.add(key);
    }
}
const hosts = [...new Set([...wanted].map((k) => k.split('/')[0]!))];
console.log(`${wanted.size} posts to check, ${hosts.length} authors`);

process.on('SIGINT', () => {
    apply();
    process.exit();
});

await pool(hosts, 'feeds', async (host) => {
    const res = await get(`https://${host}/feed`);
    if (!res?.ok) return;
    feedsRead.add(host);
    for (const item of (await res.text()).split('<item>').slice(1)) {
        const key = postKey(item.match(/<link>([^<]+)<\/link>/)?.[1]);
        if (key && wanted.has(key)) found[key] = firstBodyImage(item);
    }
});
console.log(`${feedsRead.size}/${hosts.length} feeds answered`);

if (deep) {
    await pool([...wanted].filter((k) => !(k in found)), 'posts', async (key) => {
        const [host, slug] = key.split('/');
        const res = await get(`https://${host}/api/v1/posts/${slug}`);
        if (res?.status === 404) found[key] = '';
        if (!res?.ok) return;
        found[key] = firstBodyImage(((await res.json()) as { body_html?: string }).body_html);
    });
}

apply();
