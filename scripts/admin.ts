#!/usr/bin/env bun
/**
 * Local admin panel for the catalog: search, edit, move and remove articles,
 * block authors, and settle the moderation script's "review" verdicts. Its Pins
 * tab runs scripts/generate-pinterest-pin.ts --storage r2 (generate, --fix,
 * --remove) and shows what's in the R2 bucket; its Import tab runs
 * scripts/import-substack2.ts and scripts/import-external-blogs.ts, picking
 * Substack authors from a list filled by hand or by scripts/discover-substack.ts.
 * Health lists check-data's problems per article; Publish runs check-data,
 * build and wrangler deploy and commits the data changes; Social runs the X /
 * LinkedIn schedulers and TikTok generators and deletes the media they wrote; Stats charts the catalog.
 * Sites does the same for the sibling repos (../elhellal-quotes, -books,
 * -biographies, -quiz): edit their data, run their scripts, build, deploy, commit,
 * and run their Claude Code skills (book summaries, biographies, quiz questions,
 * translations, new quiz languages) headless with a live log or in Terminal;
 * and for ../abderahmane, whose deploy is a push to main (Cloudflare builds from GitHub).
 * Leads manages the abderahmane blog's /functional-food-leads queue: pick leads to
 * write (opens an interactive Claude Code session), edit / remove / deploy the
 * articles, copy them for X and record X links.
 *
 *   bun run admin                # http://localhost:4322
 *   bun run admin --port 5000
 *
 * Local only — it binds to 127.0.0.1 and has no login. Every change goes
 * straight to the files in src/data/catalog/ and src/data/moderation/, so
 * review it with `git diff`, then `bun run check-data`, commit and deploy.
 *
 * Removing an article or author also adds it to src/data/moderation/blocklist.json,
 * which the importers respect, so removed content never comes back.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Article, ArticlesConfig } from '../src/types/index.ts';
import { bucketFiles, bucketOf, readArticles, writeArticles } from '../src/lib/articles-store.ts';
import {
    loadBlocklist,
    loadOverrides,
    loadVerdicts,
    saveBlocklist,
    saveOverrides,
} from './lib/moderation.ts';
import { loadAuthorNames } from './lib/author-names.ts';
import { loadCandidates, loadDaily, loadTrendingLog, mergeDiscovery, saveCandidates, stillPending, substackUsername } from './lib/substack-candidates.ts';
import * as Tumblr from './lib/tumblr.ts';
import { QUIZ_BLOGS } from './lib/quiz-tumblr-blogs.ts';
import { frontmatter, readNativePosts, type NativePost } from '../src/lib/native-posts.ts';
import type { PersonalBlogPerson } from '../src/data/personal-blogs.ts';
import { slugifyTag } from '../src/utils/tag-slug.ts';
import { catalogTrends, googleTrends, matchPersona, normalizeKeyword, type CatalogTrend, type GoogleTrend } from './lib/trends.ts';
import { archivePages } from './lib/substack-archive.ts';
import { annotatedDay, categorize, isStale, listDays, readCategories as readTrendCategories, readDay, setCategory, snapshot, today as trendToday, uncategorized } from './lib/trend-history.ts';
import { renderHeaders, renderPages, type HeaderInput } from './lib/article-header.ts';
import { personalBlogs, personaArt } from '../src/data/personal-blogs.ts';
import { bannerHtml, cardHtml, DESIGNS, faceHtml, motif } from './lib/persona-art.ts';
import * as Studio from './lib/studio.ts';
import { matchKey } from '../src/lib/sister-sites.ts';
import { linesOf, readSpeakers } from './lib/sisters.ts';
import { foreignInPost, houseArticle } from '../src/lib/arabic-only.ts';
import { builtAt } from './lib/new-version.ts';
import { keepOff, mainPages, setMainCategory, syncMain } from './lib/community-main.ts';
import { articleSlug, freeSlug } from './lib/article-slug.ts';
import { isAvatar } from '../src/lib/avatars.ts';

const portArg = process.argv.indexOf('--port');
const PORT = portArg > -1 ? Number(process.argv[portArg + 1]) : 4322;
/** `--quiet`: nothing runs by itself (discovery, trends), for a second admin next to the real one. */
const QUIET = process.argv.includes('--quiet');
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const PAGE = fileURLToPath(new URL('admin/index.html', import.meta.url));
const SITE = 'https://elhellal.com';

// ─── Catalog cache ────────────────────────────────────────────────────────────

let data: ArticlesConfig = readArticles();
let loadedAt = Date.now();

function reload() {
    data = readArticles();
    loadedAt = Date.now();
}

/**
 * Applies `change` to a fresh read of the catalog and writes it back, so an
 * importer's writes since the last load aren't overwritten with stale data.
 */
function mutate<T>(change: (d: ArticlesConfig) => T): T {
    // An importer writes back the catalog it read at startup, which would undo this change.
    if (importSlot.proc || otherImports().length) {
        throw new HttpError(409, 'An import is running and would overwrite this change — wait for it to finish');
    }
    // `bun run build` / add-slugs rewrite the catalog too.
    if (publishSlot.proc && WRITES_CATALOG.has(publishSlot.job?.mode ?? '')) {
        throw new HttpError(409, 'A build is running and rewrites the catalog — wait for it to finish');
    }
    reload();
    const result = change(data);
    writeArticles(data);
    loadedAt = Date.now();
    return result;
}

interface Row {
    category: string;
    article: Article;
}

const rows = (): Row[] => data.articles.flatMap((c) => c.content.map((article) => ({ category: c.category, article })));

function find(d: ArticlesConfig, id: string): { cat: ArticlesConfig['articles'][number]; index: number } | null {
    for (const cat of d.articles) {
        const index = cat.content.findIndex((a) => a.id_str === id);
        if (index > -1) return { cat, index };
    }
    return null;
}

/** Removals made since the server started, so they can be undone. */
const trash = new Map<string, Row>();

function today() {
    return new Date().toISOString().slice(0, 10);
}

/** Removes the articles from `d` and blocklists them. Returns how many were removed. */
function removeArticles(d: ArticlesConfig, ids: Set<string>, note: string): number {
    const blocklist = loadBlocklist();
    const blocked = new Set(blocklist.articles.map((a) => a.id_str));
    let removed = 0;
    for (const cat of d.articles) {
        cat.content = cat.content.filter((a) => {
            if (!ids.has(a.id_str)) return true;
            removed++;
            trash.set(a.id_str, { category: cat.category, article: a });
            if (!blocked.has(a.id_str)) {
                blocklist.articles.push({
                    id_str: a.id_str,
                    url: a.url,
                    title: a.title,
                    screen_name: a.screen_name,
                    reasons: [],
                    note: note || undefined,
                    removed_at: today(),
                });
                blocked.add(a.id_str);
            }
            return false;
        });
    }
    saveBlocklist(blocklist);
    return removed;
}

// ─── API ──────────────────────────────────────────────────────────────────────

const PAGE_SIZE = 50;

function summary(r: Row) {
    const a = r.article;
    return {
        category: r.category,
        id_str: a.id_str,
        title: a.title,
        preview_text: a.preview_text,
        screen_name: a.screen_name,
        created_at: a.created_at,
        url: a.url,
        original_img_url: a.original_img_url,
        slug: a.slug,
        live: a.slug ? `${SITE}/articles/${encodeURIComponent(a.slug)}/` : undefined,
    };
}

function listArticles(params: URLSearchParams) {
    const q = (params.get('q') ?? '').trim().toLowerCase();
    const category = params.get('category') ?? '';
    const author = params.get('author') ?? '';
    const sort = params.get('sort') ?? 'newest';
    const page = Math.max(1, Number(params.get('page')) || 1);

    let list = rows().filter(
        (r) =>
            (!category || r.category === category) &&
            (!author || r.article.screen_name === author) &&
            (!q ||
                r.article.title.toLowerCase().includes(q) ||
                r.article.screen_name.toLowerCase().includes(q) ||
                r.article.id_str === q ||
                (r.article.url ?? '').toLowerCase().includes(q)),
    );
    if (sort === 'newest') list.sort((a, b) => b.article.created_at.localeCompare(a.article.created_at));
    else if (sort === 'oldest') list.sort((a, b) => a.article.created_at.localeCompare(b.article.created_at));
    // 'title' is the catalog's own order.

    return {
        total: list.length,
        page,
        pages: Math.max(1, Math.ceil(list.length / PAGE_SIZE)),
        items: list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(summary),
    };
}

function listAuthors(params: URLSearchParams) {
    const q = (params.get('q') ?? '').trim().toLowerCase();
    const blocked = new Set(loadBlocklist().authors);
    const byName = new Map<string, { screen_name: string; count: number; latest: string; categories: Set<string>; image?: string | undefined }>();
    for (const r of rows()) {
        const a = r.article;
        let entry = byName.get(a.screen_name);
        if (!entry) {
            entry = { screen_name: a.screen_name, count: 0, latest: '', categories: new Set() };
            byName.set(a.screen_name, entry);
        }
        entry.count++;
        entry.categories.add(r.category);
        if (a.created_at > entry.latest) entry.latest = a.created_at;
        entry.image ??= a.profile_image_url_https;
    }
    const list = [...byName.values()]
        .filter((e) => !q || e.screen_name.toLowerCase().includes(q))
        .sort((a, b) => b.count - a.count)
        .slice(0, 200)
        .map((e) => ({ ...e, categories: [...e.categories], blocked: blocked.has(e.screen_name) }));
    return { total: byName.size, items: list };
}

function listReview() {
    const verdicts = loadVerdicts();
    const overrides = loadOverrides();
    const items = rows()
        .filter((r) => verdicts[r.article.id_str]?.decision === 'review' && !overrides[r.article.id_str])
        .map((r) => ({ ...summary(r), verdict: verdicts[r.article.id_str] }));
    return { total: items.length, items: items.slice(0, 100) };
}

function listBlocked() {
    const b = loadBlocklist();
    return {
        authors: b.authors,
        articles: [...b.articles].reverse().slice(0, 300).map((a) => ({ ...a, restorable: trash.has(a.id_str) })),
        totalArticles: b.articles.length,
    };
}

function stats() {
    const b = loadBlocklist();
    return {
        articles: data.articles.reduce((n, c) => n + c.content.length, 0),
        categories: data.articles.map((c) => ({ category: c.category, title: c.title, count: c.content.length })),
        blockedArticles: b.articles.length,
        blockedAuthors: b.authors.length,
        loadedAt,
    };
}

type Body = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const ids = (v: unknown) => new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function removeAction(body: Body) {
    const set = ids(body.ids);
    if (!set.size) throw new HttpError(400, 'No ids');
    const removed = mutate((d) => removeArticles(d, set, str(body.note)));
    return { removed };
}

function blockAuthor(body: Body) {
    const name = str(body.screen_name);
    if (!name) throw new HttpError(400, 'No screen_name');
    const removed = mutate((d) => {
        const set = new Set(d.articles.flatMap((c) => c.content.filter((a) => a.screen_name === name).map((a) => a.id_str)));
        const n = removeArticles(d, set, `author @${name} blocked`);
        const blocklist = loadBlocklist();
        if (!blocklist.authors.includes(name)) blocklist.authors.push(name);
        saveBlocklist(blocklist);
        return n;
    });
    return { removed };
}

function unblockAuthor(body: Body) {
    const name = str(body.screen_name);
    const blocklist = loadBlocklist();
    blocklist.authors = blocklist.authors.filter((a) => a !== name);
    saveBlocklist(blocklist);
    return { ok: true };
}

/** Takes the article off the blocklist and, if it was removed in this session, puts it back. */
function restoreArticle(body: Body) {
    const id = str(body.id_str);
    const blocklist = loadBlocklist();
    blocklist.articles = blocklist.articles.filter((a) => a.id_str !== id);
    saveBlocklist(blocklist);
    const row = trash.get(id);
    if (!row) return { restored: false };
    mutate((d) => {
        if (find(d, id)) return;
        const cat = d.articles.find((c) => c.category === row.category) ?? d.articles[0]!;
        cat.content.push(row.article);
    });
    trash.delete(id);
    return { restored: true };
}

const EDITABLE = ['title', 'preview_text', 'original_img_url', 'created_at'] as const;

function editArticle(body: Body) {
    const id = str(body.id_str);
    const changes = (body.changes ?? {}) as Body;
    const moveTo = str(changes.category);
    if (changes.created_at !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(str(changes.created_at))) {
        throw new HttpError(400, 'created_at must be YYYY-MM-DD');
    }
    return mutate((d) => {
        const hit = find(d, id);
        if (!hit) throw new HttpError(404, 'Article not found — reload');
        const article = hit.cat.content[hit.index]!;
        for (const key of EDITABLE) {
            if (typeof changes[key] !== 'string') continue;
            const value = (changes[key] as string).trim();
            if (key === 'title' && !value) throw new HttpError(400, 'Title cannot be empty');
            if (value) article[key] = value;
            else delete article[key as 'original_img_url'];
        }
        if (moveTo && moveTo !== hit.cat.category) {
            const target = d.articles.find((c) => c.category === moveTo);
            if (!target) throw new HttpError(400, `Unknown category ${moveTo}`);
            hit.cat.content.splice(hit.index, 1);
            target.content.push(article);
        }
        return summary({ category: moveTo || hit.cat.category, article });
    });
}

/** Settles a "review" verdict: keep it, or remove it now. */
function decide(body: Body) {
    const id = str(body.id_str);
    const decision = str(body.decision);
    if (decision !== 'keep' && decision !== 'remove') throw new HttpError(400, 'decision must be keep or remove');
    const overrides = loadOverrides();
    overrides[id] = decision;
    saveOverrides(overrides);
    if (decision === 'remove') {
        const note = loadVerdicts()[id]?.note ?? '';
        mutate((d) => removeArticles(d, new Set([id]), note));
    }
    return { ok: true };
}

// ─── Pinterest pins (R2) ─────────────────────────────────────────────────────
// Runs scripts/generate-pinterest-pin.ts --storage r2 as a child process, one
// job at a time, and keeps its output so the page can poll it.

const PIN_SCRIPT = fileURLToPath(new URL('generate-pinterest-pin.ts', import.meta.url));
const ROOT = path.dirname(path.dirname(PIN_SCRIPT));
const R2_BUCKET = process.env.R2_BUCKET || 'elhellalpins';
const R2_PUBLIC_URL = (process.env.R2_PUBLIC_URL || 'https://pins.elhellal.com').replace(/\/$/, '');

/** The quiz's languages, from the sibling repo (the pin script needs it anyway). */
const QUIZ_LANGS: string[] = await import('../../elhellal-quiz/src/i18n.ts').then((m) => m.LANGS as string[]).catch(() => ['ar']);
const PIN_SCOPES = ['articles', 'quotes', 'books', 'bio', ...QUIZ_LANGS.map((l) => `quiz-${l}`)];
const PIN_MODES = ['generate', 'fix', 'remove'] as const;

/** A scope's feed in the bucket ("quiz-ar" is the default language: quiz-feed.xml). */
function feedKey(scope: string) {
    if (scope === 'articles') return 'feed.xml';
    if (scope === `quiz-${QUIZ_LANGS[0]}`) return 'quiz-feed.xml';
    return `${scope}-feed.xml`;
}

/** Same grouping as the pin script's keyKind(): images/<scope folder>/…, articles are everything else. */
function imageScope(key: string) {
    const folder = key.split('/')[0]!;
    if (folder === 'quotes' || folder === 'books' || folder === 'bio') return folder;
    if (folder === 'quiz') return `quiz-${QUIZ_LANGS[0]}`;
    if (/^quiz-[a-z]{2}$/.test(folder)) return folder;
    return 'articles';
}

let s3: { client: any; sdk: typeof import('@aws-sdk/client-s3') } | null = null;
async function r2() {
    if (s3) return s3;
    const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_KEY } = process.env;
    if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_KEY) {
        throw new HttpError(500, 'R2 credentials missing: set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_KEY in .env');
    }
    const sdk = await import('@aws-sdk/client-s3');
    const client = new sdk.S3Client({
        region: 'auto',
        endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_KEY },
    });
    return (s3 = { client, sdk });
}

async function r2Text(key: string): Promise<string | null> {
    const { client, sdk } = await r2();
    try {
        const res = await client.send(new sdk.GetObjectCommand({ Bucket: R2_BUCKET, Key: key }));
        return await res.Body.transformToString('utf-8');
    } catch {
        return null;
    }
}

/** What's in the bucket right now: images per scope, feed items per scope, published.json size. */
async function pinStatus() {
    const { client, sdk } = await r2();
    const images: Record<string, number> = Object.fromEntries(PIN_SCOPES.map((s) => [s, 0]));
    let token: string | undefined;
    do {
        const res: any = await client.send(new sdk.ListObjectsV2Command({ Bucket: R2_BUCKET, Prefix: 'images/', ContinuationToken: token }));
        for (const obj of res.Contents ?? []) {
            if (!obj.Key?.endsWith('.png')) continue;
            const scope = imageScope(obj.Key.slice('images/'.length));
            images[scope] = (images[scope] ?? 0) + 1;
        }
        token = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (token);

    const scopes = await Promise.all(
        PIN_SCOPES.map(async (scope) => {
            const xml = await r2Text(feedKey(scope));
            return {
                scope,
                images: images[scope] ?? 0,
                feedItems: xml === null ? null : xml.split('<item>').length - 1,
                feedUrl: `${R2_PUBLIC_URL}/${feedKey(scope)}`,
            };
        }),
    );
    const published = JSON.parse((await r2Text('published.json')) ?? '{}');
    return {
        bucket: R2_BUCKET,
        scopes,
        published: Array.isArray(published.urls) ? published.urls.length : 0,
        checkedAt: Date.now(),
    };
}

interface Job {
    id: number;
    mode: string;
    scopes: string[];
    command: string;
    startedAt: number;
    endedAt?: number;
    exitCode?: number | null;
    stopped?: boolean;
    lines: string[];
    /** Lines dropped from the front to cap memory; line n is lines[n - dropped]. */
    dropped: number;
}

const MAX_LINES = 5000;

/** One job at a time per slot; the last one's output stays for the page to poll. */
interface Slot {
    job: Job | null;
    proc: ReturnType<typeof Bun.spawn> | null;
    onExit?: () => void;
}
const pinSlot: Slot = { job: null, proc: null };

function pushOutput(job: Job, text: string, partial: { rest: string }) {
    // Progress bars redraw with \r; treat it as a line break so the log stays readable.
    const parts = (partial.rest + text).split(/\r?\n|\r/);
    partial.rest = parts.pop()!;
    job.lines.push(...parts);
    if (job.lines.length > MAX_LINES) {
        const extra = job.lines.length - MAX_LINES;
        job.lines.splice(0, extra);
        job.dropped += extra;
    }
}

async function pipe(job: Job, stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    const partial = { rest: '' };
    for await (const chunk of stream) pushOutput(job, decoder.decode(chunk, { stream: true }), partial);
    if (partial.rest) pushOutput(job, '\n', partial);
}

function startJob(slot: Slot, script: string, args: string[], meta: Pick<Job, 'mode' | 'scopes'>) {
    return startCommand(slot, [process.execPath, 'run', script, ...args], `bun run scripts/${path.basename(script)} ${args.join(' ')}`, meta);
}

/** Runs any command in `slot` (in the repo root unless `cwd` says otherwise); `display` is what the log shows as the command. */
function startCommand(slot: Slot, cmd: string[], display: string, meta: Pick<Job, 'mode' | 'scopes'>, cwd = ROOT, env: Record<string, string> = {}) {
    const job: Job = {
        id: (slot.job?.id ?? 0) + 1,
        ...meta,
        command: display,
        startedAt: Date.now(),
        lines: [],
        dropped: 0,
    };
    const proc = Bun.spawn(cmd, {
        cwd,
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, FORCE_COLOR: '0', ...env },
    });
    slot.job = job;
    slot.proc = proc;
    void Promise.all([pipe(job, proc.stdout as ReadableStream<Uint8Array>), pipe(job, proc.stderr as ReadableStream<Uint8Array>), proc.exited]).then(([, , code]) => {
        job.exitCode = code;
        job.endedAt = Date.now();
        if (slot.proc === proc) slot.proc = null;
        slot.onExit?.();
    });
    return publicJob(job, 0);
}

function stopJob(slot: Slot) {
    if (!slot.proc || !slot.job) throw new HttpError(409, 'No job is running');
    slot.job.stopped = true;
    // SIGINT like Ctrl-C, so the script can clean up (the pin script closes its headless browser).
    slot.proc.kill('SIGINT');
    return { ok: true };
}

function runPins(body: Body) {
    if (pinSlot.proc) throw new HttpError(409, 'A pin job is already running');
    const mode = str(body.mode) as (typeof PIN_MODES)[number];
    if (!PIN_MODES.includes(mode)) throw new HttpError(400, `mode must be one of ${PIN_MODES.join(', ')}`);
    const scopes = [...ids(body.scopes)];
    const unknown = scopes.find((s) => !PIN_SCOPES.includes(s));
    if (unknown) throw new HttpError(400, `Unknown scope ${unknown}`);
    if (!scopes.length) throw new HttpError(400, 'Pick at least one content type');
    // --remove deletes images and empties feeds: make the page send the scope back as confirmation.
    if (mode === 'remove' && str(body.confirm) !== scopes.join('+')) throw new HttpError(400, 'Removal not confirmed');

    const args = ['--storage', 'r2', ...scopes.map((s) => `--${s}`)];
    if (mode === 'fix') args.push('--fix');
    if (mode === 'remove') args.push('--remove');
    const batch = Number(body.batch);
    if (mode === 'generate' && Number.isInteger(batch) && batch > 0) args.push('--batch', String(batch));

    return startJob(pinSlot, PIN_SCRIPT, args, { mode, scopes });
}

function publicJob(job: Job, from: number) {
    const start = Math.max(0, from - job.dropped);
    return {
        ...job,
        running: job.endedAt === undefined,
        lines: job.lines.slice(start),
        next: job.dropped + job.lines.length,
    };
}

function pinJobState(params: URLSearchParams) {
    return {
        scopes: PIN_SCOPES,
        job: pinSlot.job ? publicJob(pinSlot.job, Number(params.get('from')) || 0) : null,
    };
}

// ─── Imports ──────────────────────────────────────────────────────────────────
// Runs the Substack / external-blog importers. They read the whole catalog at
// startup and write it back as they go, so catalog edits here are refused while
// one runs (see mutate), and the cache is reloaded when it ends.

const SUBSTACK_SCRIPT = fileURLToPath(new URL('import-substack2.ts', import.meta.url));
const BLOGS_SCRIPT = fileURLToPath(new URL('import-external-blogs.ts', import.meta.url));
const BLOG_REGISTRY = path.join(ROOT, 'src/data/external-blogs.ts');
const importSlot: Slot = { job: null, proc: null, onExit: reload };

/** Importers started outside the admin (e.g. in a terminal), as "pid command" lines. */
function otherImports(): string[] {
    const res = Bun.spawnSync(['pgrep', '-fl', 'scripts/import-(substack|external-blogs)']);
    return res.stdout
        .toString()
        .split('\n')
        .filter((line) => line.trim() && Number(line.split(' ')[0]) !== importSlot.proc?.pid);
}

const splitList = (v: unknown) => str(v).split(/[\s,]+/).filter(Boolean);

function runImport(body: Body) {
    if (importSlot.proc) throw new HttpError(409, 'An import is already running');
    const others = otherImports();
    if (others.length) throw new HttpError(409, `Another import is running outside the admin: ${others.join('; ')}`);
    if (publishSlot.proc && WRITES_CATALOG.has(publishSlot.job?.mode ?? '')) throw new HttpError(409, 'A build is running — import when it has finished');
    const source = str(body.source);
    const only = body.only !== false;

    if (source === 'substack' || source === 'substack-fix') {
        if (source === 'substack-fix') return startJob(importSlot, SUBSTACK_SCRIPT, ['--fix'], { mode: 'substack --fix', scopes: [] });
        const inputs = splitList(body.items);
        const bad = inputs.filter((i) => !substackUsername(i));
        if (bad.length) throw new HttpError(400, `Not a Substack username or *.substack.com URL: ${bad.join(', ')}`);
        const blocked = new Set(loadBlocklist().authors);
        const users = [...new Set(inputs.map((i) => substackUsername(i)!))];
        const blockedUsers = users.filter((u) => blocked.has(u));
        if (blockedUsers.length) throw new HttpError(400, `Blocked author(s): ${blockedUsers.join(', ')} — unblock them first`);
        if (only && !users.length) throw new HttpError(400, 'Enter at least one username');
        return startJob(importSlot, SUBSTACK_SCRIPT, [...(only ? ['--only'] : []), ...users], { mode: 'substack', scopes: users });
    }
    if (source === 'blogs') {
        const urls = [...new Set(splitList(body.items))];
        if (only && !urls.length) throw new HttpError(400, 'Enter at least one blog URL');
        const args = [...(only ? ['--only'] : []), ...(body.save ? ['--save'] : []), ...urls];
        return startJob(importSlot, BLOGS_SCRIPT, args, { mode: 'blogs', scopes: urls });
    }
    throw new HttpError(400, 'source must be substack, substack-fix or blogs');
}

/** Blogs in src/data/external-blogs.ts (read fresh: --save appends to it). */
function registeredBlogs() {
    const src = fs.readFileSync(BLOG_REGISTRY, 'utf-8');
    return [...src.matchAll(/slug:\s*['"]([^'"]+)['"][\s\S]*?url:\s*['"]([^'"]+)['"]/g)].map((m) => ({ slug: m[1]!, url: m[2]! }));
}

function importState(params: URLSearchParams) {
    return {
        job: importSlot.job ? publicJob(importSlot.job, Number(params.get('from')) || 0) : null,
        others: otherImports(),
        blogs: registeredBlogs(),
    };
}

// ─── Substack candidates ──────────────────────────────────────────────────────
// Authors queued for import (scripts/lib/substack-candidates.ts): added by hand or by a
// discovery run. "Run discovery" (and the daily run) is scripts/discover-daily.ts: it
// discovers authors, lists them, and imports just their trending posts (Ollama summaries);
// their whole archive is imported from this list.

const DISCOVER_SCRIPT = fileURLToPath(new URL('discover-daily.ts', import.meta.url));

const discoverSlot: Slot = {
    job: null,
    proc: null,
    onExit: () => {
        reload(); // the trending posts went into the catalog
        const d = loadDaily();
        discoverSlot.job?.lines.push('', `Daily state: ${d.discovered ?? 0} new author(s), ${d.imported ?? 0} trending post(s) imported, ${d.pending ?? 0} pending${d.note ? ` — ${d.note}` : ''}`);
    },
};

/** Articles on the site per author (lowercased screen_name), from the cached catalog. */
function articleCountsByAuthor() {
    const counts = new Map<string, number>();
    for (const r of rows()) {
        const name = r.article.screen_name.toLowerCase();
        counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return counts;
}

function listCandidates() {
    const blocked = new Set(loadBlocklist().authors);
    const counts = articleCountsByAuthor();
    // Drop candidates who have articles on the site now (imported since they were listed).
    // (Authors with only their trending posts imported stay until their archive is.)
    const all = loadCandidates();
    const pending = all.filter((c) => stillPending(c, counts.get(c.username) ?? 0));
    if (pending.length !== all.length) saveCandidates(pending);
    const items = pending
        .map((c) => ({ ...c, articles: counts.get(c.username) ?? 0, blocked: blocked.has(c.username) }))
        .sort((a, b) => b.added_at.localeCompare(a.added_at) || (b.score ?? 0) - (a.score ?? 0));
    return { items };
}

function addCandidates(body: Body) {
    const inputs = splitList(body.items);
    const bad = inputs.filter((i) => !substackUsername(i));
    if (bad.length) throw new HttpError(400, `Not a Substack username or *.substack.com URL: ${bad.join(', ')}`);
    const blocked = new Set(loadBlocklist().authors);
    const onSite = articleCountsByAuthor();
    const list = loadCandidates();
    const have = new Set(list.map((c) => c.username));
    const skipped: string[] = [];
    let added = 0;
    for (const username of new Set(inputs.map((i) => substackUsername(i)!))) {
        if (blocked.has(username) || onSite.has(username)) skipped.push(username);
        else if (!have.has(username)) {
            list.push({ username, source: 'manual', added_at: today() });
            have.add(username);
            added++;
        }
    }
    saveCandidates(list);
    return { added, skipped };
}

function removeCandidates(body: Body) {
    const names = ids(body.usernames);
    const list = loadCandidates();
    const kept = list.filter((c) => !names.has(c.username));
    saveCandidates(kept);
    return { removed: list.length - kept.length };
}

const SUBSTACK_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', Accept: '*/*' };

/** How many posts a Substack has: the /p/ URLs in its sitemap (one request), or,
 *  for publications without one, the archive API paged through to the end. */
async function substackPostCount(username: string): Promise<number> {
    const base = `https://${username}.substack.com`;
    const sm = await fetch(`${base}/sitemap.xml`, { headers: SUBSTACK_HEADERS, signal: AbortSignal.timeout(20000) });
    if (sm.ok) {
        const xml = await sm.text();
        if (xml.includes('<urlset')) return new Set(xml.match(/<loc>[^<]*\/p\/[^<]*<\/loc>/g) ?? []).size;
    }
    const slugs = new Set<string>();
    for await (const page of archivePages<{ slug: string }>(base, { limit: 50, headers: SUBSTACK_HEADERS })) {
        const before = slugs.size;
        for (const p of page) slugs.add(p.slug);
        if (slugs.size === before || slugs.size >= 10_000) break; // a publication that repeats its last page, or a safety cap
    }
    return slugs.size;
}

/** Counts the posts of the given usernames (or every candidate not counted yet). */
async function countCandidatePosts(body: Body) {
    const wanted = ids(body.usernames);
    const targets = loadCandidates().filter((c) => (wanted.size ? wanted.has(c.username) : c.posts == null)).map((c) => c.username);
    const counts = new Map<string, number>();
    const failed: string[] = [];
    const queue = [...targets];
    await Promise.all(Array.from({ length: 6 }, async () => {
        for (let u = queue.shift(); u; u = queue.shift()) {
            try {
                counts.set(u, await substackPostCount(u));
            } catch {
                failed.push(u);
            }
        }
    }));
    // Re-read: the list may have changed while we were fetching.
    const list = loadCandidates();
    for (const c of list) {
        const n = counts.get(c.username);
        if (n != null) Object.assign(c, { posts: n, posts_at: today() });
    }
    saveCandidates(list);
    return { counted: counts.size, failed };
}

function runDiscover(body: Body) {
    if (discoverSlot.proc) throw new HttpError(409, 'Discovery is already running');
    if (importSlot.proc) throw new HttpError(409, 'An import is running — discover when it has finished');
    const args: string[] = [];
    const geo = splitList(body.geo).map((g) => g.toUpperCase());
    if (geo.some((g) => !/^[A-Z]{2}$/.test(g))) throw new HttpError(400, 'Countries must be 2-letter codes, e.g. SA EG MA');
    if (geo.length) args.push('--geo', geo.join(','));
    for (const key of ['pages', 'days'] as const) {
        if (body[key] == null || body[key] === '') continue;
        const n = Number(body[key]);
        if (!Number.isInteger(n) || n < 0) throw new HttpError(400, `${key} must be a whole number`);
        if (n > 0) args.push(`--${key}`, String(n));
    }
    if (body.all) args.push('--all');
    return startJob(discoverSlot, DISCOVER_SCRIPT, args, { mode: 'discover', scopes: geo });
}

function discoverState(params: URLSearchParams) {
    const daily = loadDaily();
    const next = daily.last_run ? new Date(Date.parse(daily.last_run) + DAILY_MS).toISOString() : null;
    return { job: discoverSlot.job ? publicJob(discoverSlot.job, Number(params.get('from')) || 0) : null, daily: { ...daily, next } };
}

/** For the Trending tab: is daily discovery working, and the articles it added (newest first, with their catalog entry). */
function discoverTrending() {
    const daily = loadDaily();
    const byUrl = new Map(rows().map((r) => [r.article.url ?? '', r]));
    const names = loadAuthorNames();
    const added = loadTrendingLog().reverse().slice(0, 300).map((x) => {
        const r = byUrl.get(x.url);
        return {
            ...x,
            name: names[x.author] ?? '',
            inCatalog: !!r,
            category: r?.category ?? '',
            slug: r?.article.slug ?? '',
            tldr: r?.article.tldr ?? '',
            image: r?.article.original_img_url ?? '',
        };
    });
    return {
        running: !!discoverSlot.proc,
        runningSince: discoverSlot.proc ? discoverSlot.job?.startedAt : null,
        last_run: daily.last_run ?? null,
        next: daily.last_run ? new Date(Date.parse(daily.last_run) + DAILY_MS).toISOString() : null,
        note: daily.note ?? '',
        pending: daily.pending ?? 0,
        runs: daily.runs ?? [],
        added,
    };
}

// Daily: while the admin runs, discovery (+ trending posts import) starts once every 24 hours,
// unless something that writes the catalog is busy (then it waits for the next check).
const DAILY_MS = 24 * 3600_000;
function dailyDiscover() {
    const last = Date.parse(loadDaily().last_run ?? '') || 0;
    if (Date.now() - last < DAILY_MS || discoverSlot.proc || importSlot.proc || otherImports().length) return;
    if (publishSlot.proc && WRITES_CATALOG.has(publishSlot.job?.mode ?? '')) return;
    console.log('🔎 Daily discovery: new Substack authors + their trending posts');
    startJob(discoverSlot, DISCOVER_SCRIPT, [], { mode: 'discover (daily)', scopes: [] });
}
if (!QUIET) {
    setTimeout(dailyDiscover, 2 * 60_000);
    setInterval(dailyDiscover, 15 * 60_000);
}

// ─── Publish ──────────────────────────────────────────────────────────────────
// check-data → build → wrangler deploy, one step at a time in one slot, plus a
// git summary of the changes, a commit (data paths, or everything) and git push.

/** What the admin and the importers change. Commits only ever include these. */
const DATA_PATHS = ['src/content/community', 'src/content/house', 'src/content/omar', 'src/content/layla', 'src/content/youssef', 'src/content/yacine', 'public/thumbs', 'public/personas', 'src/data/personas.json', 'src/data/catalog', 'src/data/moderation', 'src/data/community-main.json', 'src/data/author-names.json', 'src/data/external-blogs.ts', 'public/llms.txt', 'scripts/admin/roadmap.json'];
const BUN = process.execPath;
const publishSite = (...steps: string[]) => ({ cmd: [BUN, 'run', 'scripts/publish-site.ts', ...steps], display: `bun run scripts/publish-site.ts ${steps.join(' ')}` });
const PUBLISH_STEPS: Record<string, { cmd: string[]; display: string }> = {
    check: { cmd: [BUN, 'run', 'check-data'], display: 'bun run check-data' },
    'add-slugs': { cmd: [BUN, 'run', 'add-slugs'], display: 'bun run add-slugs' },
    build: { cmd: [BUN, 'run', 'build'], display: 'bun run build' },
    // scripts/publish-site.ts retries broken uploads, and ends with indexnow: it pings
    // search engines with the pages that are new since the last deploy.
    deploy: publishSite('--site'),
    'build+deploy': publishSite('--build', '--site'),
    community: publishSite('--community'),
    everything: publishSite('--build', '--community', '--site'),
    push: { cmd: ['git', 'push'], display: 'git push' },
};
/** Steps that rewrite the catalog (prepare-data runs add-slugs). */
const WRITES_CATALOG = new Set(['add-slugs', 'build', 'build+deploy', 'everything']);
const publishSlot: Slot = { job: null, proc: null, onExit: reload };

function runPublish(body: Body) {
    if (publishSlot.proc) throw new HttpError(409, 'A publish step is already running');
    const step = str(body.step);
    const def = PUBLISH_STEPS[step];
    if (!def) throw new HttpError(400, `step must be one of ${Object.keys(PUBLISH_STEPS).join(', ')}`);
    if (WRITES_CATALOG.has(step) && (importSlot.proc || otherImports().length)) {
        throw new HttpError(409, 'An import is running — building now would race its catalog writes');
    }
    if (step === 'deploy' && !fs.existsSync(path.join(ROOT, 'dist/_data'))) throw new HttpError(400, 'No build in dist/ — run Build first');
    if (step === 'push') return startPush();
    return startCommand(publishSlot, def.cmd, def.display, { mode: step, scopes: [] });
}

/** git push in the publish slot; sets the upstream on a branch's first push. */
function startPush() {
    if (publishSlot.proc) throw new HttpError(409, 'A publish step is already running');
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD').out.trim();
    const cmd = git('rev-parse', '--abbrev-ref', '@{u}').ok ? ['git', 'push'] : ['git', 'push', '-u', 'origin', branch];
    return startCommand(publishSlot, cmd, cmd.join(' '), { mode: 'push', scopes: [] });
}

function git(...args: string[]) {
    const res = Bun.spawnSync(['git', ...args], { cwd: ROOT });
    return { ok: res.exitCode === 0, out: res.stdout.toString(), err: res.stderr.toString() };
}

/** Changed data files, as git status --porcelain entries (renames give both paths). */
function changedDataFiles() {
    return git('status', '--porcelain', '--untracked-files=all', '--', ...DATA_PATHS)
        .out.split('\n')
        .filter(Boolean)
        .map((line) => ({ status: line.slice(0, 2), paths: line.slice(3).split(' -> ').map((p) => p.replace(/^"|"$/g, '')) }));
}

/** Article ids added / removed vs HEAD, from the changed catalog files only. */
function catalogDelta(files: string[]) {
    const idsOf = (text: string | null) => {
        try {
            return text ? (JSON.parse(text) as Article[]).map((a) => a.id_str) : [];
        } catch {
            return [];
        }
    };
    const before = new Set<string>();
    const after = new Set<string>();
    for (const file of files.filter((f) => f.startsWith('src/data/catalog/') && f.endsWith('.json') && !f.endsWith('categories.json'))) {
        const head = git('show', `HEAD:${file}`);
        idsOf(head.ok ? head.out : null).forEach((id) => before.add(id));
        const abs = path.join(ROOT, file);
        idsOf(fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null).forEach((id) => after.add(id));
    }
    return {
        added: [...after].filter((id) => !before.has(id)).length,
        removed: [...before].filter((id) => !after.has(id)).length,
    };
}

function publishState(params: URLSearchParams) {
    return { job: publishSlot.job ? publicJob(publishSlot.job, Number(params.get('from')) || 0) : null, builtAt: builtAt() };
}

function gitState() {
    const files = changedDataFiles();
    const numstat = new Map(
        git('diff', 'HEAD', '--numstat', '--', ...DATA_PATHS)
            .out.split('\n')
            .filter(Boolean)
            .map((l) => {
                const [add, del, file] = l.split('\t');
                return [file!, { add: Number(add) || 0, del: Number(del) || 0 }] as const;
            }),
    );
    const all = files.flatMap((f) => f.paths);
    const upstream = git('rev-list', '--left-right', '--count', '@{u}...HEAD');
    const [behind, ahead] = upstream.ok ? upstream.out.trim().split(/\s+/).map(Number) : [null, null];
    const dataSet = new Set(all);
    const others = git('status', '--porcelain', '-z', '--untracked-files=all')
        .out.split('\0')
        .filter((e) => /^[ MADRCU?!]{2} /.test(e))
        .map((e) => ({ status: e.slice(0, 2), path: e.slice(3) }))
        .filter((f) => !dataSet.has(f.path));
    return {
        branch: git('rev-parse', '--abbrev-ref', 'HEAD').out.trim(),
        last: git('log', '-1', '--format=%h %s (%cr)').out.trim(),
        ahead,
        behind,
        dataPaths: DATA_PATHS,
        shortstat: git('diff', 'HEAD', '--shortstat', '--', ...DATA_PATHS).out.trim(),
        delta: all.length <= 600 ? catalogDelta(all) : null,
        otherChanges: others.length,
        otherFiles: others.slice(0, 100),
        remote: git('remote', 'get-url', 'origin').out.trim(),
        files: files.slice(0, 300).map((f) => ({ status: f.status, path: f.paths.join(' → '), ...(numstat.get(f.paths.at(-1)!) ?? {}) })),
        totalFiles: files.length,
    };
}

/** Commits the data paths (or, with `all`, every change), then optionally starts git push. */
function commitData(body: Body) {
    const message = str(body.message).trim();
    if (!message) throw new HttpError(400, 'Write a commit message');
    if (importSlot.proc || otherImports().length) throw new HttpError(409, 'An import is running — commit when it has finished');
    if (publishSlot.proc) throw new HttpError(409, 'A publish step is running — commit when it has finished');
    let commit;
    if (body.all) {
        if (!git('status', '--porcelain').out.trim()) throw new HttpError(400, 'Nothing to commit');
        const add = git('add', '-A');
        if (!add.ok) throw new HttpError(500, add.err);
        commit = git('commit', '-m', message);
    } else {
        if (!changedDataFiles().length) throw new HttpError(400, 'No data changes to commit');
        const add = git('add', '-A', '--', ...DATA_PATHS);
        if (!add.ok) throw new HttpError(500, add.err);
        // --only semantics: commits just these paths, other staged work stays staged.
        const paths = [...new Set(changedDataFiles().flatMap((f) => f.paths))];
        commit = git('commit', '-m', message, '--', ...paths);
    }
    if (!commit.ok) throw new HttpError(500, commit.err || commit.out);
    if (body.push) startPush();
    return { ok: true, output: commit.out.trim(), pushing: !!body.push };
}

/** POSIX single-quoting for the generated shell script. */
const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Commits and pushes this repo and every sibling site's repo in one job (the publish slot's log).
 * Always every change in each repo (new files, code, data — `git add -A`). Each repo is pushed even with
 * nothing new to commit, so earlier unpushed commits go up too. A failing repo doesn't stop the rest.
 */
function commitAllSites(body: Body) {
    const message = str(body.message).trim();
    if (!message) throw new HttpError(400, 'Write a commit message');
    if (publishSlot.proc) throw new HttpError(409, 'A publish step is running — wait for it to finish');
    if (importSlot.proc || otherImports().length) throw new HttpError(409, 'An import is running — commit when it has finished');
    if (sitesSlot.proc) throw new HttpError(409, `${sitesSlot.job?.mode} is running on a site — commit when it has finished`);
    const repos = [
        { title: 'elhellal', dir: ROOT },
        ...Object.values(SITES).map((s) => ({ title: s.title, dir: s.dir })),
    ];
    const blocks = repos.map(({ title, dir }) => {
        const head = `echo; echo ${sq(`━━ ${title} — ${dir}`)}`;
        if (!fs.existsSync(path.join(dir, '.git'))) return `${head}; echo 'not a git repo — skipped'`;
        const commit = `git add -A && { git diff --cached --quiet && echo 'nothing to commit' || git commit -m "$MSG"; }`;
        const push = `if git rev-parse --abbrev-ref '@{u}' >/dev/null 2>&1; then git push; else git push -u origin "$(git branch --show-current)"; fi`;
        return `${head}\n(cd ${sq(dir)} && ${commit} && ${push}) || { echo '✗ ${title.replace(/'/g, '')} failed'; fail=1; }`;
    });
    const script = ['fail=0', ...blocks, 'echo', '[ $fail = 0 ] && echo "✓ All repos committed and pushed" || echo "✗ Some repos failed — see above"', 'exit $fail'].join('\n');
    return startCommand(publishSlot, ['sh', '-c', script], `commit & push ${repos.length} repos (all changes)`, { mode: 'push-all', scopes: [] }, ROOT, { MSG: message });
}

// ─── Data health ──────────────────────────────────────────────────────────────
// check-data's checks, per article, so they can be fixed from the page.

const HEALTH_KINDS = {
    missing_image: 'Missing image',
    bad_image: 'Bad image URL',
    missing_url: 'Missing source URL',
    wrong_file: 'Wrong month file',
    out_of_order: 'Out of order',
    missing_slug: 'Missing slug',
    duplicate_slug: 'Duplicate slug',
    duplicate_id: 'Duplicate id',
    bad_date: 'Bad created_at',
    empty_preview: 'Empty preview',
} as const;
type HealthKind = keyof typeof HEALTH_KINDS;

let healthCache: { at: number; items: { row: Row; file: string; kinds: HealthKind[] }[] } | null = null;

function scanHealth() {
    if (healthCache?.at === loadedAt) return healthCache.items;
    const scanned: { row: Row; file: string; kinds: HealthKind[] }[] = [];
    for (const cat of data.articles) {
        for (const file of bucketFiles(cat.category)) {
            let prev: Article | null = null;
            for (const article of JSON.parse(fs.readFileSync(file, 'utf-8')) as Article[]) {
                const kinds: HealthKind[] = [];
                const img = article.original_img_url;
                if (!img) kinds.push('missing_image');
                else if (!/^https?:\/\//.test(img) || !URL.canParse(img)) kinds.push('bad_image');
                if (!article.url) kinds.push('missing_url');
                if (`${bucketOf(article)}.json` !== path.basename(file)) kinds.push('wrong_file');
                if (prev && article.title.localeCompare(prev.title) < 0) kinds.push('out_of_order');
                if (!article.slug) kinds.push('missing_slug');
                if (!/^\d{4}-\d{2}-\d{2}$/.test(article.created_at ?? '')) kinds.push('bad_date');
                if (!article.preview_text?.trim()) kinds.push('empty_preview');
                scanned.push({ row: { category: cat.category, article }, file: `${cat.category}/${path.basename(file)}`, kinds });
                prev = article;
            }
        }
    }
    const count = (key: (a: Article) => string | undefined) => {
        const n = new Map<string, number>();
        for (const s of scanned) {
            const k = key(s.row.article);
            if (k) n.set(k, (n.get(k) ?? 0) + 1);
        }
        return n;
    };
    const slugs = count((a) => a.slug);
    const idCounts = count((a) => a.id_str);
    for (const s of scanned) {
        if (s.row.article.slug && slugs.get(s.row.article.slug)! > 1) s.kinds.push('duplicate_slug');
        if (idCounts.get(s.row.article.id_str)! > 1) s.kinds.push('duplicate_id');
    }
    const items = scanned.filter((s) => s.kinds.length);
    healthCache = { at: loadedAt, items };
    return items;
}

function listHealth(params: URLSearchParams) {
    const all = scanHealth();
    const kind = params.get('kind') ?? '';
    const category = params.get('category') ?? '';
    const page = Math.max(1, Number(params.get('page')) || 1);
    const counts = Object.fromEntries(Object.keys(HEALTH_KINDS).map((k) => [k, 0])) as Record<HealthKind, number>;
    for (const s of all) for (const k of s.kinds) counts[k]++;
    const list = all.filter((s) => (!kind || s.kinds.includes(kind as HealthKind)) && (!category || s.row.category === category));
    // Group duplicates next to each other.
    if (kind === 'duplicate_slug') list.sort((a, b) => (a.row.article.slug ?? '').localeCompare(b.row.article.slug ?? ''));
    if (kind === 'duplicate_id') list.sort((a, b) => a.row.article.id_str.localeCompare(b.row.article.id_str));
    return {
        kinds: HEALTH_KINDS,
        counts,
        totalArticles: all.length,
        total: list.length,
        page,
        pages: Math.max(1, Math.ceil(list.length / PAGE_SIZE)),
        ids: list.length <= 5000 ? list.map((s) => s.row.article.id_str) : null,
        items: list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((s) => ({ ...summary(s.row), file: s.file, kinds: s.kinds })),
    };
}

/** Rewrites the catalog through writeArticles(), which re-sorts and re-buckets every file. */
function rewriteCatalog() {
    let result = { written: 0, removed: 0 };
    mutate((d) => {
        result = writeArticles(d);
    });
    return result;
}

// ─── Social schedulers ────────────────────────────────────────────────────────
// x-schedule / linkedin-schedule (write a console snippet to paste on the site)
// and the TikTok slideshow generators (write PNG folders to upload by hand).

const SOCIAL = {
    x: { script: 'x-schedule.ts', snippet: '.x-schedule/snippet.js', post: 'https://x.com/home' },
    // X helpers: one-click runner / verify, the edited-plan rebuild, the stats scraper + report
    'x-run': { script: 'x-run.ts' },
    'x-rebuild': { script: 'x-schedule.ts' },
    'x-stats': { script: 'x-stats.ts' },
    linkedin: { script: 'linkedin-schedule.ts', snippet: '.linkedin-schedule/snippet.js', post: 'https://www.linkedin.com/company/84134110/admin/page-posts/published/' },
    tumblr: { script: 'tumblr-schedule.ts' },
    'tiktok-slides': { script: 'generate-tiktok-slideshow.ts', out: 'tiktok-slides' },
    'tiktok-books': { script: 'generate-tiktok-book-summary.ts', out: 'tiktok-slides/book-summaries' },
} as const;
type SocialTool = keyof typeof SOCIAL;
const socialSlot: Slot = { job: null, proc: null };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function intArg(body: Body, key: string, min: number, max: number): number | null {
    if (body[key] == null || body[key] === '') return null;
    const n = Number(body[key]);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${key} must be a whole number from ${min} to ${max}`);
    return n;
}

/** `--month M YYYY` from body.month = "YYYY-MM" (an <input type=month>). */
function monthArgs(body: Body): string[] {
    const m = /^(\d{4})-(\d{2})$/.exec(str(body.month));
    if (!m) throw new HttpError(400, 'Pick a month');
    return ['--month', String(Number(m[2])), m[1]!];
}

function socialArgs(tool: SocialTool, body: Body): string[] {
    const args: string[] = [];
    const span = str(body.span);
    const date = str(body.date);
    if (date && !DATE_RE.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');

    if (tool === 'x' || tool === 'linkedin') {
        if (span === 'day') args.push('--day');
        else if (span === 'next') args.push('--month');
        else if (span === 'month') args.push(...monthArgs(body));
        else throw new HttpError(400, 'span must be day, next or month');
        const articles = intArg(body, 'articles', 0, 12);
        const quizzes = intArg(body, 'quizzes', 0, 12);
        if (articles === 0) args.push('--no-articles');
        else if (articles) args.push('--articles', String(articles));
        if (quizzes === 0) args.push('--no-quiz');
        else if (quizzes) args.push('--quizzes', String(quizzes));
        if (tool === 'linkedin') {
            const quotes = intArg(body, 'quotes', 0, 12);
            if (quotes === 0) args.push('--no-quotes');
            else if (quotes) args.push('--quotes', String(quotes));
        }
        if (tool === 'x') {
            if (body.book === false) args.push('--no-book');
            const quotes = intArg(body, 'quotes', 0, 12);
            if (quotes === 0) args.push('--no-quotes');
            else if (quotes) args.push('--quotes', String(quotes));
            for (const [key, off] of [['cards', '--no-cards'], ['bios', '--no-bio'], ['roundup', '--no-roundup'], ['recycle', '--no-recycle'], ['jitter', '--no-jitter']] as const) {
                if (body[key] === false) args.push(off);
            }
            if (body.aiHooks) args.push('--ai-hooks');
            if (body.autoTimes) args.push('--auto-times');
            const share = intArg(body, 'noLinkShare', 0, 100);
            if (share !== null) args.push('--no-link-share', String(share / 100));
            const tz = str(body.tz);
            if (tz) {
                if (tz !== 'local' && !/^[A-Za-z]+\/[A-Za-z_]+$/.test(tz)) throw new HttpError(400, 'tz must be an IANA zone like Asia/Riyadh, or local');
                args.push('--tz', tz);
            }
            const ramadan = str(body.ramadan);
            if (ramadan) {
                if (!['auto', 'on', 'off'].includes(ramadan)) throw new HttpError(400, 'ramadan must be auto, on or off');
                args.push('--ramadan', ramadan);
            }
        }
        if (span === 'next') {
            const days = intArg(body, 'days', 1, 60);
            if (days) args.push('--days', String(days));
        }
        const category = str(body.category);
        if (category) {
            if (!data.articles.some((c) => c.category === category)) throw new HttpError(400, `Unknown category ${category}`);
            args.push('--category', category);
        }
        const since = str(body.since);
        if (since) {
            if (!DATE_RE.test(since)) throw new HttpError(400, 'since must be YYYY-MM-DD');
            args.push('--since', since);
        }
        if (date && span !== 'month') args.push('--date', date);
        if (body.random) args.push('--random');
    } else if (tool === 'tumblr') {
        if (span === 'day') args.push('--day');
        else if (span === 'next') args.push('--next', String(intArg(body, 'days', 1, 60) ?? 7));
        else if (span === 'month') args.push(...monthArgs(body));
        else throw new HttpError(400, 'span must be day, next or month');
        for (const k of ['articles', 'quotes', 'books', 'bios', 'quizzes', 'reblogs']) {
            const n = intArg(body, k, 0, 12);
            if (n !== null) args.push(`--${k}`, String(n));
        }
        for (const k of ['from', 'to']) {
            const t = str(body[k]);
            if (!t) continue;
            if (!TIME_RE.test(t)) throw new HttpError(400, `${k} must be HH:MM`);
            args.push(`--${k}`, t);
        }
        const category = str(body.category);
        if (category) {
            if (!data.articles.some((c) => c.category === category)) throw new HttpError(400, `Unknown category ${category}`);
            args.push('--category', category);
        }
        if (date && span !== 'month') args.push('--date', date);
        if (body.random) args.push('--random');
    } else if (tool === 'x-run') {
        if (body.verify) args.push('--verify');
        if (body.fix) args.push('--verify', '--fix');
        return [...new Set(args)];
    } else if (tool === 'x-rebuild') {
        return ['--rebuild'];
    } else if (tool === 'x-stats') {
        if (body.report) args.push('--report');
        else {
            const days = intArg(body, 'days', 1, 120);
            if (days) args.push('--days', String(days));
        }
        return args;
    } else if (tool === 'tiktok-slides') {
        const count = intArg(body, 'count', 1, 12);
        if (count) args.push('--count', String(count));
        if (span === 'month') {
            args.push(...monthArgs(body));
            const perDay = intArg(body, 'perDay', 1, 3) ?? 1;
            args.push('--per-day', String(perDay));
            const times = (Array.isArray(body.times) ? body.times : [body.time]).map(str).filter(Boolean).slice(0, perDay);
            if (times.length) {
                if (!times.every((t) => TIME_RE.test(t))) throw new HttpError(400, 'times must be HH:MM');
                if (times.length !== perDay) throw new HttpError(400, `Give ${perDay} post times`);
                args.push('--time', times.join(','));
            }
        } else if (date) args.push('--date', date);
        if (body.force) args.push('--force');
    } else {
        const count = intArg(body, 'count', 1, 20);
        if (count) args.push('--count', String(count));
        const book = str(body.book).trim();
        if (book) args.push('--book', book);
        if (date) args.push('--date', date);
    }
    if (body.dryRun) args.push('--dry-run');
    return args;
}

function runSocial(body: Body) {
    if (socialSlot.proc) throw new HttpError(409, 'A social job is already running');
    const tool = str(body.tool) as SocialTool;
    if (!(tool in SOCIAL)) throw new HttpError(400, `tool must be one of ${Object.keys(SOCIAL).join(', ')}`);
    return startJob(socialSlot, fileURLToPath(new URL(SOCIAL[tool].script, import.meta.url)), socialArgs(tool, body), { mode: tool, scopes: [] });
}

/** Dated output folders of a TikTok generator, newest first, with their PNG counts. */
function socialOutputs(tool: 'tiktok-slides' | 'tiktok-books') {
    const dir = path.join(ROOT, SOCIAL[tool].out);
    if (!fs.existsSync(dir)) return [];
    const pngs = (d: string): number =>
        fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? pngs(path.join(d, e.name)) : e.name.endsWith('.png') ? 1 : 0), 0);
    return fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}(-\d)?$/.test(e.name))
        .map((e) => e.name)
        .sort()
        .reverse()
        .slice(0, 14)
        .map((name) => ({ name, images: pngs(path.join(dir, name)) }));
}

function snippetInfo(tool: 'x' | 'linkedin') {
    const file = path.join(ROOT, SOCIAL[tool].snippet);
    if (!fs.existsSync(file)) return null;
    const st = fs.statSync(file);
    return { mtime: st.mtimeMs, size: st.size, post: SOCIAL[tool].post };
}

const TIKTOK_PROMPT = path.join(ROOT, 'tiktok-slides/upload-prompt.txt');

/** The Claude in Chrome prompt the last `tiktok-slides --month` run wrote. */
function tiktokPromptInfo() {
    if (!fs.existsSync(TIKTOK_PROMPT)) return null;
    const text = fs.readFileSync(TIKTOK_PROMPT, 'utf-8');
    const posts = [...text.matchAll(/^──────── POST \d+\/\d+ — (\S+) at (\S+)/gm)].map((m) => `${m[1]} ${m[2]}`);
    return { mtime: fs.statSync(TIKTOK_PROMPT).mtimeMs, posts: posts.length, first: posts[0] ?? null, last: posts.at(-1) ?? null };
}

function tiktokPrompt() {
    if (!fs.existsSync(TIKTOK_PROMPT)) throw new HttpError(404, 'No prompt yet — generate a month first');
    return { text: fs.readFileSync(TIKTOK_PROMPT, 'utf-8') };
}

/** Opens Terminal running Claude Code with Chrome on the prompt file. */
function tiktokPostInChrome() {
    if (!fs.existsSync(TIKTOK_PROMPT)) throw new HttpError(404, 'No prompt yet — generate a month first');
    return openClaude('Read tiktok-slides/upload-prompt.txt and do exactly what it says, using the Claude in Chrome tools.', ['--chrome'], ROOT);
}

// How far each channel is scheduled: the latest post time each scheduler recorded.
// X / LinkedIn / TikTok are planned a month at a time, YouTube / Tumblr by day.
// The furthest date ever seen is kept in .social-coverage.json, so deleting a
// batch folder (YouTube, TikTok) doesn't lose it; a date typed in the panel
// (`manual`) covers uploads made outside the schedulers.
const COVERAGE_FILE = path.join(ROOT, '.social-coverage.json');
const COVERAGE = ['x', 'linkedin', 'tiktok', 'youtube', 'tumblr'] as const;
type CoveragePlatform = (typeof COVERAGE)[number];
type CoverageStore = Partial<Record<CoveragePlatform, { last?: string; manual?: string }>>;

function readCoverage(): CoverageStore {
    try { return JSON.parse(fs.readFileSync(COVERAGE_FILE, 'utf-8')); } catch { return {}; }
}

/** Latest "YYYY-MM-DD…" string among values (they all sort as text). */
const latest = (dates: (string | undefined | null)[]) => dates.filter((d): d is string => !!d && /^\d{4}-\d{2}-\d{2}/.test(d)).sort().at(-1) ?? null;

function coverageSources(): Record<CoveragePlatform, string | null> {
    const values = (file: string) => { try { return Object.values(readJson(path.join(ROOT, file)) as Record<string, string>); } catch { return []; } };
    let tumblr: string[] = [];
    try { tumblr = Object.values((readJson(path.join(Tumblr.TUMBLR_DIR, 'posted.json')) as { items?: Record<string, { at?: string }> }).items ?? {}).map((i) => i.at ?? ''); } catch {}
    const tiktok: string[] = [];
    if (fs.existsSync(TIKTOK_PROMPT)) {
        for (const m of fs.readFileSync(TIKTOK_PROMPT, 'utf-8').matchAll(/^──────── POST \d+\/\d+ — (\d{4}-\d{2}-\d{2})/gm)) tiktok.push(m[1]!);
    }
    for (const tool of ['tiktok-slides', 'tiktok-books'] as const) for (const o of socialOutputs(tool)) tiktok.push(o.name.slice(0, 10));
    const youtube = fs.existsSync(QUIZ_VIDEOS_OUT)
        ? fs.readdirSync(QUIZ_VIDEOS_OUT).map((n) => /^youtube-\d{4}-\d{2}-\d{2}_(\d{4}-\d{2}-\d{2})$/.exec(n)?.[1] ?? '')
        : [];
    return {
        x: latest(values('.x-schedule/posted.json')),
        linkedin: latest(values('.linkedin-schedule/posted.json')),
        tiktok: latest(tiktok),
        youtube: latest(youtube),
        tumblr: latest(tumblr),
    };
}

function socialCoverage() {
    const store = readCoverage();
    const found = coverageSources();
    let changed = false;
    const out = {} as Record<CoveragePlatform, { last: string | null; manual: string | null; unit: 'month' | 'day' }>;
    for (const p of COVERAGE) {
        const entry = (store[p] ??= {});
        const auto = latest([entry.last, found[p]]);
        if (auto && auto !== entry.last) { entry.last = auto; changed = true; }
        out[p] = { last: latest([auto, entry.manual]), manual: entry.manual ?? null, unit: p === 'youtube' || p === 'tumblr' ? 'day' : 'month' };
    }
    if (changed) fs.writeFileSync(COVERAGE_FILE, JSON.stringify(store, null, 2));
    // The quiz's Tumblr blogs are read live, so deleting queued posts moves their date back.
    const quiz = Object.fromEntries(QUIZ_LANGS.filter((l) => QUIZ_BLOGS[l]).map((l) => [`tumblr-${l}`, { last: quizTumblrCoverage(l).last, manual: null, unit: 'day' as const, label: `Tumblr quiz ${l.toUpperCase()}` }]));
    return { ...out, ...quiz };
}

/** Sets (or with an empty date clears) the hand-entered "scheduled through" date of one channel. */
function setSocialCoverage(body: Body) {
    const p = str(body.platform) as CoveragePlatform;
    if (!COVERAGE.includes(p)) throw new HttpError(400, `platform must be one of ${COVERAGE.join(', ')}`);
    const date = str(body.date);
    if (date && !DATE_RE.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    const store = readCoverage();
    store[p] = { ...store[p], manual: date || undefined };
    fs.writeFileSync(COVERAGE_FILE, JSON.stringify(store, null, 2));
    return { coverage: socialCoverage() };
}

function socialState(params: URLSearchParams) {
    return {
        coverage: socialCoverage(),
        tiktokPrompt: tiktokPromptInfo(),
        job: socialSlot.job ? publicJob(socialSlot.job, Number(params.get('from')) || 0) : null,
        snippets: { x: snippetInfo('x'), linkedin: snippetInfo('linkedin') },
        outputs: { 'tiktok-slides': socialOutputs('tiktok-slides'), 'tiktok-books': socialOutputs('tiktok-books') },
    };
}

// The latest X batch (.x-schedule/plan.json): shown as a calendar, editable until its snippet has run.
const X_PLAN = path.join(ROOT, '.x-schedule/plan.json');
const X_PENDING = path.join(ROOT, '.x-schedule/pending.json');
type XPlanItem = { id: string; at: string; kind: string; text: string; media?: string[]; category?: string; author?: string; style?: string };

function xPlan() {
    if (!fs.existsSync(X_PLAN)) return { plan: null };
    const plan = JSON.parse(fs.readFileSync(X_PLAN, 'utf-8')) as { batch: string; created: string; tz: string; items: XPlanItem[] };
    const pending = fs.existsSync(X_PENDING) ? JSON.parse(fs.readFileSync(X_PENDING, 'utf-8')) : {};
    return { plan, editable: !!pending[plan.batch] };
}

/** Saves edits (dropped posts, new text or time) and rewrites the snippet with `x-schedule --rebuild`. */
function saveXPlan(body: Body) {
    const { plan, editable } = xPlan();
    if (!plan) throw new HttpError(404, 'No plan yet — run the X scheduler first');
    if (!editable) throw new HttpError(409, 'This batch already reported back from X — plan a new one');
    if (socialSlot.proc) throw new HttpError(409, 'A social job is already running');
    const edits = Array.isArray(body.items) ? (body.items as { id?: unknown; at?: unknown; text?: unknown }[]) : null;
    if (!edits) throw new HttpError(400, 'items must be a list');
    const byId = new Map(plan.items.map((q) => [q.id, q]));
    const items: XPlanItem[] = [];
    const seenAt = new Set<string>();
    for (const e of edits) {
        const q = byId.get(str(e.id));
        if (!q) throw new HttpError(400, `Unknown post ${str(e.id)}`);
        const at = str(e.at) || q.at;
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at)) throw new HttpError(400, `Bad time ${at}`);
        if (seenAt.has(at)) throw new HttpError(400, `Two posts at ${at.replace('T', ' ')} — X needs different minutes`);
        seenAt.add(at);
        const text = typeof e.text === 'string' && e.text.trim() ? e.text.trim() : q.text;
        items.push({ ...q, at, text });
    }
    fs.writeFileSync(X_PLAN, JSON.stringify({ ...plan, items }, null, 2));
    return startJob(socialSlot, fileURLToPath(new URL(SOCIAL['x-rebuild'].script, import.meta.url)), ['--rebuild'], { mode: 'x-rebuild', scopes: [] });
}

/** A card image from x-posts/cards/ for the plan preview. */
function xCard(params: URLSearchParams) {
    const name = params.get('name') ?? '';
    if (!/^cards\/[^/\\]+\.jpg$/.test(name)) throw new HttpError(400, 'Bad card name');
    const file = path.join(ROOT, 'x-posts', name);
    if (!fs.existsSync(file)) throw new HttpError(404, 'No such card');
    return new Response(Bun.file(file), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=3600' } });
}

function socialSnippet(params: URLSearchParams) {
    const tool = params.get('tool');
    if (tool !== 'x' && tool !== 'linkedin') throw new HttpError(400, 'tool must be x or linkedin');
    const file = path.join(ROOT, SOCIAL[tool].snippet);
    if (!fs.existsSync(file)) throw new HttpError(404, 'No snippet yet — run the scheduler first');
    return { text: fs.readFileSync(file, 'utf-8') };
}

/** Opens an output folder in Finder (only names socialOutputs() lists). */
function openOutput(body: Body) {
    const tool = str(body.tool);
    if (tool !== 'tiktok-slides' && tool !== 'tiktok-books') throw new HttpError(400, 'Unknown tool');
    const name = str(body.name);
    if (!socialOutputs(tool).some((o) => o.name === name)) throw new HttpError(404, 'No such folder');
    Bun.spawn(['open', path.join(ROOT, SOCIAL[tool].out, name)]);
    return { ok: true };
}

// ─── Tumblr ──────────────────────────────────────────────────────────────────
// OAuth2 login (Connect → tumblr.com → /api/tumblr/callback), the blog's
// queue (what tumblr-schedule.ts queued, deletable) and its best posts by notes.

let tumblrOAuthState = '';

function tumblrConnect() {
    tumblrOAuthState = crypto.randomUUID();
    return Response.redirect(Tumblr.authorizeUrl(tumblrOAuthState), 302);
}

async function tumblrCallback(params: URLSearchParams) {
    const page = (msg: string) =>
        new Response(`<!doctype html><meta charset="utf-8"><p style="font:16px system-ui;padding:2em">${msg.replace(/</g, '&lt;')}</p><script>setTimeout(()=>location.href='/#social',1500)</script>`, {
            headers: { 'content-type': 'text/html; charset=utf-8' },
        });
    if (params.get('error')) return page(`Tumblr: ${params.get('error_description') || params.get('error')}`);
    if (!tumblrOAuthState || params.get('state') !== tumblrOAuthState) return page('Login expired or did not start here — click Connect Tumblr again.');
    tumblrOAuthState = '';
    await Tumblr.exchangeCode(params.get('code') ?? '');
    return page('Tumblr connected ✓ — back to the admin panel…');
}

/** The Social tab's blog, or a quiz blog with ?quiz=<lang> (each with its own record of what was posted). */
function tumblrBlog(quiz: unknown) {
    const lang = str(quiz);
    if (!lang) return { blog: Tumblr.BLOG, stateFile: path.join(Tumblr.TUMBLR_DIR, 'posted.json') };
    const cfg = Object.hasOwn(QUIZ_BLOGS, lang) ? QUIZ_BLOGS[lang] : undefined;
    if (!cfg) throw new HttpError(400, `No Tumblr blog for ${lang}`);
    return { blog: cfg.blog, stateFile: path.join(Tumblr.TUMBLR_DIR, `quiz-${lang}.json`) };
}

async function tumblrStatus(params: URLSearchParams) {
    const { blog } = tumblrBlog(params.get('quiz'));
    if (!Tumblr.isConnected()) return { connected: false, blog, redirectUri: Tumblr.REDIRECT_URI };
    const [info, followers] = await Promise.all([
        Tumblr.tumblr('GET', `/blog/${blog}/info`),
        Tumblr.tumblr('GET', `/blog/${blog}/followers`, { query: { limit: 1 } }).catch(() => null),
    ]);
    const b = info.blog;
    return { connected: true, blog, title: b.title, url: b.url, posts: b.posts, queue: b.queue ?? null, followers: followers?.total_users ?? b.followers ?? null };
}

/** Text of an NPF post for a one-line preview. */
const npfSummary = (p: any) => p.summary || (p.content ?? []).find((c: any) => c.type === 'poll')?.question || (p.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join(' ').slice(0, 160);
const npfImage = (p: any) => [...(p.content ?? []), ...(p.trail ?? []).flatMap((t: any) => t.content ?? [])].find((c: any) => c.type === 'image')?.media?.at(-1)?.url ?? null;

async function tumblrQueue(params: URLSearchParams) {
    const { blog } = tumblrBlog(params.get('quiz'));
    const out: any[] = [];
    for (let offset = 0; offset < 400; offset += 20) {
        const r = await Tumblr.tumblr('GET', `/blog/${blog}/posts/queue`, { query: { limit: 20, offset, npf: true } });
        out.push(...r.posts);
        if (r.posts.length < 20) break;
    }
    return {
        posts: out
            .map((p) => ({
                id: p.id_string,
                at: p.scheduled_publish_time ? p.scheduled_publish_time * 1000 : null,
                reblog: !!p.parent_post_url || !!p.reblogged_from_id || (p.trail ?? []).length > 0,
                summary: npfSummary(p),
                image: npfImage(p),
                tags: p.tags ?? [],
            }))
            .sort((a, b) => (a.at ?? 0) - (b.at ?? 0)),
    };
}

async function tumblrDelete(body: Body) {
    const { blog, stateFile: file } = tumblrBlog(body.quiz);
    const ids = (Array.isArray(body.ids) ? body.ids : [body.id]).map(str).filter((id) => /^\d+$/.test(id));
    if (!ids.length) throw new HttpError(400, 'No post ids');
    for (const id of ids) await Tumblr.tumblr('POST', `/blog/${blog}/post/delete`, { json: { id } });
    // Free the slots/items so the scheduler can use them again.
    if (fs.existsSync(file)) {
        const st = JSON.parse(fs.readFileSync(file, 'utf-8'));
        for (const [key, v] of Object.entries<any>(st.items ?? {})) {
            if (!ids.includes(v.post)) continue;
            delete st.items[key];
            for (const [slot, item] of Object.entries(st.slots ?? {})) if (item === key) delete st.slots[slot];
        }
        fs.writeFileSync(file, JSON.stringify(st, null, 2));
    }
    return { deleted: ids.length };
}

/** The blog's recent published posts, most notes first, with where they link. */
async function tumblrTop(params: URLSearchParams) {
    const { blog } = tumblrBlog(params.get('quiz'));
    const posts: any[] = [];
    for (let offset = 0; offset < 200; offset += 20) {
        const r = await Tumblr.tumblr('GET', `/blog/${blog}/posts`, { query: { limit: 20, offset, npf: true } });
        posts.push(...r.posts);
        if (r.posts.length < 20) break;
    }
    // Quiz posts carry their type in the link (utm_content); ids can change when a queued post goes out.
    const kindOf = (p: any) => /utm_content=(\w+)/.exec(JSON.stringify(p.content ?? []))?.[1] ?? null;
    const site = (u: string | undefined) => (u ? (URL.parse(u)?.hostname ?? '') : '');
    const top = posts
        .map((p) => ({ id: p.id_string, url: p.post_url, at: p.timestamp * 1000, notes: p.note_count ?? 0, summary: npfSummary(p), image: npfImage(p), site: site(p.source_url), kind: kindOf(p), reblog: (p.trail ?? []).length > 0 }))
        .sort((a, b) => b.notes - a.notes);
    const bySite: Record<string, { posts: number; notes: number }> = {};
    for (const p of top) {
        const k = p.reblog ? 'reblogs' : (params.get('quiz') && p.kind) || p.site || 'other';
        bySite[k] ??= { posts: 0, notes: 0 };
        bySite[k].posts++;
        bySite[k].notes += p.notes;
    }
    return { total: top.length, notes: top.reduce((n, p) => n + p.notes, 0), bySite, top: top.slice(0, 15) };
}

// ─── Quiz → Tumblr: one blog per language, filled by scripts/quiz-tumblr.ts ───
const QUIZ_TUMBLR_COUNTS = { poll: 'polls', picture: 'pictures', year: 'years', fact: 'facts', daily: 'dailies' } as const;

/** The last day a quiz blog has posts for, in its own time zone, and how many are still to come (from what the scheduler recorded). */
function quizTumblrCoverage(lang: string): { last: string | null; upcoming: number } {
    const { stateFile } = tumblrBlog(lang);
    if (!fs.existsSync(stateFile)) return { last: null, upcoming: 0 };
    const times = Object.values((readJson(stateFile) as { items?: Record<string, { at: string }> }).items ?? {}).map((i) => Date.parse(i.at));
    if (!times.length) return { last: null, upcoming: 0 };
    return {
        last: new Intl.DateTimeFormat('en-CA', { timeZone: QUIZ_BLOGS[lang]!.timeZone }).format(Math.max(...times)),
        upcoming: times.filter((t) => t > Date.now()).length,
    };
}

function quizTumblrBlogs() {
    return {
        connected: Tumblr.isConnected(),
        langs: QUIZ_LANGS.map((lang) => {
            const c = QUIZ_BLOGS[lang];
            return { lang, blog: c?.blog ?? null, ...(c ? quizTumblrCoverage(lang) : {}), timeZone: c?.timeZone, from: c?.from, to: c?.to, perDay: c?.perDay };
        }),
    };
}

function quizTumblrArgs(body: Body): string[] {
    const lang = str(body.lang);
    tumblrBlog(lang || '?');
    const args = ['--lang', lang, '--next', String(intArg(body, 'days', 1, 60) ?? 7)];
    const date = str(body.date);
    if (date && !DATE_RE.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    if (date) args.push('--date', date);
    const perDay = (body.perDay ?? {}) as Body;
    for (const [kind, option] of Object.entries(QUIZ_TUMBLR_COUNTS)) {
        const n = intArg(perDay, kind, 0, kind === 'daily' ? 1 : 12);
        if (n !== null) args.push(`--${option}`, String(n));
    }
    for (const k of ['from', 'to']) {
        const t = str(body[k]);
        if (!t) continue;
        if (!TIME_RE.test(t)) throw new HttpError(400, `${k} must be HH:MM`);
        args.push(`--${k}`, t);
    }
    if (body.pick !== undefined) {
        const pick = Array.isArray(body.pick) ? body.pick.map(String) : [];
        if (!pick.length || pick.length > 250) throw new HttpError(400, 'Tick from 1 to 250 posts');
        if (pick.some((k) => !/^[\w:-]+$/.test(k))) throw new HttpError(400, 'Bad post key');
        args.push('--pick', pick.join(','));
    }
    return args;
}

/** The exact posts a run with these settings would queue; posts nothing. */
const quizTumblrPreview = (body: Body) => quizTumblrJson(body, '--json');
/** Everything a blog can still post, to tick from. */
const quizTumblrList = (body: Body) => quizTumblrJson(body, '--list');

async function quizTumblrJson(body: Body, mode: '--json' | '--list') {
    const proc = Bun.spawn([process.execPath, 'run', 'scripts/quiz-tumblr.ts', ...quizTumblrArgs(body), mode], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) throw new HttpError(400, err.trim().split('\n').at(-1) || 'Preview failed');
    return JSON.parse(out);
}

function quizTumblrRun(body: Body) {
    if (sitesSlot.proc) throw new HttpError(409, `${sitesSlot.job?.mode} is already running`);
    return startJob(sitesSlot, fileURLToPath(new URL('quiz-tumblr.ts', import.meta.url)), quizTumblrArgs(body), { mode: 'quiz:tumblr', scopes: ['quiz'] });
}

// ─── Generated media ──────────────────────────────────────────────────────────
// Folders of images/videos the social generators write (and the quiz repo's
// video maker), listed with their size so posted ones can be deleted to free
// disk space. history.json / used.json next to them (which keep items from
// being picked twice) are never touched.

const QUIZ_VIDEO_DIR = path.join(ROOT, '../elhellal-quiz/video');
/** Where make.ts writes its videos (its --out). */
const QUIZ_VIDEOS_OUT = (process.env.QUIZ_VIDEOS_DIR || path.join(os.homedir(), 'Desktop/quiz-videos')).replace(/^~/, os.homedir());

interface MediaRoot {
    key: string;
    label: string;
    /** Absolute path. */
    dir: string;
    /** Date for items whose name has none (YYYY-MM-DD by name). */
    dates?: () => Map<string, string>;
}

const MEDIA_ROOTS: MediaRoot[] = [
    { key: 'x-posts', label: 'X book / lesson images', dir: path.join(ROOT, 'x-posts') },
    { key: 'tiktok-slides', label: 'TikTok article slideshows', dir: path.join(ROOT, 'tiktok-slides') },
    { key: 'tiktok-books', label: 'TikTok book summaries', dir: path.join(ROOT, 'tiktok-slides/book-summaries') },
    { key: 'tiktok-quotes', label: 'TikTok quotes', dir: path.join(ROOT, 'tiktok-slides/quotes') },
    {
        // ../elhellal-quiz/video/make.ts — `bun run video` (Shorts: NNN-<id>/) and `--long` (YouTube: long-<date>-…/).
        key: 'quiz-videos',
        label: 'Quiz videos (YouTube / Shorts / Reels)',
        dir: QUIZ_VIDEOS_OUT,
        dates: () => {
            // Shorts folders are numbered; used.json has the day each number was made.
            const map = new Map<string, string>();
            try {
                const used = JSON.parse(fs.readFileSync(path.join(QUIZ_VIDEO_DIR, 'used.json'), 'utf-8')) as { videos?: { n: number; id: string; date: string }[] };
                for (const v of used.videos ?? []) map.set(`${String(v.n).padStart(3, '0')}-${v.id}`, v.date);
            } catch {}
            return map;
        },
    },
];
const MEDIA_ROOT_DIRS = new Set(MEDIA_ROOTS.map((r) => r.dir));
/** Bookkeeping the generators need to not repeat themselves — never listed, never deleted. */
const MEDIA_KEEP = new Set(['history.json', 'used.json', 'upload-prompt.txt', '.DS_Store']);

function dirStats(dir: string) {
    let bytes = 0;
    let files = 0;
    const kinds: Record<string, number> = {};
    const add = (file: string) => {
        bytes += fs.statSync(file).size;
        files++;
        const ext = path.extname(file).slice(1).toLowerCase();
        if (ext && ext !== 'ds_store') kinds[ext] = (kinds[ext] ?? 0) + 1;
    };
    if (!fs.statSync(dir).isDirectory()) {
        add(dir);
        return { bytes, files, kinds };
    }
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) {
            const s = dirStats(p);
            bytes += s.bytes;
            files += s.files;
            for (const [k, n] of Object.entries(s.kinds)) kinds[k] = (kinds[k] ?? 0) + n;
        } else if (e.isFile()) add(p);
    }
    return { bytes, files, kinds };
}

/** Folders and loose files directly inside a root (other roots nested in it excluded), newest name first. */
function mediaFolders(root: MediaRoot) {
    if (!fs.existsSync(root.dir)) return [];
    const todayStr = today();
    const dates = root.dates?.() ?? new Map<string, string>();
    return fs
        .readdirSync(root.dir, { withFileTypes: true })
        .filter((e) => (e.isDirectory() || e.isFile()) && !MEDIA_KEEP.has(e.name) && !MEDIA_ROOT_DIRS.has(path.join(root.dir, e.name)))
        .map((e) => {
            const date = /\d{4}-\d{2}-\d{2}/.exec(e.name)?.[0] ?? dates.get(e.name);
            return { name: e.name, file: e.isFile(), date, past: !!date && date < todayStr, ...dirStats(path.join(root.dir, e.name)) };
        })
        .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.name.localeCompare(a.name));
}

function listMedia() {
    return {
        roots: MEDIA_ROOTS.map((r) => {
            const folders = mediaFolders(r);
            const rel = path.relative(ROOT, r.dir);
            return {
                key: r.key,
                label: r.label,
                dir: rel.startsWith('..') ? r.dir.replace(os.homedir(), '~') : rel,
                exists: fs.existsSync(r.dir),
                bytes: folders.reduce((n, f) => n + f.bytes, 0),
                folders,
            };
        }),
    };
}

function deleteMedia(body: Body) {
    if (socialSlot.proc) throw new HttpError(409, 'A social job is running and may be writing these folders — wait for it to finish');
    const root = MEDIA_ROOTS.find((r) => r.key === str(body.root));
    if (!root) throw new HttpError(400, 'Unknown folder group');
    const names = ids(body.names);
    if (!names.size) throw new HttpError(400, 'Nothing selected');
    const known = new Map(mediaFolders(root).map((f) => [f.name, f]));
    const missing = [...names].filter((n) => !known.has(n));
    if (missing.length) throw new HttpError(404, `Not found (reload): ${missing.join(', ')}`);
    let bytes = 0;
    for (const name of names) {
        fs.rmSync(path.join(root.dir, name), { recursive: true, force: true });
        bytes += known.get(name)!.bytes;
    }
    return { deleted: names.size, bytes };
}

// ─── Sibling sites ────────────────────────────────────────────────────────────
// quotes / books / biographies / quiz.elhellal.com live in sibling repos next to
// this one. The Sites tab browses and edits their data files, runs their
// scripts, builds and deploys them, and commits their data — each in its own repo.

const DEV_DIR = path.dirname(ROOT);
const sitesSlot: Slot = { job: null, proc: null };

interface SiteStep {
    label: string;
    cmd: string[];
    display: string;
    /** Rewrites the site's data files: edits to that site are refused while it runs. */
    writes?: boolean;
    env?: Record<string, string>;
    /** Extra CLI args the page may pass (validated by this pattern), e.g. Goodreads slugs. */
    args?: RegExp;
    /** Working directory relative to the site (default: the site's root). */
    cwd?: string;
}
interface Site {
    title: string;
    dir: string;
    url: string;
    /** What the Sites tab edits and commits, relative to the repo. */
    data: string[];
    steps: Record<string, SiteStep>;
    /** Build/ship buttons; defaults to releaseFor (wrangler deploy + IndexNow). */
    release?: Record<string, SiteStep>;
    /** File whose presence/mtime means "built" (default dist/_worker.js). */
    builtFile?: string;
}

const siteDir = (name: string) => path.join(DEV_DIR, name);
const runScript = (label: string, script: string, extra: Partial<SiteStep> = {}): SiteStep => ({ label, cmd: [BUN, 'run', script], display: `bun run ${script}`, ...extra });
/** Pings IndexNow with the site's new pages (elhellal's scripts/indexnow.ts, which reads the live sitemaps). */
const indexNow = (url: string) => `"${BUN}" run --cwd "${ROOT}" indexnow --only ${new URL(url).host}`;
const releaseFor = (url: string): Record<string, SiteStep> => ({
    build: runScript('Build', 'build'),
    deploy: { label: 'Deploy', cmd: ['sh', '-c', `"${BUN}" x wrangler deploy && ${indexNow(url)}`], display: 'bunx wrangler deploy && bun run indexnow' },
    'build+deploy': {
        label: 'Build & deploy',
        cmd: ['sh', '-c', `"${BUN}" run build && "${BUN}" x wrangler deploy && ${indexNow(url)}`],
        display: 'bun run build && bunx wrangler deploy && bun run indexnow',
    },
});

/** releaseFor with a check (a shell line that must exit 0) between the build and the deploy. */
const guardedRelease = (url: string, check: string, checkDisplay: string): Record<string, SiteStep> => ({
    build: runScript('Build', 'build'),
    deploy: {
        label: 'Deploy',
        cmd: ['sh', '-c', `${check} && "${BUN}" x wrangler deploy && ${indexNow(url)}`],
        display: `${checkDisplay} && bunx wrangler deploy && bun run indexnow`,
    },
    'build+deploy': {
        label: 'Build & deploy',
        cmd: ['sh', '-c', `"${BUN}" run build && ${check} && "${BUN}" x wrangler deploy && ${indexNow(url)}`],
        display: `bun run build && ${checkDisplay} && bunx wrangler deploy && bun run indexnow`,
    },
});

const SITES: Record<string, Site> = {
    quotes: {
        title: 'Quotes',
        dir: siteDir('elhellal-quotes'),
        url: 'https://quotes.elhellal.com',
        data: ['src/data'],
        steps: {
            'check-data': runScript('Check data', 'check-data'),
            'sync-book-summaries': runScript('Sync book links', 'sync-book-summaries', { writes: true }),
            'sync-biographies': runScript('Sync biography links', 'sync-biographies', { writes: true }),
            // Args: Goodreads author slugs, each optionally `slug:N` (keep at most N quotes). runSite turns no args into the listed
            // authors not imported yet and adds --only to typed slugs; --all re-checks every known author (the script's own default).
            'import-quotes': runScript('Import from Goodreads', 'import-quotes', { writes: true, args: /^(--only|--all|[\w.-]+(:\d{1,4})?)$/ }),
        },
    },
    books: {
        title: 'Books',
        dir: siteDir('elhellal-books'),
        url: 'https://books.elhellal.com',
        data: ['src/data', 'src/content'],
        steps: {},
    },
    biographies: {
        title: 'Biographies',
        dir: siteDir('elhellal-biographies'),
        url: 'https://biographies.elhellal.com',
        data: ['src/data'],
        steps: {
            'check-biography': { label: 'Check biographies', cmd: [BUN, 'scripts/check-biography.ts'], display: 'bun scripts/check-biography.ts' },
            'sync-summaries': runScript('Sync book links', 'sync-summaries', { writes: true }),
        },
    },
    quiz: {
        title: 'Quiz',
        dir: siteDir('elhellal-quiz'),
        url: 'https://quiz.elhellal.com',
        // engine.ts holds the daily-set gates (BANK_Vn / DAILY_Vn) that go with each bank append.
        // public/app/packs: the iOS app's topic packs, copied from ../elhellal-quiz-ios by 'packs-publish'.
        // public/app/journey: the app's Journey paths, copied by 'journey-publish'.
        data: ['src/data', 'src/game/engine.ts', 'public/app/packs', 'public/app/journey'],
        steps: {
            // Its default quotes path predates the quotes repo split.
            'build-questions': {
                label: 'Build questions',
                cmd: [BUN, 'scripts/build-questions.mjs'],
                display: 'bun scripts/build-questions.mjs',
                writes: true,
                env: { QUOTES_JSON: path.join(siteDir('elhellal-quotes'), 'src/data/quotes.json') },
            },
            // One long video + one Short per day of a range, in one folder with an upload prompt (see quizBatches).
            'youtube-batch': {
                label: 'YouTube batch',
                cmd: [BUN, 'make.ts', '--out', QUIZ_VIDEOS_OUT, '--youtube'],
                display: 'bun run video --youtube',
                cwd: 'video',
                args: /^(\d{4}-\d{2}-\d{2}|\d{2}:\d{2}|\d{1,2}|--(long-time|short-time|long|timer|no-voice))$/,
            },
            // Local build vs live site: fails when a daily set on or before today would change.
            'check-daily': { label: 'Check daily sets', cmd: [BUN, 'scripts/check-daily.ts'], display: 'bun scripts/check-daily.ts' },
            // The iOS app (../elhellal-quiz-ios) bundles the site's data and generates its kind strings from src/i18n.ts.
            'ios-sync': { label: 'Sync app content', cmd: [BUN, 'scripts/sync-content.ts'], display: 'bun scripts/sync-content.ts (iOS)', cwd: '../elhellal-quiz-ios' },
            // The topic packs the iOS app downloads (quiz.elhellal.com/app/packs/): the pack JSON and photos that
            // ../elhellal-quiz-ios/scripts/build-packs.py wrote, into public/ for the next Build & deploy.
            'packs-publish': {
                label: 'Publish packs to the site',
                cmd: ['sh', '-c', `mkdir -p public/app/packs && rsync -a --delete "${path.join(siteDir('elhellal-quiz-ios'), 'packs/site/app/packs')}/" public/app/packs/`],
                display: 'rsync ../elhellal-quiz-ios/packs/site/app/packs/ → public/app/packs/',
                writes: true,
            },
            // The app's Journey paths (../elhellal-quiz-ios/journey, edited in Quiz → Journey): check and build them,
            // then copy them into public/ for the next Build & deploy. Installed apps download them from there.
            'journey-publish': {
                label: 'Publish the Journey to the site',
                cmd: ['sh', '-c', `"${BUN}" "${path.join(siteDir('elhellal-quiz-ios'), 'scripts/build-journey.ts')}" && mkdir -p public/app/journey && rsync -a --delete "${path.join(siteDir('elhellal-quiz-ios'), 'journey/site/app/journey')}/" public/app/journey/`],
                display: 'bun ../elhellal-quiz-ios/scripts/build-journey.ts && rsync journey/site/app/journey/ → public/app/journey/',
                writes: true,
            },
            'ios-strings': { label: 'Regenerate app kind strings', cmd: [BUN, 'scripts/gen-kind-strings.ts'], display: 'bun scripts/gen-kind-strings.ts (iOS)', cwd: '../elhellal-quiz-ios' },
            'd1-migrate': {
                label: 'Apply D1 migrations',
                cmd: [BUN, 'x', 'wrangler', 'd1', 'migrations', 'apply', 'elhellal-quiz', '--remote'],
                display: 'bunx wrangler d1 migrations apply elhellal-quiz --remote',
            },
        },
        // Every deploy first checks that no daily set players have already seen would change.
        release: guardedRelease('https://quiz.elhellal.com', `"${BUN}" scripts/check-daily.ts`, 'bun scripts/check-daily.ts'),
    },
    // Deployed by Cloudflare from GitHub: pushing main is the deploy.
    abderahmane: {
        title: 'Abderahmane',
        dir: siteDir('abderahmane'),
        url: 'https://abderahmane.elhellal.com',
        data: ['src/content'],
        steps: {},
        release: {
            build: runScript('Build', 'build'),
            push: { label: 'Push (deploys)', cmd: ['git', 'push', 'origin', 'main'], display: 'git push origin main' },
        },
        builtFile: 'dist/index.html',
    },
};

const releaseSteps = (s: Site) => s.release ?? releaseFor(s.url);

function site(name: unknown): Site & { name: string } {
    const s = SITES[str(name)];
    if (!s) throw new HttpError(400, `site must be one of ${Object.keys(SITES).join(', ')}`);
    if (!fs.existsSync(s.dir)) throw new HttpError(404, `${s.dir} not found`);
    return { ...s, name: str(name) };
}

/** Refuses edits to `name`'s data while one of its data-writing scripts runs. */
function siteWritable(name: string) {
    const mode = sitesSlot.proc ? sitesSlot.job?.mode ?? '' : '';
    const [busy, step] = mode.split(':');
    if (busy === name && (SITES[name]!.steps[step!]?.writes || step === 'build' || step === 'build+deploy' || step!.startsWith('ai-'))) {
        throw new HttpError(409, `${SITES[name]!.title}: ${step} is running — edit when it has finished`);
    }
}

function runSite(body: Body) {
    if (sitesSlot.proc) throw new HttpError(409, `${sitesSlot.job?.mode} is already running`);
    const s = site(body.site);
    const stepName = str(body.step);
    const step = s.steps[stepName] ?? releaseSteps(s)[stepName];
    if (!step) throw new HttpError(400, `Unknown step ${stepName}`);
    if (stepName === 'deploy' && !fs.existsSync(path.join(s.dir, s.builtFile ?? 'dist/_worker.js'))) throw new HttpError(400, 'No build in dist/ — build first');
    if (stepName === 'push' && gitIn(s.dir, 'branch', '--show-current').out.trim() !== 'main') throw new HttpError(409, `${s.title} is not on main`);
    let args = splitList(body.args);
    if (args.length && !step.args) throw new HttpError(400, `${stepName} takes no arguments`);
    const bad = args.find((a) => !step.args!.test(a));
    if (bad) throw new HttpError(400, `Invalid argument ${bad}`);
    if (s.name === 'quotes' && stepName === 'import-quotes') {
        const all = args.includes('--all');
        args = args.filter((a) => a !== '--all');
        if (!all && !args.length) {
            args = pendingQuoteImportArgs();
            if (!args.length) throw new HttpError(400, 'Every listed Goodreads author is already imported — scan for more in “Famous Goodreads authors”, or pass --all to re-check known authors');
        } else if (!all && !args.includes('--only')) args.unshift('--only');
    }
    return startCommand(sitesSlot, [...step.cmd, ...args], [step.display, ...args].join(' '), { mode: `${s.name}:${stepName}`, scopes: [s.name] }, path.join(s.dir, step.cwd ?? ''), step.env);
}

function sitesJob(params: URLSearchParams) {
    return { job: sitesSlot.job ? publicJob(sitesSlot.job, Number(params.get('from')) || 0) : null };
}

function gitIn(dir: string, ...args: string[]) {
    const res = Bun.spawnSync(['git', ...args], { cwd: dir });
    return { ok: res.exitCode === 0, out: res.stdout.toString(), err: res.stderr.toString() };
}

/** Changed data files. -z keeps Arabic file names unescaped; a rename is followed by its old path. */
function siteChanges(s: Site) {
    const parts = gitIn(s.dir, 'status', '--porcelain', '-z', '--untracked-files=all', '--', ...s.data).out.split('\0');
    const files: { status: string; path: string; paths: string[] }[] = [];
    for (let i = 0; i < parts.length; i++) {
        const entry = parts[i]!;
        if (!entry) continue;
        const status = entry.slice(0, 2);
        const paths = [entry.slice(3)];
        if (/[RC]/.test(status)) paths.unshift(parts[++i]!);
        files.push({ status, path: paths.join(' → '), paths });
    }
    return files;
}

// JSON data files, cached by mtime and written back in the style they were read in
// (2-space, one row per line, or minified) so diffs stay small.
type JsonStyle = 'two' | 'rows' | 'min';
const jsonCache = new Map<string, { mtime: number; data: any; style: JsonStyle; newline: boolean }>();

function readJson<T = any>(file: string): T {
    const mtime = fs.statSync(file).mtimeMs;
    const hit = jsonCache.get(file);
    if (hit?.mtime === mtime) return hit.data as T;
    const text = fs.readFileSync(file, 'utf-8');
    const style: JsonStyle = text.startsWith('[\n[') ? 'rows' : /^[[{]\n {2}\S/.test(text) ? 'two' : 'min';
    const data = JSON.parse(text);
    jsonCache.set(file, { mtime, data, style, newline: text.endsWith('\n') });
    return data as T;
}

function writeJson(file: string, data: unknown) {
    const hit = jsonCache.get(file);
    const style = hit?.style ?? 'two';
    const text =
        style === 'rows' ? `[\n${(data as unknown[]).map((r) => JSON.stringify(r)).join(',\n')}\n]` : style === 'min' ? JSON.stringify(data) : JSON.stringify(data, null, 2);
    fs.writeFileSync(file, text + (hit?.newline ?? true ? '\n' : ''));
    jsonCache.set(file, { mtime: fs.statSync(file).mtimeMs, data, style, newline: hit?.newline ?? true });
}

const QUOTES_JSON = path.join(SITES.quotes!.dir, 'src/data/quotes.json');
const BOOKS_JSON = path.join(SITES.books!.dir, 'src/data/books.json');
const SUMMARIES_DIR = path.join(SITES.books!.dir, 'src/content/summaries');
const BIOS_JSON = path.join(SITES.biographies!.dir, 'src/data/authors.json');
const QUIZ_DATA = path.join(SITES.quiz!.dir, 'src/data');
/** Translations of the Arabic bank (src/data/<lang>.json). */
const QUIZ_LANG_FILES = QUIZ_LANGS.filter((l) => l !== 'ar' && fs.existsSync(path.join(QUIZ_DATA, `${l}.json`)));

interface QuoteItem { id: string; text: string; likes?: number; [k: string]: unknown }
interface QuoteBook { slug: string; title: string; cover?: string; quotes: QuoteItem[]; [k: string]: unknown }
interface QuoteAuthor { slug: string; name: string; image?: string; quotes: QuoteItem[]; books: QuoteBook[]; [k: string]: unknown }

const quoteAuthors = () => readJson<{ authors: QuoteAuthor[] }>(QUOTES_JSON).authors;
const quoteCount = (a: QuoteAuthor) => a.quotes.length + a.books.reduce((n, b) => n + b.quotes.length, 0);

function siteCounts(name: string): Record<string, number> {
    const has = (f: string) => fs.existsSync(f);
    switch (name) {
        case 'quotes': {
            if (!has(QUOTES_JSON)) return {};
            const authors = quoteAuthors();
            return { authors: authors.length, books: authors.reduce((n, a) => n + a.books.length, 0), quotes: authors.reduce((n, a) => n + quoteCount(a), 0) };
        }
        case 'books': {
            if (!has(BOOKS_JSON)) return {};
            const books = readJson<{ slug: string }[]>(BOOKS_JSON);
            return { books: books.length, 'without a long summary': books.filter((b) => !has(path.join(SUMMARIES_DIR, `${b.slug}.md`))).length };
        }
        case 'biographies':
            return has(BIOS_JSON) ? { authors: readJson<unknown[]>(BIOS_JSON).length } : {};
        case 'abderahmane': {
            const count = (dir: string) => {
                const d = path.join(BLOG_DIR, 'src/content', dir);
                return has(d) ? fs.readdirSync(d).filter((f) => /\.mdx?$/.test(f)).length : 0;
            };
            return { articles: count('article'), books: count('books'), taammulat: count('taammulat') };
        }
        case 'quiz': {
            const bank = readJson<unknown[]>(path.join(QUIZ_DATA, 'bank.json'));
            const counts: Record<string, number> = { 'bank questions': bank.filter(Boolean).length };
            for (const l of QUIZ_LANG_FILES) counts[`${l} translated`] = readJson<{ bank: unknown[] }>(path.join(QUIZ_DATA, `${l}.json`)).bank.filter(Boolean).length;
            counts.pictures = readJson<unknown[]>(path.join(QUIZ_DATA, 'pictures.json')).length;
            return counts;
        }
    }
    return {};
}

function sitesOverview() {
    return Object.entries(SITES).map(([name, s]) => {
        if (!fs.existsSync(s.dir)) return { name, title: s.title, missing: true, dir: s.dir };
        const upstream = gitIn(s.dir, 'rev-list', '--left-right', '--count', '@{u}...HEAD');
        const [behind, ahead] = upstream.ok ? upstream.out.trim().split(/\s+/).map(Number) : [null, null];
        const files = siteChanges(s);
        let counts: Record<string, number> = {};
        let error = '';
        try {
            counts = siteCounts(name);
        } catch (err) {
            error = String(err);
        }
        return {
            name,
            title: s.title,
            url: s.url,
            dir: s.dir,
            data: s.data,
            steps: Object.entries(s.steps).map(([key, st]) => ({ key, label: st.label, args: !!st.args })),
            release: Object.entries(releaseSteps(s)).map(([key, st]) => ({ key, label: st.label, display: st.display })),
            counts,
            error,
            git: {
                branch: gitIn(s.dir, 'rev-parse', '--abbrev-ref', 'HEAD').out.trim(),
                last: gitIn(s.dir, 'log', '-1', '--format=%h %s (%cr)').out.trim(),
                ahead,
                behind,
                files: files.slice(0, 200),
                totalFiles: files.length,
                shortstat: gitIn(s.dir, 'diff', 'HEAD', '--shortstat', '--', ...s.data).out.trim(),
                otherChanges: gitIn(s.dir, 'status', '--porcelain').out.split('\n').filter(Boolean).length - files.length,
            },
            built: (() => {
                const f = path.join(s.dir, s.builtFile ?? 'dist/_worker.js');
                return fs.existsSync(f) ? fs.statSync(f).mtimeMs : null;
            })(),
        };
    });
}

function commitSite(body: Body) {
    const s = site(body.site);
    const message = str(body.message).trim();
    if (!message) throw new HttpError(400, 'Write a commit message');
    siteWritable(s.name);
    const files = siteChanges(s);
    if (!files.length) throw new HttpError(400, 'No data changes to commit');
    const add = gitIn(s.dir, 'add', '-A', '--', ...s.data);
    if (!add.ok) throw new HttpError(500, add.err);
    const paths = [...new Set(siteChanges(s).flatMap((f) => f.paths))];
    const commit = gitIn(s.dir, 'commit', '-m', message, '--', ...paths);
    if (!commit.ok) throw new HttpError(500, commit.err || commit.out);
    return { ok: true, output: commit.out.trim() };
}

// Quotes: quotes.json is author > (quotes | books > quotes); ids are unique across the file.

function findQuote(authors: QuoteAuthor[], id: string) {
    for (const author of authors) {
        let i = author.quotes.findIndex((q) => q.id === id);
        if (i > -1) return { author, book: null, list: author.quotes, i };
        for (const book of author.books) {
            i = book.quotes.findIndex((q) => q.id === id);
            if (i > -1) return { author, book, list: book.quotes, i };
        }
    }
    return null;
}

function listQuotes(params: URLSearchParams) {
    const authors = quoteAuthors();
    const q = (params.get('q') ?? '').trim().toLowerCase();
    const authorSlug = params.get('author') ?? '';
    const bookSlug = params.get('book') ?? '';
    const sort = params.get('sort') ?? 'likes';
    const items: { id: string; text: string; likes: number; author: string; authorName: string; book: string | null; bookTitle: string | null }[] = [];
    for (const a of authors) {
        if (authorSlug && a.slug !== authorSlug) continue;
        const add = (list: QuoteItem[], b: QuoteBook | null) => {
            if (bookSlug && b?.slug !== bookSlug) return;
            for (const x of list) {
                if (q && !x.text.toLowerCase().includes(q) && !x.id.includes(q)) continue;
                items.push({ id: x.id, text: x.text, likes: x.likes ?? 0, author: a.slug, authorName: a.name, book: b?.slug ?? null, bookTitle: b?.title ?? null });
            }
        };
        add(a.quotes, null);
        a.books.forEach((b) => add(b.quotes, b));
    }
    if (sort === 'likes') items.sort((x, y) => y.likes - x.likes);
    else if (sort === 'shortest') items.sort((x, y) => x.text.length - y.text.length);
    else if (sort === 'longest') items.sort((x, y) => y.text.length - x.text.length);
    const page = Math.max(1, Number(params.get('page')) || 1);
    const author = authors.find((a) => a.slug === authorSlug);
    return {
        total: items.length,
        page,
        pages: Math.max(1, Math.ceil(items.length / PAGE_SIZE)),
        items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
        authors: authors.map((a) => ({ slug: a.slug, name: a.name, count: quoteCount(a) })).sort((x, y) => y.count - x.count),
        books: author ? author.books.map((b) => ({ slug: b.slug, title: b.title, count: b.quotes.length })) : [],
    };
}

// Goodreads' popular quotes (/quotes, /quotes/tag/<tag>, or a set of Arabic tags) grouped by author, to pick
// who to import and how many of their quotes. Pages are cached for the session; each new page waits a bit (be polite).
// A scan adds what it finds to a saved list (.goodreads-discovery/authors.json), which is what the card shows.
const GR_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
// Goodreads serves up to 100 pages. A manual scan is usually a few pages; the card's auto-fill (when the list
// has no one left to import) steps up a page at a time until it has 100 new authors, so these are only ceilings.
const GR_MAX_PAGES = 100;
const GR_ARABIC_MAX_PAGES = 100; // per tag; most tags run out after a few pages (exhausted tags stop early)
/** Pages one scan call may fetch (the rest are cached); the client calls again while `more` is set. */
const GR_FETCH_BUDGET = 120;
/** Cached pages are re-read from Goodreads after this long (popular lists drift). */
const GR_PAGE_TTL_DAYS = 30;
/** Goodreads tags Arabic quotes collect under; Arabic mode reads page N of each, plus every Arabic tag scans find on quotes. */
const GR_ARABIC_TAGS = ['arabic', 'اقتباسات', 'حب', 'الحب', 'الحياة', 'حياة', 'حكمة', 'الحكمة', 'أدب', 'الأدب', 'شعر', 'الوطن', 'الحرية', 'الموت', 'الله', 'الإنسان', 'السعادة', 'الأمل', 'الحزن', 'فلسفة'];
interface GrPageAuthor { quote: string; slug: string; name: string; image?: string | undefined; likes: number; arabic: boolean; tags?: string[] | undefined }
const grPages = new Map<string, GrPageAuthor[]>();
// Pages are also kept on disk (one file per tag) so an admin restart doesn't re-read hundreds of tag pages.
const GR_PAGES_DIR = path.join(ROOT, '.goodreads-discovery', 'pages');
const GR_TAGS_PATH = path.join(ROOT, '.goodreads-discovery', 'arabic-tags.json');
type GrPageFile = Record<string, { at: string; rows: GrPageAuthor[] }>;
const grPageFiles = new Map<string, GrPageFile>();
const grPageFilePath = (tag: string) => path.join(GR_PAGES_DIR, `${encodeURIComponent(tag || '_popular')}.json`);
function grPageFile(tag: string): GrPageFile {
    let f = grPageFiles.get(tag);
    if (!f) {
        try { f = JSON.parse(fs.readFileSync(grPageFilePath(tag), 'utf-8')) as GrPageFile; } catch { f = {}; }
        const cutoff = Date.now() - GR_PAGE_TTL_DAYS * 86_400_000;
        for (const [p, e] of Object.entries(f)) if (Date.parse(e.at) < cutoff) delete f[p];
        grPageFiles.set(tag, f);
        for (const [p, e] of Object.entries(f)) grPages.set(`${tag}|${p}`, e.rows);
    }
    return f;
}
function grRemember(tag: string, page: number, rows: GrPageAuthor[]) {
    grPages.set(`${tag}|${page}`, rows);
    const f = grPageFile(tag);
    f[page] = { at: new Date().toISOString(), rows };
    fs.mkdirSync(GR_PAGES_DIR, { recursive: true });
    fs.writeFileSync(grPageFilePath(tag), JSON.stringify(f));
}
/** Arabic tags found on quotes during earlier scans. */
function discoveredArabicTags(): string[] {
    try { return JSON.parse(fs.readFileSync(GR_TAGS_PATH, 'utf-8')) as string[]; } catch { return []; }
}
const arabicScanTags = () => [...new Set([...GR_ARABIC_TAGS, ...discoveredArabicTags()])];
/** The cached page, if any (undefined = not read yet). */
function cachedGoodreadsPage(tag: string, page: number): GrPageAuthor[] | undefined {
    grPageFile(tag);
    return grPages.get(`${tag}|${page}`);
}
const isArabic = (s: string) => (s.match(/[؀-ۿ]/g) ?? []).length > (s.match(/[a-zA-Z]/g) ?? []).length;
// Same folding as foldAuthorName in elhellal-quotes/scripts/lib/goodreads.ts ("الطيب صالح" = "طيب صالح").
const foldName = (s: string) => s.replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[\s,،.\-_]+/g, ' ').trim().toLowerCase()
    .split(' ').map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w)).join(' ');

/** A Goodreads page's HTML ('' for a 404), retried on timeouts, 429 and 5xx; null when it still fails. */
async function fetchGoodreads(url: string): Promise<string | null> {
    for (let attempt = 1; attempt <= 3; attempt++) {
        try {
            const res = await fetch(url, { headers: { 'User-Agent': GR_UA }, signal: AbortSignal.timeout(20_000) });
            if (res.ok) return await res.text();
            if (res.status === 404) return '';
            if (res.status !== 429 && res.status < 500) return null;
        } catch {
            // timeout / network error: retry
        }
        await new Promise((r) => setTimeout(r, attempt * 2000));
    }
    return null;
}

/** One page's quotes; null when Goodreads didn't answer (not cached, so the next scan retries it). */
async function goodreadsPage(tag: string, page: number): Promise<GrPageAuthor[] | null> {
    const hit = cachedGoodreadsPage(tag, page);
    if (hit) return hit;
    const url = `https://www.goodreads.com/quotes${tag ? `/tag/${encodeURIComponent(tag)}` : ''}?page=${page}`;
    const html = await fetchGoodreads(url);
    if (html === null) return null;
    const { parse } = await import('node-html-parser');
    const root = parse(html);
    const rows: GrPageAuthor[] = [];
    for (const block of root.querySelectorAll('.quoteDetails')) {
        // Only quotes whose avatar links to an author page name a Goodreads author (some carry a quote image).
        const href = block.querySelector('a.quoteAvatar')?.getAttribute('href') ?? '';
        const slug = href.match(/\/author\/show\/([^/?#]+)/)?.[1];
        if (!slug) continue;
        const img = block.querySelector('a.quoteAvatar img');
        const name = block.querySelector('.authorOrTitle')?.text.trim().replace(/,$/, '') || img?.getAttribute('alt')?.trim() || slug;
        const likesLink = block.querySelector('.quoteFooter a.smallText');
        const likes = Number((likesLink?.text ?? '').replace(/\D/g, '')) || 0;
        const quote = likesLink?.getAttribute('href')?.match(/\/quotes\/(\d+)/)?.[1] ?? `${slug}:${likes}`;
        const text = block.querySelector('.quoteText')?.childNodes.filter((n) => n.nodeType === 3).map((n) => n.rawText).join(' ') ?? '';
        // The quote's own Arabic tags: where to look next for Arabic authors.
        const tags = block.querySelectorAll('.quoteFooter .greyText a').map((a) => a.text.trim()).filter((t) => t && isArabic(t));
        rows.push({ quote, slug, name, image: img?.getAttribute('src') ?? undefined, likes, arabic: isArabic(text), tags: tags.length ? tags : undefined });
    }
    // Past the last page Goodreads repeats it, so an exhausted tag is remembered as empty.
    const prev = page > 1 ? grPages.get(`${tag}|${page - 1}`) : undefined;
    const repeat = prev?.length && rows.length && rows[0]!.slug === prev[0]!.slug && rows.length === prev.length && rows.every((r, i) => r.likes === prev[i]!.likes);
    grRemember(tag, page, repeat ? [] : rows);
    // No "next" link: this is the tag's last page.
    if (!repeat && html && !root.querySelector('a.next_page')) grRemember(tag, page + 1, []);
    await new Promise((r) => setTimeout(r, 800));
    return grPages.get(`${tag}|${page}`)!;
}

// Scanned authors are kept in a list (like the Substack import list) instead of being scraped
// every time the card opens: a scan merges what it finds, the card reads the list, and a plain
// "Import from Goodreads" run imports only the listed authors not on the site yet.
const GR_LIST_DIR = path.join(ROOT, '.goodreads-discovery');
const GR_LIST_PATH = path.join(GR_LIST_DIR, 'authors.json');
const GR_DEFAULT_WANT = 50;

interface GrListed {
    slug: string;
    name: string;
    image?: string | undefined;
    likes: number;
    popular: number;
    arabicQuotes: number;
    arabicName: boolean;
    /** Other Goodreads profiles of the same person, imported together. */
    aliases: string[];
    /** Where scans found them: popular, arabic, tag:<tag>. */
    sources: string[];
    added_at: string;
    seen_at: string;
    /** How many quotes to import (default GR_DEFAULT_WANT). */
    want?: number | undefined;
    /** Hidden from the list, and never re-added by a scan. */
    dismissed?: boolean | undefined;
}

function loadGrList(): GrListed[] {
    try {
        return JSON.parse(fs.readFileSync(GR_LIST_PATH, 'utf-8')) as GrListed[];
    } catch {
        return [];
    }
}

function saveGrList(list: GrListed[]) {
    fs.mkdirSync(GR_LIST_DIR, { recursive: true });
    fs.writeFileSync(GR_LIST_PATH, JSON.stringify(list, null, 2) + '\n');
}

/** Finds the quotes.json author a Goodreads row is: by profile slug (or alias), else by Arabic name. */
function quoteAuthorMatcher() {
    const mine = fs.existsSync(QUOTES_JSON) ? quoteAuthors() : [];
    const bySlug = new Map<string, QuoteAuthor>();
    for (const a of mine) for (const g of [a.goodreadsSlug, ...((a.goodreadsAliases as string[] | undefined) ?? [])]) if (g) bySlug.set(g as string, a);
    // Arabic names are kept verbatim on import, so an author added some other way (or under another profile) still matches by name.
    const byName = new Map(mine.map((a) => [foldName(a.name), a]));
    return (a: { slug: string; aliases?: string[]; name: string; arabicName: boolean }) =>
        [a.slug, ...(a.aliases ?? [])].map((s) => bySlug.get(s)).find(Boolean) ?? (a.arabicName ? byName.get(foldName(a.name)) : undefined);
}

/** Reads Goodreads' popular quotes (/quotes, a tag, or the Arabic tags) and merges their authors into the list. */
async function scanGoodreads(body: Body) {
    const arabic = body.source === 'arabic';
    const tag = arabic ? '' : str(body.tag).trim().toLowerCase().replace(/\s+/g, '-');
    if (tag && !/^[\p{L}\p{N}_-]+$/u.test(tag)) throw new HttpError(400, 'Tag must be letters, digits and dashes');
    const maxPages = arabic ? GR_ARABIC_MAX_PAGES : GR_MAX_PAGES;
    const pages = Math.min(maxPages, Math.max(1, Number(body.pages) || (arabic ? 1 : 3)));
    const tags = arabic ? arabicScanTags() : [tag];
    const known = new Set(tags);
    const found = new Set<string>();
    const byslug = new Map<string, Omit<GrPageAuthor, 'quote' | 'arabic' | 'tags'> & { popular: number; arabicQuotes: number }>();
    const seen = new Set<string>();
    let failed = 0;
    let fetched = 0;
    let budgetHit = false;
    let deeper = false; // some tag has pages past `pages`
    for (const t of tags) {
        for (let p = 1; p <= pages; p++) {
            // Out of fetches for this call: cached pages still count, the rest waits for the next call.
            if (cachedGoodreadsPage(t, p) === undefined) {
                if (fetched >= GR_FETCH_BUDGET) { budgetHit = true; break; }
                fetched++;
            }
            const rows = await goodreadsPage(t, p);
            // A page Goodreads didn't serve: skip the rest of this tag for now (a later scan retries it).
            if (rows === null) { failed++; break; }
            if (!rows.length) break;
            if (p === pages && cachedGoodreadsPage(t, p + 1)?.length !== 0) deeper = true;
            for (const r of rows) {
                for (const x of r.tags ?? []) if (!known.has(x)) found.add(x);
                // Arabic tags list the same quote under several tags: count it once.
                if (seen.has(r.quote)) continue;
                seen.add(r.quote);
                const a = byslug.get(r.slug) ?? { slug: r.slug, name: r.name, image: r.image, likes: 0, popular: 0, arabicQuotes: 0 };
                a.likes += r.likes;
                a.popular++;
                if (r.arabic) a.arabicQuotes++;
                byslug.set(r.slug, a);
            }
        }
    }
    // New Arabic tags join the Arabic scan from the next call on.
    const newTags = [...found].filter((t) => !arabicScanTags().includes(t));
    if (newTags.length) {
        fs.mkdirSync(path.dirname(GR_TAGS_PATH), { recursive: true });
        fs.writeFileSync(GR_TAGS_PATH, JSON.stringify([...discoveredArabicTags(), ...newTags], null, 2) + '\n');
    }
    const match = quoteAuthorMatcher();
    let authors = [...byslug.values()].map((a) => ({ ...a, arabicName: isArabic(a.name) }));
    // An Arabic author: an Arabic name, or mostly Arabic quotes (Latin-spelled names like "Khaled Ibrahim").
    if (arabic) authors = authors.filter((a) => a.arabicName || a.arabicQuotes * 2 >= a.popular);
    // Goodreads often has two profiles for one person ("5835922.Naguib_Mahfouz" and "4273240._", both named نجيب محفوظ):
    // one row per person, importing every profile (the importer merges them into one author).
    const people = new Map<string, (typeof authors)[number] & { aliases: string[] }>();
    for (const a of authors.sort((x, y) => y.likes - x.likes)) {
        const m = match({ ...a, aliases: [] });
        const key = m ? `have:${m.slug}` : a.arabicName ? `name:${foldName(a.name)}` : `slug:${a.slug}`;
        const p = people.get(key);
        if (!p) { people.set(key, { ...a, aliases: [] }); continue; }
        p.aliases.push(a.slug);
        p.likes += a.likes;
        p.popular += a.popular;
        p.arabicQuotes += a.arabicQuotes;
        if (!p.image && a.image) p.image = a.image;
    }

    const source = arabic ? 'arabic' : tag ? `tag:${tag}` : 'popular';
    const list = loadGrList();
    const index = new Map<string, GrListed>();
    for (const e of list) for (const s of [e.slug, ...e.aliases]) index.set(s, e);
    const byName = new Map(list.filter((e) => e.arabicName).map((e) => [foldName(e.name), e]));
    let added = 0;
    let updated = 0;
    for (const p of people.values()) {
        // Authors already on the quotes site are imported: not listed.
        if (match(p)) continue;
        const e = [p.slug, ...p.aliases].map((s) => index.get(s)).find(Boolean) ?? (p.arabicName ? byName.get(foldName(p.name)) : undefined);
        if (e) {
            for (const s of [p.slug, ...p.aliases]) if (s !== e.slug && !e.aliases.includes(s)) { e.aliases.push(s); index.set(s, e); }
            e.image ||= p.image;
            e.likes = Math.max(e.likes, p.likes);
            e.popular = Math.max(e.popular, p.popular);
            e.arabicQuotes = Math.max(e.arabicQuotes, p.arabicQuotes);
            if (!e.sources.includes(source)) e.sources.push(source);
            e.seen_at = today();
            updated++;
        } else {
            const n: GrListed = { slug: p.slug, name: p.name, image: p.image, likes: p.likes, popular: p.popular, arabicQuotes: p.arabicQuotes, arabicName: p.arabicName,
                aliases: p.aliases, sources: [source], added_at: today(), seen_at: today() };
            list.push(n);
            for (const s of [n.slug, ...n.aliases]) index.set(s, n);
            if (n.arabicName) byName.set(foldName(n.name), n);
            added++;
        }
    }
    saveGrList(list);
    if (failed && !people.size) throw new HttpError(502, `Goodreads didn't answer (${failed} page(s) failed) — try again in a minute`);
    // more: calling again finds something new (unread pages at this depth, or new tags to read); deeper: a bigger `pages` would.
    const more = budgetHit || (arabic && newTags.length > 0);
    return { source, pages, maxPages, tags: arabic ? tags : undefined, newTags: newTags.length, found: people.size, added, updated, failed, more, deeper, fetched };
}

/** The listed authors, each with what the site already has of them. */
function goodreadsAuthors(params: URLSearchParams) {
    const match = quoteAuthorMatcher();
    const withDismissed = params.get('dismissed') === '1';
    // Drop listed authors who have quotes on the site now (imported since they were listed).
    const listed = loadGrList();
    const all = listed.filter((e) => !match(e));
    if (all.length !== listed.length) saveGrList(all);
    const authors = all
        .filter((e) => withDismissed || !e.dismissed)
        .map((e) => {
            const m = match(e);
            return { ...e, want: e.want ?? null, have: m ? quoteCount(m) : null, haveName: m?.name ?? null, limit: (m?.goodreadsLimit as number | undefined) ?? null };
        })
        .sort((x, y) => y.likes - x.likes);
    return { authors, dismissed: all.filter((e) => e.dismissed).length, defaultWant: GR_DEFAULT_WANT, maxPages: { popular: GR_MAX_PAGES, arabic: GR_ARABIC_MAX_PAGES, tag: GR_MAX_PAGES } };
}

/** Sets how many quotes to import and/or (un)dismisses listed authors. */
function setGoodreadsAuthors(body: Body) {
    const slugs = ids(body.slugs);
    if (!slugs.size) throw new HttpError(400, 'No authors given');
    const want = body.want == null ? undefined : Number(body.want);
    if (want !== undefined && (!Number.isInteger(want) || want < 1 || want > 9999)) throw new HttpError(400, 'Quotes must be 1–9999');
    const list = loadGrList();
    let changed = 0;
    for (const e of list) {
        if (!slugs.has(e.slug)) continue;
        if (want !== undefined) e.want = want;
        if (typeof body.dismissed === 'boolean') e.dismissed = body.dismissed || undefined;
        changed++;
    }
    saveGrList(list);
    return { changed };
}

/** `--only slug:N …` for every listed author not on the site yet (all of a person's profiles). */
function pendingQuoteImportArgs(): string[] {
    const match = quoteAuthorMatcher();
    const pending = loadGrList().filter((e) => !e.dismissed && !match(e));
    if (!pending.length) return [];
    return ['--only', ...pending.flatMap((e) => [e.slug, ...e.aliases].map((s) => `${s}:${e.want ?? GR_DEFAULT_WANT}`))];
}

function editQuote(body: Body) {
    siteWritable('quotes');
    const text = str(body.text).trim();
    if (text.length < 4 || text.length > 500) throw new HttpError(400, 'Quote must be 4–500 characters (check-data rule)');
    const data = readJson<{ authors: QuoteAuthor[] }>(QUOTES_JSON);
    const hit = findQuote(data.authors, str(body.id));
    if (!hit) throw new HttpError(404, 'Quote not found');
    hit.list[hit.i]!.text = text;
    writeJson(QUOTES_JSON, data);
    return { ok: true };
}

function removeQuotes(body: Body) {
    siteWritable('quotes');
    const wanted = ids(body.ids);
    if (!wanted.size) throw new HttpError(400, 'No quotes given');
    const data = readJson<{ authors: QuoteAuthor[] }>(QUOTES_JSON);
    let removed = 0;
    const drop = (list: QuoteItem[]) => {
        const kept = list.filter((q) => !wanted.has(q.id));
        removed += list.length - kept.length;
        return kept;
    };
    for (const a of data.authors) {
        a.quotes = drop(a.quotes);
        for (const b of a.books) b.quotes = drop(b.quotes);
    }
    if (removed) writeJson(QUOTES_JSON, data);
    return { removed };
}

function removeQuoteAuthor(body: Body) {
    siteWritable('quotes');
    const slug = str(body.slug);
    if (str(body.confirm) !== slug) throw new HttpError(400, 'Removal not confirmed');
    const data = readJson<{ authors: QuoteAuthor[] }>(QUOTES_JSON);
    const i = data.authors.findIndex((a) => a.slug === slug);
    if (i < 0) throw new HttpError(404, 'Author not found');
    const [author] = data.authors.splice(i, 1);
    writeJson(QUOTES_JSON, data);
    return { removed: quoteCount(author!) };
}

// Books and biographies: arrays of entries keyed by slug, edited as whole JSON objects.

interface Collection {
    site: string;
    file: string;
    required: string[];
    stringLists?: string[];
    /** Optional markdown body per entry: <dir>/<slug>.md. */
    markdownDir?: string;
}
const COLLECTIONS: Record<string, Collection> = {
    books: { site: 'books', file: BOOKS_JSON, required: ['slug', 'title', 'author', 'authorSlug', 'summary'], stringLists: ['keyIdeas'], markdownDir: SUMMARIES_DIR },
    biographies: { site: 'biographies', file: BIOS_JSON, required: ['slug', 'name', 'summary'], stringLists: ['roles'] },
};

function collection(name: unknown) {
    const c = COLLECTIONS[str(name)];
    if (!c) throw new HttpError(400, `collection must be one of ${Object.keys(COLLECTIONS).join(', ')}`);
    return c;
}

const markdownPath = (c: Collection, slug: string) => path.join(c.markdownDir!, `${slug}.md`);

function listCollection(params: URLSearchParams) {
    const c = collection(params.get('coll'));
    const entries = readJson<Record<string, unknown>[]>(c.file);
    return {
        items: entries.map((entry) => {
            const slug = String(entry.slug);
            const md = c.markdownDir && fs.existsSync(markdownPath(c, slug)) ? fs.statSync(markdownPath(c, slug)).size : null;
            return { entry, markdown: c.markdownDir ? md : undefined };
        }),
    };
}

function saveEntry(body: Body) {
    const c = collection(body.coll);
    siteWritable(c.site);
    const original = str(body.slug);
    const entry = body.entry;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new HttpError(400, 'Entry must be a JSON object');
    const e = entry as Record<string, unknown>;
    const missing = c.required.filter((k) => typeof e[k] !== 'string' || !(e[k] as string).trim());
    if (missing.length) throw new HttpError(400, `Missing ${missing.join(', ')}`);
    for (const k of c.stringLists ?? []) {
        if (e[k] !== undefined && !(Array.isArray(e[k]) && (e[k] as unknown[]).every((x) => typeof x === 'string'))) throw new HttpError(400, `${k} must be a list of strings`);
    }
    const slug = e.slug as string;
    if (/[/\\]|^\.|\s/.test(slug)) throw new HttpError(400, 'Slug cannot contain spaces, slashes or start with a dot');
    const entries = readJson<Record<string, unknown>[]>(c.file);
    const at = original ? entries.findIndex((x) => x.slug === original) : -1;
    if (original && at < 0) throw new HttpError(404, `${original} not found`);
    if (slug !== original && entries.some((x) => x.slug === slug)) throw new HttpError(409, `${slug} already exists`);
    if (at > -1) entries[at] = e;
    else entries.push(e);
    if (c.markdownDir && original && slug !== original && fs.existsSync(markdownPath(c, original))) fs.renameSync(markdownPath(c, original), markdownPath(c, slug));
    writeJson(c.file, entries);
    return { ok: true, created: at < 0 };
}

function removeEntry(body: Body) {
    const c = collection(body.coll);
    siteWritable(c.site);
    const slug = str(body.slug);
    if (str(body.confirm) !== slug) throw new HttpError(400, 'Removal not confirmed');
    const entries = readJson<Record<string, unknown>[]>(c.file);
    const at = entries.findIndex((x) => x.slug === slug);
    if (at < 0) throw new HttpError(404, `${slug} not found`);
    entries.splice(at, 1);
    writeJson(c.file, entries);
    const md = c.markdownDir ? markdownPath(c, slug) : null;
    if (md && fs.existsSync(md)) fs.rmSync(md);
    return { ok: true };
}

function readMarkdown(params: URLSearchParams) {
    const c = collection(params.get('coll'));
    if (!c.markdownDir) throw new HttpError(400, 'This collection has no markdown');
    const slug = params.get('slug') ?? '';
    if (!readJson<Record<string, unknown>[]>(c.file).some((x) => x.slug === slug)) throw new HttpError(404, `${slug} not found`);
    const file = markdownPath(c, slug);
    return { text: fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null };
}

function saveMarkdown(body: Body) {
    const c = collection(body.coll);
    if (!c.markdownDir) throw new HttpError(400, 'This collection has no markdown');
    siteWritable(c.site);
    const slug = str(body.slug);
    if (!readJson<Record<string, unknown>[]>(c.file).some((x) => x.slug === slug)) throw new HttpError(404, `${slug} not found`);
    const text = str(body.text);
    const file = markdownPath(c, slug);
    if (!text.trim()) {
        if (fs.existsSync(file)) fs.rmSync(file);
        return { ok: true, deleted: true };
    }
    fs.writeFileSync(file, text.endsWith('\n') ? text : text + '\n');
    return { ok: true };
}

// Quiz bank: rows are [category, question, answer, [3 wrong]]; en/es translate them index by
// index as [question, answer, [3 wrong]] or null. Question ids are the row index (b<i>, t<i>),
// so rows are edited in place, never removed or reordered.

type BankRow = [string, string, string, string[]];
type TRow = [string, string, string[]] | null;
const QUIZ_CATS = ['geo', 'sci', 'hist', 'gen', 'lit', 'lang'];
const quizFile = (name: string) => path.join(QUIZ_DATA, `${name}.json`);

function listBank(params: URLSearchParams) {
    const bank = readJson<(BankRow | null)[]>(quizFile('bank'));
    const tr = Object.fromEntries(QUIZ_LANG_FILES.map((l) => [l, readJson<{ bank: TRow[] }>(quizFile(l)).bank]));
    const q = (params.get('q') ?? '').trim().toLowerCase();
    const cat = params.get('cat') ?? '';
    // "any" (missing in at least one language) or one language code; "1" is the old checkbox.
    const missing = params.get('missing') || (params.get('untranslated') === '1' ? 'any' : '');
    const dup = params.get('dup') === '1';
    const newest = params.get('sort') === 'new';
    const ids = params.get('ids') ? new Set(params.get('ids')!.split(',').map(Number)) : null;
    const skip = quizSkipped();
    const dupKeys = dup ? duplicateKeys(bank) : null;
    const counts: Record<string, number> = {};
    const items = [];
    for (const [i, row] of bank.entries()) {
        if (!row) continue;
        counts[row[0]] = (counts[row[0]] ?? 0) + 1;
        if (cat && row[0] !== cat) continue;
        if (ids && !ids.has(i)) continue;
        const translations = Object.fromEntries(QUIZ_LANG_FILES.map((l) => [l, tr[l]![i] ?? null]));
        const skipped = QUIZ_LANG_FILES.filter((l) => skip[l]?.has(i));
        const todo = (l: string) => !translations[l] && !skip[l]?.has(i);
        if (missing === 'any' && !QUIZ_LANG_FILES.some(todo)) continue;
        if (missing && missing !== 'any' && !todo(missing)) continue;
        if (dupKeys && !dupKeys.has(i)) continue;
        if (q && !JSON.stringify([row, translations]).toLowerCase().includes(q) && `b${i}` !== q) continue;
        items.push({ i, row, translations, skipped, dupOf: dupKeys?.get(i) });
    }
    if (newest) items.reverse();
    const page = Math.max(1, Number(params.get('page')) || 1);
    return { total: items.length, page, pages: Math.max(1, Math.ceil(items.length / PAGE_SIZE)), items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), counts, cats: QUIZ_CATS, langs: QUIZ_LANG_FILES, size: bank.length };
}

/** Rows the translate-quiz skill marked as untranslatable, per language (.claude/skills/translate-quiz/skipped.json). */
function quizSkipped(): Record<string, Set<number>> {
    const f = path.join(SITES.quiz!.dir, '.claude/skills/translate-quiz/skipped.json');
    if (!fs.existsSync(f)) return {};
    return Object.fromEntries(Object.entries(readJson<Record<string, number[]>>(f)).map(([l, list]) => [l, new Set(list)]));
}

/** Like quiz-data.mjs: ignores diacritics, tatweel, punctuation and case. */
const quizNorm = (s: string) => s.replace(/[ً-ْـ]/g, '').replace(/[؟?!.,«»"]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** Possible duplicates: rows asking the same question, or with the same answer, the same numbers and most question words in common. Row → the other row. */
function duplicateKeys(bank: (BankRow | null)[]) {
    const out = new Map<number, number>();
    const byQ = new Map<string, number>();
    const byA = new Map<string, number[]>();
    const words = (s: string) => new Set(quizNorm(s).split(' ').filter((w) => w.length > 2));
    bank.forEach((r, i) => {
        if (!r) return;
        const q = quizNorm(r[1]);
        const seen = byQ.get(q);
        if (seen !== undefined) { out.set(i, seen); out.set(seen, i); } else byQ.set(q, i);
        const a = `${r[0]}|${quizNorm(r[2])}`;
        byA.set(a, [...(byA.get(a) ?? []), i]);
    });
    for (const list of byA.values()) {
        if (list.length < 2 || list.length > 12) continue; // a very common answer ("Paris") is not a sign by itself
        for (let x = 0; x < list.length; x++) for (let y = x + 1; y < list.length; y++) {
            const qa = bank[list[x]!]![1], qb = bank[list[y]!]![1];
            // So do different numbers (World Cup 2018 vs 1998) or quoted words («ذلك» vs «لكن»).
            const keys = (q: string) => [...(q.match(/\d+/g) ?? []), ...[...q.matchAll(/«([^»]+)»/g)].map((m) => m[1])].join('|');
            if (keys(qa) !== keys(qb)) continue;
            const a = words(qa), b = words(qb);
            const common = [...a].filter((w) => b.has(w)).length;
            if (common / Math.max(1, new Set([...a, ...b]).size) >= 0.7) { out.set(list[x]!, list[y]!); out.set(list[y]!, list[x]!); }
        }
    }
    return out;
}

/** Appends one question (and any translations) through quiz-data.mjs, which validates it and pads every language file. */
function addBankRow(body: Body) {
    siteWritable('quiz');
    const ar = (body.ar ?? {}) as Body;
    const cat = str(ar.cat);
    if (!QUIZ_CATS.includes(cat)) throw new HttpError(400, `Unknown category ${cat}`);
    const [q, a, w] = checkAnswers('ar', ar.q, ar.a, ar.w);
    const bank = readJson<(BankRow | null)[]>(quizFile('bank'));
    if (bank.some((r) => r && quizNorm(r[1]) === quizNorm(q))) throw new HttpError(409, 'ar: the bank already asks this question');
    const tr: Record<string, [string, string, string[]]> = {};
    for (const l of QUIZ_LANG_FILES) {
        const t = (body.translations as Body | undefined)?.[l] as Body | undefined;
        if (t && (str(t.q) || str(t.a))) tr[l] = checkAnswers(l, t.q, t.a, t.w);
    }
    const tmp = path.join(os.tmpdir(), `quiz-append-${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify([{ cat, q, a, w, tr }]));
    try {
        const r = Bun.spawnSync(['node', 'scripts/quiz-data.mjs', 'append', tmp], { cwd: SITES.quiz!.dir, stdout: 'pipe', stderr: 'pipe' });
        const out = (r.stdout.toString() + r.stderr.toString()).trim();
        if (r.exitCode !== 0) throw new HttpError(400, out || 'quiz-data.mjs append failed');
        return { ok: true, i: bank.length, output: out };
    } finally {
        fs.rmSync(tmp, { force: true });
    }
}

function checkAnswers(where: string, question: unknown, answer: unknown, wrong: unknown): [string, string, string[]] {
    const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const w = Array.isArray(wrong) ? wrong.map(s) : [];
    if (!s(question) || !s(answer)) throw new HttpError(400, `${where}: question and answer are required`);
    if (w.length !== 3 || w.some((x) => !x)) throw new HttpError(400, `${where}: needs exactly 3 wrong answers`);
    if (new Set([s(answer), ...w]).size !== 4) throw new HttpError(400, `${where}: the 4 answers must be distinct`);
    return [s(question), s(answer), w];
}

function editBank(body: Body) {
    siteWritable('quiz');
    const i = Number(body.i);
    const bank = readJson<(BankRow | null)[]>(quizFile('bank'));
    const row = Number.isInteger(i) ? bank[i] : null;
    if (!row) throw new HttpError(404, 'Question not found');
    const ar = (body.ar ?? {}) as Body;
    const cat = str(ar.cat) || row[0];
    if (!QUIZ_CATS.includes(cat)) throw new HttpError(400, `Unknown category ${cat}`);
    const [question, answer, wrong] = checkAnswers('ar', ar.q, ar.a, ar.w);
    if (bank.some((r, j) => j !== i && r?.[1] === question)) throw new HttpError(409, 'ar: another bank row already asks this question');
    const updates: [string, unknown][] = [];
    for (const l of QUIZ_LANG_FILES) {
        const t = (body.translations as Body | undefined)?.[l] as Body | null | undefined;
        if (t === undefined) continue;
        updates.push([l, t === null || (!str(t.q) && !str(t.a)) ? null : checkAnswers(l, t.q, t.a, t.w)]);
    }
    bank[i] = [cat, question, answer, wrong];
    writeJson(quizFile('bank'), bank);
    for (const [l, value] of updates) {
        const file = readJson<{ bank: TRow[] }>(quizFile(l));
        file.bank[i] = value as TRow;
        writeJson(quizFile(l), file);
    }
    return { ok: true };
}

// Player flags ("this question is wrong") live in the quiz's remote D1 database.
let reportsCache: { at: number; value: unknown } | null = null;

/** Runs SQL (one or more statements) on a remote D1 database; one result set per statement. */
async function d1Results(sql: string, db = 'elhellal-quiz', cwd = SITES.quiz!.dir) {
    const proc = Bun.spawn([BUN, 'x', 'wrangler', 'd1', 'execute', db, '--remote', '--json', '--command', sql], {
        cwd,
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...process.env, FORCE_COLOR: '0' },
    });
    const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    let parsed: any;
    try {
        parsed = JSON.parse(out);
    } catch {
        throw new HttpError(502, `wrangler: ${out.trim().slice(0, 300) || 'no output'}`);
    }
    if (parsed.error) throw new HttpError(502, [parsed.error.text, ...(parsed.error.notes ?? []).map((n: { text: string }) => n.text)].join(' — '));
    return (parsed as { results: Record<string, any>[] }[]).map((r) => r.results);
}

async function d1(sql: string) {
    return (await d1Results(sql))[0]!;
}

/** What a stat id points at: Arabic ids are bare, other languages are `<lang>:<id>`. */
function describeQuizId(statId: string) {
    const [lang, id] = statId.includes(':') ? statId.split(':', 2) as [string, string] : ['ar', statId];
    const m = /^([bt])(\d+)$/.exec(id);
    if (!m) return { lang, id, kind: id.replace(/[\d-].*$/, '') || id };
    const i = +m[2]!;
    const row = readJson<(BankRow | null)[]>(quizFile('bank'))[i];
    const t = lang === 'ar' ? null : readJson<{ bank: TRow[] }>(quizFile(lang)).bank?.[i];
    return { lang, id, kind: m[1] === 't' ? 'true/false' : 'bank', i, row, translation: t ?? null };
}

// YouTube batches: <QUIZ_VIDEOS_OUT>/youtube-<from>_<to>/ with videos.json and upload-prompt.txt (make.ts --youtube).
function quizBatchDir(name: unknown) {
    const n = str(name);
    if (!/^youtube-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/.test(n)) throw new HttpError(400, 'Bad batch name');
    const dir = path.join(QUIZ_VIDEOS_OUT, n);
    if (!fs.existsSync(dir)) throw new HttpError(404, 'No such batch');
    return dir;
}

function quizBatches() {
    if (!fs.existsSync(QUIZ_VIDEOS_OUT)) return { dir: QUIZ_VIDEOS_OUT, batches: [] };
    const batches = fs.readdirSync(QUIZ_VIDEOS_OUT).filter((n) => /^youtube-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/.test(n)).sort().reverse().map((name) => {
        const [from, to] = name.slice('youtube-'.length).split('_');
        let videos: { kind: string }[] = [];
        try { videos = readJson(path.join(QUIZ_VIDEOS_OUT, name, 'videos.json')); } catch {}
        const days = Math.round((Date.parse(to!) - Date.parse(from!)) / 86400000) + 1;
        return { name, from, to, days, long: videos.filter((v) => v.kind === 'long').length, short: videos.filter((v) => v.kind === 'short').length, prompt: fs.existsSync(path.join(QUIZ_VIDEOS_OUT, name, 'upload-prompt.txt')) };
    });
    return { dir: QUIZ_VIDEOS_OUT, batches };
}

function quizBatchPrompt(params: URLSearchParams) {
    return { text: fs.readFileSync(path.join(quizBatchDir(params.get('name')), 'upload-prompt.txt'), 'utf-8') };
}

function openQuizBatch(body: Body) {
    Bun.spawn(['open', quizBatchDir(body.name)]);
    return { ok: true };
}

async function quizReports(params: URLSearchParams) {
    if (reportsCache && Date.now() - reportsCache.at < 60_000 && params.get('fresh') !== '1') return reportsCache.value;
    let value;
    try {
        const rows = await d1('SELECT r.id, r.n, a.n AS answered, a.ok FROM reports r LEFT JOIN answers a ON a.id = r.id ORDER BY r.n DESC LIMIT 200');
        value = { reports: rows.map((r) => ({ ...r, ...describeQuizId(String(r.id)) })) };
    } catch (err) {
        if (!(err instanceof HttpError) || !/no such table: reports/.test(err.message)) throw err;
        value = { reports: [], missingTable: true };
    }
    reportsCache = { at: Date.now(), value };
    return value;
}

/** Clears a question's player reports once it has been fixed (or the flag was wrong). */
async function clearQuizReport(body: Body) {
    const id = str(body.id);
    if (!/^([a-z]{2}:)?[a-z][\w-]*$/i.test(id)) throw new HttpError(400, 'Bad question id');
    await d1(`DELETE FROM reports WHERE id = '${id}'`);
    reportsCache = null;
    return { ok: true };
}

/** Stat id prefixes (engine.ts SRC_PREFIX / PIC_PREFIX / srcId) → the question type. */
const QUIZ_KIND_NAMES: Record<string, string> = {
    b: 'bank', t: 'true/false', q: 'quote', ba: 'book → author', ab: 'author → book', y: 'guess the year', f: 'which came first', m: 'which is more',
    p: 'picture', bl: 'blurred picture', z: 'zoomed picture', pp: '4 pictures', pt: 'paint the flag', l: 'letter tiles', lp: 'letter tiles (picture)',
    o: 'put in order', k: 'type the answer', n: 'missing word', d: 'odd one out', h: 'match pairs', r: 'rank', s: 'sort', a: 'tap all', x: 'math', w: 'word search',
};

// How players do on each question (D1 `answers`): a very low success rate often means a wrong answer key.
let quizStatsCache: { at: number; value: unknown } | null = null;

async function quizStats(params: URLSearchParams) {
    if (quizStatsCache && Date.now() - quizStatsCache.at < 60_000 && params.get('fresh') !== '1') return quizStatsCache.value;
    const min = Math.max(3, Math.min(500, Number(params.get('min')) || 5));
    // Stat ids are bare for Arabic and `<lang>:<id>` otherwise; the kind is the id's leading letters (b12 → b, flag-3 → flag).
    const langOf = "CASE WHEN substr(id, 3, 1) = ':' THEN substr(id, 1, 2) ELSE 'ar' END";
    const [totals, hardest, easiest, popular, byLang, byKind] = await d1Results([
        'SELECT COUNT(*) AS questions, SUM(n) AS answers, SUM(ok) AS correct FROM answers',
        `SELECT id, n, ok FROM answers WHERE n >= ${min} ORDER BY CAST(ok AS REAL) / n ASC, n DESC LIMIT 40`,
        `SELECT id, n, ok FROM answers WHERE n >= ${min} ORDER BY CAST(ok AS REAL) / n DESC, n DESC LIMIT 15`,
        'SELECT id, n, ok FROM answers ORDER BY n DESC LIMIT 15',
        `SELECT ${langOf} AS lang, COUNT(*) AS questions, SUM(n) AS answers, SUM(ok) AS correct FROM answers GROUP BY lang ORDER BY answers DESC`,
        "SELECT CASE WHEN substr(id, 3, 1) = ':' THEN substr(id, 4) ELSE id END AS bare, n, ok FROM answers WHERE n > 0",
    ].join('; '));
    const rows = (list: Record<string, any>[] = []) => list.map((r) => ({ ...r, ...describeQuizId(String(r.id)) }));
    // Group by kind here: SQLite has no regex to cut "flag-12" or "b345" down to the kind.
    const kinds = new Map<string, { kind: string; questions: number; answers: number; correct: number }>();
    for (const r of byKind ?? []) {
        const bare = String(r.bare);
        const prefix = /^[a-z]+/.exec(bare)?.[0] ?? bare;
        const kind = QUIZ_KIND_NAMES[prefix] ?? prefix;
        const k = kinds.get(kind) ?? { kind, questions: 0, answers: 0, correct: 0 };
        k.questions++; k.answers += Number(r.n); k.correct += Number(r.ok);
        kinds.set(kind, k);
    }
    const value = { min, totals: totals?.[0] ?? {}, hardest: rows(hardest), easiest: rows(easiest), popular: rows(popular),
        byLang: byLang ?? [], byKind: [...kinds.values()].sort((a, b) => b.answers - a.answers) };
    quizStatsCache = { at: Date.now(), value };
    return value;
}

// Daily-set gates. A daily challenge must stay the same once players have seen it, so bank rows the
// live site doesn't have yet join the daily pool only from a future day: engine.ts pairs
// `const BANK_Vn = <first new row>` with `const DAILY_Vm = "<first day using them>"` and filters
// `key < DAILY_Vm` sets down to `bankIndex < BANK_Vn` (once in the Arabic chain, once for the others).
const QUIZ_ENGINE = path.join(SITES.quiz!.dir, 'src/game/engine.ts');
const QUIZ_APP_JSON = path.join(SITES.quiz!.dir, 'dist/app/ar.json');
let liveBankCache: { at: number; value: { bank: number; generated: string } } | null = null;

/** The live site's bank size, from the iOS app's data file (/app/ar.json). */
async function liveQuizBank(fresh = false) {
    if (!fresh && liveBankCache && Date.now() - liveBankCache.at < 60_000) return liveBankCache.value;
    const res = await fetch(`${SITES.quiz!.url}/app/ar.json`, { headers: { 'cache-control': 'no-cache' } });
    if (!res.ok) throw new HttpError(502, `${SITES.quiz!.url}/app/ar.json: HTTP ${res.status}`);
    const data = (await res.json()) as { bank: unknown[]; generated: string };
    liveBankCache = { at: Date.now(), value: { bank: data.bank.length, generated: data.generated } };
    return liveBankCache.value;
}

const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function quizGates(src = fs.readFileSync(QUIZ_ENGINE, 'utf-8')) {
    const last = (re: RegExp) => [...src.matchAll(re)].map((m) => ({ n: +m[1]!, v: m[2]! })).sort((a, b) => a.n - b.n).at(-1);
    const bank = last(/^const BANK_V(\d+) = (\d+);$/gm);
    const daily = last(/^const DAILY_V(\d+) = "(\d{4}-\d{2}-\d{2})";$/gm);
    if (!bank || !daily) throw new HttpError(500, 'No BANK_Vn / DAILY_Vn constants in engine.ts');
    return { bank: { n: bank.n, v: +bank.v }, daily: daily };
}

async function quizDaily(params: URLSearchParams) {
    const live = await liveQuizBank(params.get('fresh') === '1');
    const local = readJson<unknown[]>(quizFile('bank')).length;
    const gate = quizGates();
    const today = localDay();
    const pending = Math.max(0, local - live.bank);
    // The last gate covers the new rows if it starts exactly at the live bank's end and isn't in effect yet.
    const gatePending = gate.daily.v > today;
    const covered = pending === 0 || (gatePending && gate.bank.v === live.bank);
    const built = fs.existsSync(QUIZ_APP_JSON) ? fs.statSync(QUIZ_APP_JSON).mtimeMs : 0;
    const newest = Math.max(fs.statSync(QUIZ_ENGINE).mtimeMs, fs.statSync(quizFile('bank')).mtimeMs);
    return { today, live, local, pending, gate, gatePending, covered, built, stale: !built || newest > built };
}

/** Adds the next BANK_Vn / DAILY_Vm gate for the rows the live site lacks — or moves a gate that isn't in effect yet. */
async function addQuizGate(body: Body) {
    siteWritable('quiz');
    const date = str(body.date);
    const today = localDay();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date <= today) throw new HttpError(400, `The first day must be after today (${today})`);
    const live = (await liveQuizBank(true)).bank;
    const local = readJson<unknown[]>(quizFile('bank')).length;
    if (local <= live) throw new HttpError(409, 'Every bank row is already live — nothing to gate');
    let src = fs.readFileSync(QUIZ_ENGINE, 'utf-8');
    const g = quizGates(src);
    const day = new Date().toISOString().slice(0, 10);
    const note = `/** Bank rows at or past this index were added on ${day} (b${live}–b${local - 1}); dailies before DAILY_V${g.daily.n + (g.daily.v > today ? 0 : 1)} leave them out. */`;
    if (g.daily.v > today) {
        // Not in effect yet (not played): retarget it rather than stacking another gate.
        src = src.replace(new RegExp(`^/\\*\\*[^\\n]*\\*/\\nconst BANK_V${g.bank.n} = \\d+;$`, 'm'), `${note}\nconst BANK_V${g.bank.n} = ${live};`)
            .replace(new RegExp(`^const DAILY_V${g.daily.n} = "[\\d-]+";$`, 'm'), `const DAILY_V${g.daily.n} = "${date}";`);
        fs.writeFileSync(QUIZ_ENGINE, src);
        return { ok: true, moved: true, bank: `BANK_V${g.bank.n} = ${live}`, daily: `DAILY_V${g.daily.n} = ${date}` };
    }
    const b = g.bank.n + 1, d = g.daily.n + 1;
    const filter = (indent: string, dn: number, bn: number) => `${indent}else if (key < DAILY_V${dn}) all = all.filter(([qid]) => bankIndex(qid) < BANK_V${bn});`;
    const chain = new RegExp(`^(\\s*)else if \\(key < DAILY_V${g.daily.n}\\) all = all\\.filter\\(\\(\\[qid\\]\\) => bankIndex\\(qid\\) < BANK_V${g.bank.n}\\);$`, 'gm');
    const hits = [...src.matchAll(chain)].length;
    if (hits !== 2) throw new HttpError(500, `Expected the DAILY_V${g.daily.n} filter twice in engine.ts (Arabic + other languages), found ${hits} — add the gate by hand`);
    src = src
        .replace(chain, (line, indent: string) => `${line}\n${filter(indent, d, b)}`)
        .replace(new RegExp(`^const DAILY_V${g.daily.n} = "[\\d-]+";$`, 'm'), (line) => `${line}\n/** From this day on the daily sets (every language) also draw from the bank rows added after BANK_V${b}. */\nconst DAILY_V${d} = "${date}";`)
        .replace(new RegExp(`^const BANK_V${g.bank.n} = \\d+;$`, 'm'), (line) => `${line}\n${note.replace(/DAILY_V\d+ leave/, `DAILY_V${d} leave`)}\nconst BANK_V${b} = ${live};`);
    fs.writeFileSync(QUIZ_ENGINE, src);
    return { ok: true, bank: `BANK_V${b} = ${live}`, daily: `DAILY_V${d} = ${date}` };
}

// AI: each sibling repo has Claude Code skills that write its content (../<repo>/.claude/skills/).
// A task runs one headlessly as a site job (scripts/lib/claude-run.ts: file edits accepted, no
// commit/push/deploy, live log in the page), or opens it interactively in Terminal.

interface AiInput { count: number; target: string; cat: string; topic: string; lang: string; name: string; names: string[]; targets: string[]; langs: string[] }
/** `dir`: the repo the session runs in, when it isn't the site's own (topic packs live in the iOS repo). */
interface AiTask { label: string; prompt: (x: AiInput) => string; dir?: string }

// ─── Quiz languages: the website, the iOS app (../elhellal-quiz-ios) and its App Store text ───
const QUIZ_IOS = siteDir('elhellal-quiz-ios');

// ─── Topic packs: the iOS app's paid packs (../elhellal-quiz-ios/packs), and pack ideas from trending keywords ───
const PACK_LANGS = ['en', 'ar', 'es', 'ja', 'zh'];
/** Trending categories a pack could grow from (people and books too: a player or an author points to a theme). */
const PACK_IDEA_CATS = ['sports', 'entertainment', 'quiz', 'biographies', 'books'];

async function quizPacks() {
    const src = path.join(QUIZ_IOS, 'packs');
    const published = path.join(SITES.quiz!.dir, 'public/app/packs');
    const readJson = (f: string) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
    let live: Record<string, string> = {};
    try {
        const res = await fetch('https://quiz.elhellal.com/app/packs/index.json', { signal: AbortSignal.timeout(5000) });
        if (res.ok) live = Object.fromEntries(((await res.json()) as { id: string; version: string }[]).map((p) => [p.id, p.version]));
    } catch {}
    const packs = (fs.existsSync(src) ? fs.readdirSync(src) : []).filter((f) => f.endsWith('.txt')).map((f) => {
        const text = fs.readFileSync(path.join(src, f), 'utf8');
        const [head = '', body = ''] = text.split('\n---\n');
        const meta: Record<string, string> = {};
        for (const line of head.split('\n')) {
            const m = line.match(/^([\w.]+):\s*(.*)$/);
            if (m) meta[m[1]!] = m[2]!;
        }
        const langs = Object.keys(meta).filter((k) => k.startsWith('name.')).map((k) => k.slice(5));
        const id = meta.id ?? f.replace(/\.txt$/, '');
        return {
            id, icon: meta.icon ?? '', color: meta.color ?? '#666', version: meta.version ?? '',
            names: Object.fromEntries(langs.map((l) => [l, meta[`name.${l}`]])), blurb: meta['blurb.en'] ?? meta[`blurb.${langs[0]}`] ?? '',
            langs,
            questions: (body.match(/^#\S+/gm) ?? []).length,
            pictures: (body.match(/^img:/gm) ?? []).length,
            built: readJson(path.join(QUIZ_IOS, `Hellal/Resources/Packs/pack-${id}.json`))?.version ?? null,
            published: readJson(path.join(published, `${id}.json`))?.version ?? null,
            live: live[id] ?? null,
        };
    });

    // The last 14 days of trending keywords in the pack-worthy categories, most persistent first.
    const ideas = new Map<string, { term: string; category: string; days: Set<string>; traffic: number; geos: Set<string>; news: string }>();
    for (const date of listDays().slice(0, 14)) {
        const day = annotatedDay(date);
        for (const t of day?.google ?? []) {
            if (!t.category || !PACK_IDEA_CATS.includes(t.category)) continue;
            const key = t.term.trim().toLowerCase();
            const x = ideas.get(key) ?? { term: t.term, category: t.category, days: new Set(), traffic: 0, geos: new Set(), news: t.news?.[0]?.title ?? '' };
            x.days.add(date);
            x.traffic += t.traffic ?? 0;
            for (const g of t.geos ?? []) x.geos.add(g);
            ideas.set(key, x);
        }
    }
    const ranked = [...ideas.values()]
        .map((x) => ({ term: x.term, category: x.category, days: x.days.size, traffic: x.traffic, geos: [...x.geos], news: x.news }))
        .sort((a, b) => b.days - a.days || b.traffic - a.traffic)
        .slice(0, 80);
    return { packs, ideas: ranked, langs: PACK_LANGS, categories: PACK_IDEA_CATS, liveReachable: Object.keys(live).length > 0 };
}

// ─── Journey: the iOS app's path per language (../elhellal-quiz-ios/journey/<lang>.json) ───
const JOURNEY_DIR = path.join(QUIZ_IOS, 'journey');
const JOURNEY_LANGS = ['en', 'ar', 'fr', 'es', 'ja', 'zh', 'de', 'pt', 'ko', 'it', 'ru', 'tr', 'nl', 'pl'];
const JOURNEY_CATS = ['geo', 'sci', 'hist', 'gen', 'lit', 'lang', 'flag', 'face', 'place', 'year'];
/** `img`, `credit`, `url`: the photo it's about, in the app. `photo`: in a draft, the Wikimedia Commons file to download when it's accepted. */
interface JourneyOwn { c: string; q: string; a: string; w: string[]; img?: string; credit?: string; url?: string; photo?: string }
/** A match, order, sort, odd-one-out, tap-all, word search or pick-the-flag puzzle (the Puzzle type of the app repo's build-journey.ts, which checks it). */
type JourneyPuzzle = { k: string; q: string } & Record<string, unknown>;
interface JourneyUnit { id: string; title: string; icon: string; cat: string; hidden?: boolean; q: string[]; p?: string[] }
interface JourneyChapter { id: string; title: string; icon: string; color: string; home?: boolean; hidden?: boolean; cats?: string[]; event?: { from: string; to: string }; units: JourneyUnit[] }
interface JourneyPath { lang: string; next?: number; chapters: JourneyChapter[]; questions: Record<string, JourneyOwn>; puzzles?: Record<string, JourneyPuzzle>; nextPuzzle?: number }
interface JourneyDraftUnit { unit?: string; title: string; icon: string; cat: string; bank?: string[]; questions?: JourneyOwn[]; puzzles?: JourneyPuzzle[] }
interface JourneyDraft {
    lang: string; note?: string; unit?: string; new?: { chapter?: string; title: string; icon: string; cat: string }; bank?: string[]; questions?: JourneyOwn[]; puzzles?: JourneyPuzzle[];
    /** A whole new chapter (the /journey-chapter skill), and the idea it was written from. */
    chapter?: Omit<JourneyChapter, 'id' | 'units'>; units?: JourneyDraftUnit[]; idea?: string;
}
/** A chapter Claude suggested (journey/ideas/<lang>.json), not written yet. */
interface JourneyIdea { id: string; title: string; icon: string; color: string; home?: boolean; cats?: string[]; why?: string; units: { title: string; icon: string; cat: string; about?: string }[] }
interface JourneyTools {
    format(p: JourneyPath): string;
    nextOwn(p: JourneyPath): number;
    nextPuzzle(p: JourneyPath): number;
    checkDraft(d: JourneyDraft, p: JourneyPath, lang: string): string[];
    check(p: JourneyPath, lang: string): { errors: string[]; warnings: string[]; chapters: number; units: number; stops: number; questions: number; own: number };
}
/** The app repo's own checks and file format, so the admin and the build never disagree. */
const journeyTools = () => import(path.join(QUIZ_IOS, 'scripts/build-journey.ts')) as Promise<JourneyTools>;

/** Photos of accepted questions: checks their licences on Wikimedia Commons and downloads them into the app. */
const journeyPhotos = () => import(path.join(QUIZ_IOS, 'scripts/journey-photo.ts')) as Promise<{
    fileName(s: string): string;
    download(files: string[]): Promise<Map<string, { img: string; credit: string; url: string }>>;
}>;

function journeyLang(v: unknown): string {
    const lang = str(v);
    if (!JOURNEY_LANGS.includes(lang)) throw new HttpError(400, `Pick one of ${JOURNEY_LANGS.join(', ')}`);
    if (!fs.existsSync(path.join(JOURNEY_DIR, `${lang}.json`))) throw new HttpError(404, `No Journey path for ${lang} in ${JOURNEY_DIR}`);
    return lang;
}
const readPath = (file: string): JourneyPath | null => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const journeySource = (lang: string) => readPath(path.join(JOURNEY_DIR, `${lang}.json`))!;
const journeyBuilt = (lang: string) => readPath(path.join(QUIZ_IOS, `Hellal/Resources/Journey/journey-${lang}.json`)) as (JourneyPath & { version: string }) | null;

/** Every question the app has in a language, by id: text and answer. */
function journeyTexts(lang: string): Map<string, { c: string; q: string; a: string; w?: string[] }> {
    const c = readJson<{ bank: ({ c: string; q: string; a: string; w: string[] } | null)[]; pics: { k: string; s: string; a: string }[]; events: { t: string; y: number }[]; books?: unknown[] }>(path.join(QUIZ_IOS, `Hellal/Resources/Content/${lang}.json`));
    const out = new Map<string, { c: string; q: string; a: string; w?: string[] }>();
    c.bank.forEach((row, i) => row && out.set(`b${i}`, row));
    for (const p of c.pics) out.set(`p-${p.k}-${p.s}`, { c: p.k, q: '🖼', a: p.a });
    c.events.forEach((e, i) => out.set(`y${i}`, { c: 'year', q: `📅 ${e.t}`, a: String(e.y) }));
    (c.books ?? []).forEach((b, i) => { out.set(`ba${i}`, { c: 'lit', q: `📚 ${b[0]}`, a: String(b[1]) }); out.set(`ab${i}`, { c: 'lit', q: `📚 ${b[1]}`, a: String(b[0]) }); });
    return out;
}

function journeyDrafts(lang: string) {
    const dir = path.join(JOURNEY_DIR, 'drafts');
    return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.startsWith(`${lang}-`) && f.endsWith('.json')).map((file) => {
        const d = readPath(path.join(dir, file)) as unknown as JourneyDraft | null;
        return d && d.lang === lang ? { file, ...d } : { file, error: 'not a valid draft file' };
    });
}

const ideasFile = (lang: string) => path.join(JOURNEY_DIR, `ideas/${lang}.json`);
function journeyIdeas(lang: string): JourneyIdea[] {
    const ideas = (readPath(ideasFile(lang)) as unknown as { ideas?: JourneyIdea[] } | null)?.ideas;
    return (Array.isArray(ideas) ? ideas : []).filter((x) => x && /^[a-z0-9-]{1,60}$/.test(x.id) && x.title && Array.isArray(x.units));
}
function dropIdea(lang: string, id: string) {
    const left = journeyIdeas(lang).filter((x) => x.id !== id);
    if (fs.existsSync(ideasFile(lang))) fs.writeFileSync(ideasFile(lang), JSON.stringify({ lang, ideas: left }, null, 2) + '\n');
}

/** Whether what players would get (without hidden parts) differs from the last build. */
function journeyChanged(p: JourneyPath, built: JourneyPath | null): boolean {
    if (!built) return true;
    const shown = (x: JourneyPath) => {
        const chapters = x.chapters.filter((c) => !c.hidden).map((c) => [c.id, c.title, c.icon, c.color, !!c.home, c.cats ?? [],
            c.units.filter((u) => !u.hidden).map((u) => [u.id, u.title, u.icon, u.cat, u.q, (u.p ?? []).map((z) => x.puzzles?.[z])])] as const).filter((c) => c[6].length);
        return JSON.stringify([chapters, chapters.flatMap((c) => c[6].flatMap((u) => u[4] as string[])).filter((q) => q.startsWith('j')).map((q) => { const o = x.questions[q]; return o && [o.c, o.q, o.a, o.w, o.img, o.credit]; })]);
    };
    return shown(p) !== shown(built);
}

async function quizJourney(params: URLSearchParams) {
    const lang = journeyLang(params.get('lang') || 'en');
    const tools = await journeyTools();
    let live: Record<string, string> | null = null;
    try {
        const res = await fetch('https://quiz.elhellal.com/app/journey/index.json', { signal: AbortSignal.timeout(5000) });
        // Not published yet: the site answers with a 404 (or its own page).
        live = res.ok && (res.headers.get('content-type') ?? '').includes('json') ? ((await res.json()) as Record<string, string>) : {};
    } catch {}
    const langs = JOURNEY_LANGS.filter((l) => fs.existsSync(path.join(JOURNEY_DIR, `${l}.json`))).map((l) => {
        const p = journeySource(l), built = journeyBuilt(l), rep = tools.check(p, l);
        const published = (readPath(path.join(SITES.quiz!.dir, `public/app/journey/${l}.json`)) as { version?: string } | null)?.version ?? null;
        const status = rep.errors.length ? 'errors' : journeyChanged(p, built) ? 'changed' : published !== built!.version ? 'publish' : live == null ? 'published' : live[l] !== built!.version ? 'deploy' : 'live';
        return { lang: l, chapters: p.chapters.filter((c) => !c.hidden).length, units: rep.units, stops: rep.stops, questions: rep.questions, own: rep.own, errors: rep.errors.length, drafts: journeyDrafts(l).length, status };
    });
    const p = journeySource(lang), texts = journeyTexts(lang), built = journeyBuilt(lang);
    const used = new Set(p.chapters.flatMap((c) => c.units.flatMap((u) => u.q)));
    const drafts = journeyDrafts(lang).map((d) => {
        if ('error' in d) return d;
        try {
            for (const q of [...(d.bank ?? []), ...(d.units ?? []).flatMap((u) => u.bank ?? [])]) used.add(q);
            return { ...d, problems: tools.checkDraft(d, p, lang) };
        } catch { return { file: d.file, error: 'not a valid draft file' }; }
    });
    const shipped = new Set((built?.chapters ?? []).flatMap((c) => [c.id, ...c.units.map((u) => u.id)]));
    return {
        langs, lang, path: p, drafts, ideas: journeyIdeas(lang), puzzles: true, photos: true, cats: JOURNEY_CATS,
        report: tools.check(p, lang),
        texts: Object.fromEntries([...used].flatMap((q) => { const x = texts.get(q); return x ? [[q, { c: x.c, q: x.q, a: x.a }]] : []; })),
        shipped: [...shipped],
    };
}

/** Questions to add to a unit: the app's bank in that language, with the unit each one is in. */
function findJourney(params: URLSearchParams) {
    const lang = journeyLang(params.get('lang'));
    const q = (params.get('q') ?? '').trim().toLowerCase(), cat = params.get('cat') ?? '', free = params.get('free') === '1';
    const placed = new Map(journeySource(lang).chapters.flatMap((c) => c.units.flatMap((u) => u.q.map((id) => [id, u.title] as const))));
    const items = [...journeyTexts(lang)].filter(([id, x]) => (!cat || x.c === cat) && (!free || !placed.has(id)) && (!q || id === q || `${x.q} ${x.a}`.toLowerCase().includes(q)))
        .map(([id, x]) => ({ id, c: x.c, q: x.q, a: x.a, unit: placed.get(id) ?? null }));
    return { total: items.length, items: items.slice(0, 60) };
}

/** One change to a path, or accepting or discarding a draft. Ids are made here and never change. */
async function saveJourney(body: Body) {
    siteWritable('quiz');
    const lang = journeyLang(body.lang), op = str(body.op);
    const tools = await journeyTools();
    const p = journeySource(lang);
    const line = (v: unknown, what: string, max: number) => {
        const s = str(v).replace(/\s+/g, ' ').trim();
        if (!s) throw new HttpError(400, `${what} is required`);
        if (s.length > max) throw new HttpError(400, `${what} is longer than ${max} characters`);
        return s;
    };
    const topic = (v: unknown) => { const c = str(v); if (!JOURNEY_CATS.includes(c)) throw new HttpError(400, `Topic must be one of ${JOURNEY_CATS.join(', ')}`); return c; };
    const chapterOf = (id: unknown) => p.chapters.find((c) => c.id === str(id)) ?? (() => { throw new HttpError(404, `Chapter ${str(id)} not found`); })();
    const unitOf = (id: unknown) => {
        for (const c of p.chapters) { const u = c.units.find((x) => x.id === str(id)); if (u) return { c, u }; }
        throw new HttpError(404, `Unit ${str(id)} not found`);
    };
    const shipped = () => new Set((journeyBuilt(lang)?.chapters ?? []).flatMap((c) => [c.id, ...c.units.map((u) => u.id)]));
    /** A new id: never one that exists now or ever shipped. The time makes it unlike any deleted one. */
    const newId = (kind: string) => `${lang}-${kind}-${Date.now().toString(36)}`;
    /** What was ticked in one unit of a draft. Bank questions already on the path stay where they are. */
    const fill = (u: JourneyUnit, d: { questions?: JourneyOwn[]; bank?: string[]; puzzles?: JourneyPuzzle[] }, pick: { questions?: unknown; bank?: unknown; puzzles?: unknown }) => {
        const ticked = new Set((Array.isArray(pick.puzzles) ? pick.puzzles : []).map(Number));
        for (const [i, z] of (d.puzzles ?? []).entries()) {
            if (!ticked.has(i)) continue;
            const id = `z${tools.nextPuzzle(p)}`;
            (p.puzzles ??= {})[id] = z;
            (u.p ??= []).push(id);
        }
        const picked = new Set((Array.isArray(pick.questions) ? pick.questions : []).map(Number));
        for (const [i, q] of (d.questions ?? []).entries()) if (picked.has(i)) own(u, q, q.photo ? photos.get(q.photo) : undefined);
        const placed = new Set(p.chapters.flatMap((c) => c.units.flatMap((x) => x.q)));
        place(u, (Array.isArray(pick.bank) ? pick.bank : []).map(str).filter((q) => d.bank?.includes(q) && !placed.has(q)));
    };
    /** The ticked questions' photos, by the name the draft gives; downloaded before anything changes. */
    const photos = new Map<string, { img: string; credit: string; url: string }>();
    const getPhotos = async (parts: { questions?: JourneyOwn[] | undefined; pick: { questions?: unknown } }[]) => {
        const files = parts.flatMap(({ questions, pick }) => {
            const picked = new Set((Array.isArray(pick.questions) ? pick.questions : []).map(Number));
            return (questions ?? []).flatMap((q, i) => (picked.has(i) && typeof q.photo === 'string' && q.photo ? [q.photo] : []));
        });
        if (!files.length) return;
        const tool = await journeyPhotos();
        try {
            const got = await tool.download(files);
            for (const f of files) photos.set(f, got.get(tool.fileName(f))!);
        } catch (e) { throw new HttpError(400, (e as Error).message); }
    };
    const own = (u: JourneyUnit, raw: { c?: unknown; q?: unknown; a?: unknown; w?: unknown }, photo?: { img: string; credit: string; url: string }) => {
        const [q, a, w] = checkAnswers('Question', raw.q, raw.a, raw.w);
        // “Who is this?” is asked about many photos.
        if (Object.values(p.questions).some((x) => x.q === q && x.img === photo?.img)) throw new HttpError(409, `The path already asks: ${q}`);
        const id = `j${tools.nextOwn(p)}`;
        p.questions[id] = { c: raw.c ? topic(raw.c) : u.cat, q, a, w, ...photo };
        p.next = tools.nextOwn(p);
        u.q.push(id);
        return id;
    };
    const place = (u: JourneyUnit, ids: unknown) => {
        const known = journeyTexts(lang);
        for (const id of (Array.isArray(ids) ? ids : []).map(str)) {
            if (!known.has(id) && !p.questions[id]) throw new HttpError(400, `Question ${id} doesn't exist in ${lang}`);
            // A question is in one unit: adding it here takes it from where it was.
            for (const c of p.chapters) for (const x of c.units) x.q = x.q.filter((y) => y !== id);
            u.q.push(id);
        }
    };
    let id = '';
    if (op === 'chapter') {
        const color = str(body.color);
        if (!/^#[0-9a-f]{6}$/i.test(color)) throw new HttpError(400, 'Colour must be #RRGGBB');
        const cats = (Array.isArray(body.cats) ? body.cats : []).map(topic);
        const fields = { title: line(body.title, 'Title', 60), icon: line(body.icon, 'Icon', 12), color, home: !!body.home || undefined, cats };
        if (body.id) Object.assign(chapterOf(body.id), fields);
        else { id = newId('c'); p.chapters.push({ id, ...fields, units: [] }); }
    } else if (op === 'unit') {
        const fields = { title: line(body.title, 'Title', 60), icon: line(body.icon, 'Icon', 12), cat: topic(body.cat) };
        const to = chapterOf(body.chapter);
        if (body.id) {
            const { c, u } = unitOf(body.id);
            Object.assign(u, fields);
            if (c !== to) { c.units = c.units.filter((x) => x !== u); to.units.push(u); }
        } else { id = newId('u'); to.units.push({ id, ...fields, q: [] }); }
    } else if (op === 'hide') {
        const t = body.kind === 'chapter' ? chapterOf(body.id) : unitOf(body.id).u;
        t.hidden = body.hidden ? true : undefined;
    } else if (op === 'move') {
        const list: { id: string }[] = body.kind === 'chapter' ? p.chapters : unitOf(body.id).c.units;
        const i = list.findIndex((x) => x.id === str(body.id)), to = i + (Number(body.by) < 0 ? -1 : 1);
        if (i < 0) throw new HttpError(404, `${str(body.id)} not found`);
        if (to >= 0 && to < list.length) [list[i], list[to]] = [list[to]!, list[i]!];
    } else if (op === 'delete') {
        // Players may have stars in anything that shipped: hide it instead.
        if (shipped().has(str(body.id))) throw new HttpError(409, 'This is already in the app: hide it instead, so players keep their stars if it comes back');
        if (body.kind === 'chapter') {
            const c = chapterOf(body.id);
            if (c.units.length) throw new HttpError(409, 'Move or delete its units first');
            p.chapters = p.chapters.filter((x) => x !== c);
        } else {
            const { c, u } = unitOf(body.id);
            c.units = c.units.filter((x) => x !== u);
            p.next = tools.nextOwn(p);
            for (const q of u.q) delete p.questions[q];
            p.nextPuzzle = tools.nextPuzzle(p);
            for (const z of u.p ?? []) delete p.puzzles?.[z];
        }
    } else if (op === 'place') {
        place(unitOf(body.unit).u, body.ids);
    } else if (op === 'remove') {
        const { u } = unitOf(body.unit);
        u.q = u.q.filter((q) => q !== str(body.id));
        p.next = tools.nextOwn(p);
        delete p.questions[str(body.id)];
    } else if (op === 'unpuzzle') {
        const { u } = unitOf(body.unit);
        u.p = (u.p ?? []).filter((z) => z !== str(body.id));
        p.nextPuzzle = tools.nextPuzzle(p);
        delete p.puzzles?.[str(body.id)];
    } else if (op === 'own') {
        const { u } = unitOf(body.unit);
        const raw = (body.question ?? {}) as Body;
        const old = p.questions[str(body.id)];
        if (body.id && !old) throw new HttpError(404, `Question ${str(body.id)} not found`);
        if (old) {
            const [q, a, w] = checkAnswers('Question', raw.q, raw.a, raw.w);
            Object.assign(old, { c: topic(raw.c), q, a, w });
        } else id = own(u, raw);
    } else if (op === 'draft') {
        const draft = journeyDrafts(lang).find((d) => d.file === str(body.file));
        if (!draft) throw new HttpError(404, 'Draft not found');
        if (body.accept) {
            if ('error' in draft) throw new HttpError(400, 'This draft file is not valid');
            let u: JourneyUnit | undefined;
            await getPhotos(draft.units
                ? ((Array.isArray(body.units) ? body.units : []) as Body[]).map((pick) => ({ questions: draft.units![Number(pick.i)]?.questions, pick }))
                : [{ questions: draft.questions, pick: body }]);
            if (draft.units && !draft.chapter) {
                // Puzzles for several units already on the path.
                for (const pick of (Array.isArray(body.units) ? body.units : []) as Body[]) {
                    const d = draft.units[Number(pick.i)];
                    if (!d) throw new HttpError(400, 'The draft changed: refresh and try again');
                    const at = unitOf(d.unit);
                    fill(at.u, d, pick);
                    id = at.c.id;
                }
                if (!id) throw new HttpError(400, 'Tick at least one unit');
            } else if (draft.chapter) {
                const { title, icon, color, home, cats, event } = draft.chapter;
                if (!/^#[0-9a-f]{6}$/i.test(str(color))) throw new HttpError(400, 'The draft\'s colour must be #RRGGBB');
                const c: JourneyChapter = { id: newId('c'), title: line(title, 'Title', 60), icon: line(icon, 'Icon', 12), color, home: !!home || undefined, cats: (cats ?? []).map(topic), ...(event ? { event: { from: str(event.from), to: str(event.to) } } : {}), units: [] };
                // Chapters about the language's own culture stay together, before the world's.
                const last = p.chapters.findLastIndex((x) => x.home);
                p.chapters.splice(c.home ? last + 1 : p.chapters.length, 0, c);
                for (const pick of (Array.isArray(body.units) ? body.units : []) as Body[]) {
                    const d = draft.units?.[Number(pick.i)];
                    if (!d) throw new HttpError(400, 'The draft changed: refresh and try again');
                    const x: JourneyUnit = { id: `${newId('u')}-${Number(pick.i) + 1}`, title: line(d.title, 'Title', 60), icon: line(d.icon, 'Icon', 12), cat: topic(d.cat), q: [] };
                    c.units.push(x);
                    fill(x, d, pick);
                    if (!x.q.length) throw new HttpError(400, `“${x.title}” has no question ticked: untick the unit to leave it out`);
                }
                if (!c.units.length) throw new HttpError(400, 'Tick at least one unit');
                id = c.id;
                u = c.units[0]!;
            } else if (draft.new) {
                const to = p.chapters.find((c) => c.id === str(body.chapter || draft.new!.chapter)) ?? p.chapters[0]!;
                u = { id: newId('u'), title: line(draft.new.title, 'Title', 60), icon: line(draft.new.icon, 'Icon', 12), cat: topic(draft.new.cat), q: [] };
                to.units.push(u);
                id = u.id;
            } else { u = unitOf(draft.unit).u; id = u.id; }
            if (!draft.units && u) fill(u, draft, body);
        }
        const rep = tools.check(p, lang);
        if (rep.errors.length) throw new HttpError(400, rep.errors[0]!);
        fs.writeFileSync(path.join(JOURNEY_DIR, `${lang}.json`), tools.format(p));
        fs.unlinkSync(path.join(JOURNEY_DIR, 'drafts', draft.file));
        // An accepted idea is done; after a discarded draft it can be written again.
        if (body.accept && 'idea' in draft && draft.idea) dropIdea(lang, draft.idea);
        return { id };
    } else if (op === 'idea') {
        dropIdea(lang, str(body.id));
        return { id };
    } else throw new HttpError(400, `Unknown change ${op}`);
    const rep = tools.check(p, lang);
    if (rep.errors.length) throw new HttpError(400, rep.errors[0]!);
    fs.writeFileSync(path.join(JOURNEY_DIR, `${lang}.json`), tools.format(p));
    return { id };
}
const IOS_LOCALES = path.join(QUIZ_IOS, 'AppStore/locales');

/**
 * Languages worth adding, roughly ordered by how many iPhone owners speak them (Apple publishes no
 * per-language numbers: this is iPhone share per country × population, rounded).
 */
const QUIZ_LANG_CANDIDATES = [
    { code: 'en', name: 'English', flag: '🇺🇸', markets: 'US, UK, Canada, Australia, India', ascLocales: ['en-US', 'en-GB'] },
    { code: 'zh', name: '中文', flag: '🇨🇳', markets: 'China, Taiwan, Hong Kong (China needs a game license)', ascLocales: ['zh-Hans', 'zh-Hant'] },
    { code: 'ja', name: '日本語', flag: '🇯🇵', markets: 'Japan (~65% iPhone)', ascLocales: ['ja'] },
    { code: 'es', name: 'Español', flag: '🇪🇸', markets: 'Spain, Mexico, US, Latin America', ascLocales: ['es-MX', 'es-ES'] },
    { code: 'de', name: 'Deutsch', flag: '🇩🇪', markets: 'Germany, Austria, Switzerland', ascLocales: ['de-DE'] },
    { code: 'fr', name: 'Français', flag: '🇫🇷', markets: 'France, Belgium, Canada, Switzerland, Maghreb', ascLocales: ['fr-FR', 'fr-CA'] },
    { code: 'pt', name: 'Português', flag: '🇧🇷', markets: 'Brazil, Portugal', ascLocales: ['pt-BR', 'pt-PT'] },
    { code: 'ko', name: '한국어', flag: '🇰🇷', markets: 'South Korea', ascLocales: ['ko'] },
    { code: 'ar', name: 'العربية', flag: '🇸🇦', markets: 'Gulf (mostly iPhone), Egypt, Maghreb', ascLocales: ['ar-SA'] },
    { code: 'it', name: 'Italiano', flag: '🇮🇹', markets: 'Italy, Switzerland', ascLocales: ['it'] },
    { code: 'ru', name: 'Русский', flag: '🇷🇺', markets: 'Russia, CIS', ascLocales: ['ru'] },
    { code: 'tr', name: 'Türkçe', flag: '🇹🇷', markets: 'Turkey', ascLocales: ['tr'] },
    { code: 'nl', name: 'Nederlands', flag: '🇳🇱', markets: 'Netherlands, Belgium', ascLocales: ['nl-NL'] },
    { code: 'pl', name: 'Polski', flag: '🇵🇱', markets: 'Poland', ascLocales: ['pl'] },
] as const;

/** Read fresh each time: a language added while the admin runs shows up without a restart. */
function webQuizLangs() {
    const src = fs.readFileSync(path.join(SITES.quiz!.dir, 'src/i18n.ts'), 'utf-8');
    const m = /export const LANGS[^=]*=\s*\[([^\]]*)\]/.exec(src);
    return m ? [...m[1]!.matchAll(/"([a-z]{2})"/g)].map((x) => x[1]!) : QUIZ_LANGS;
}
function iosQuizLangs() {
    const f = path.join(QUIZ_IOS, 'Hellal/Engine/Content.swift');
    if (!fs.existsSync(f)) return [];
    const m = /enum Lang\b[^{]*\{\s*case ([a-z, ]+)/.exec(fs.readFileSync(f, 'utf-8'));
    return m ? m[1]!.split(',').map((x) => x.trim()).filter(Boolean) : [];
}
const storeLocale = (lang: string) => path.join(IOS_LOCALES, `${lang}.json`);

function quizLangStatus(lang: string) {
    return { web: webQuizLangs().includes(lang), ios: iosQuizLangs().includes(lang), store: fs.existsSync(storeLocale(lang)) };
}

/** Every candidate and current language: where it is, and how much of the bank it translates. */
function quizLanguages() {
    const bank = readJson<(BankRow | null)[]>(quizFile('bank'));
    const rows = bank.filter(Boolean).length;
    const skip = quizSkipped();
    const web = webQuizLangs(), ios = iosQuizLangs();
    const codes = [...new Set([...QUIZ_LANG_CANDIDATES.map((c) => c.code), ...web, ...ios])];
    const iosBundled = (l: string) => {
        const f = path.join(QUIZ_IOS, `Hellal/Resources/Content/${l}.json`);
        if (!fs.existsSync(f)) return null;
        try { return { bank: readJson<{ bank: unknown[] }>(f).bank.length, at: fs.statSync(f).mtimeMs }; } catch { return null; }
    };
    const languages = codes.map((code, rank) => {
        const c = QUIZ_LANG_CANDIDATES.find((x) => x.code === code);
        let translated = null;
        if (code === 'ar') translated = { done: rows, skipped: 0, todo: 0 };
        else if (fs.existsSync(quizFile(code))) {
            const t = readJson<{ bank: TRow[] }>(quizFile(code)).bank;
            const done = t.filter(Boolean).length, skipped = skip[code]?.size ?? 0;
            translated = { done, skipped, todo: Math.max(0, rows - done - skipped) };
        }
        let store = null;
        if (fs.existsSync(storeLocale(code))) {
            try { store = readJson<Record<string, unknown>>(storeLocale(code)); } catch (e) { store = { error: (e as Error).message }; }
        }
        return {
            code, rank: c ? rank + 1 : null, name: c?.name ?? code, flag: c?.flag ?? '🏳️', markets: c?.markets ?? '', ascLocales: (store?.ascLocales as string[]) ?? c?.ascLocales ?? [],
            web: web.includes(code), ios: ios.includes(code), store, translated, bundled: iosBundled(code),
        };
    });
    const ver = fs.existsSync(path.join(QUIZ_IOS, 'project.yml')) ? fs.readFileSync(path.join(QUIZ_IOS, 'project.yml'), 'utf-8') : '';
    const git = fs.existsSync(QUIZ_IOS) ? gitIn(QUIZ_IOS, 'status', '--porcelain') : null;
    const cats: Record<string, number> = {};
    for (const r of bank) if (r) cats[r[0]] = (cats[r[0]] ?? 0) + 1;
    return {
        rows, size: bank.length, cats, languages,
        ios: {
            dir: QUIZ_IOS, exists: fs.existsSync(QUIZ_IOS),
            version: /MARKETING_VERSION: "([^"]+)"/.exec(ver)?.[1] ?? null, build: /CURRENT_PROJECT_VERSION: "([^"]+)"/.exec(ver)?.[1] ?? null,
            changes: git?.ok ? git.out.split('\n').filter(Boolean).length : null,
            last: fs.existsSync(QUIZ_IOS) ? gitIn(QUIZ_IOS, 'log', '-1', '--format=%h %s (%cr)').out.trim() : '',
        },
        limits: { name: 30, subtitle: 30, keywords: 100, promo: 170, description: 4000, whatsNew: 4000, iapName: 35, iapDescription: 55, gameCenter: 64 },
    };
}

/** Opens the iOS project in Xcode (or its folder in Finder). */
function openIos(body: Body) {
    const what = str(body.what);
    const target = what === 'finder' ? QUIZ_IOS : what === 'locales' ? IOS_LOCALES : path.join(QUIZ_IOS, 'Hellal.xcodeproj');
    if (!fs.existsSync(target)) throw new HttpError(404, `${target} not found${what ? '' : ' — run xcodegen generate in the iOS repo'}`);
    Bun.spawn(['open', target]);
    return { ok: true };
}

/** Quotes authors with no biography yet, most quoted first. */
function bioCandidates() {
    const have = new Set(readJson<{ slug: string }[]>(BIOS_JSON).map((a) => a.slug));
    return quoteAuthors().filter((a) => !have.has(a.slug)).map((a) => ({ slug: a.slug, name: a.name, quotes: quoteCount(a) })).sort((x, y) => y.quotes - x.quotes);
}

// The famous-book skill's list (../elhellal-books/.claude/skills/famous-book/famous-books.json): the
// starting 50 plus every other book it adds. Each gets its progress across the three sites.
const FAMOUS_JSON = path.join(SITES.books!.dir, '.claude/skills/famous-book/famous-books.json');
interface FamousEntry { title: string; author: string; slug?: string; authorSlug?: string; addedAt?: string }

/** Same folding as the skill's list.mjs: no diacritics/tatweel, one alef, ة→ه, ى→ي, letters and digits only. */
const foldTitle = (s: unknown) => str(s).normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

function famousBooks() {
    if (!fs.existsSync(FAMOUS_JSON)) return [];
    const has = (f: string) => fs.existsSync(f);
    const quoteBooks = has(QUOTES_JSON) ? quoteAuthors().flatMap((a) => a.books.map((b) => ({ ...b, author: a }))) : [];
    const catalog = has(BOOKS_JSON) ? readJson<{ slug: string; title: string; quotesSlug?: string; authorSlug?: string }[]>(BOOKS_JSON) : [];
    const bios = new Set(has(BIOS_JSON) ? readJson<{ slug: string }[]>(BIOS_JSON).map((a) => a.slug) : []);
    return readJson<FamousEntry[]>(FAMOUS_JSON).map((e) => {
        // Recorded slug first; otherwise a book already on the sites under the same title.
        const qb = quoteBooks.find((b) => b.slug === e.slug) ?? quoteBooks.find((b) => foldTitle(b.title) === foldTitle(e.title));
        const slug = qb?.slug ?? e.slug;
        const entry = catalog.find((b) => (slug && (b.quotesSlug === slug || b.slug === slug)) || foldTitle(b.title) === foldTitle(e.title));
        const md = entry ? path.join(SUMMARIES_DIR, `${entry.slug}.md`) : '';
        const authorSlug = qb?.author.slug ?? e.authorSlug ?? entry?.authorSlug;
        return {
            title: e.title,
            author: e.author,
            slug,
            addedAt: e.addedAt,
            quotes: qb?.quotes.length ?? 0,
            summaryWords: md && has(md) ? fs.readFileSync(md, 'utf-8').split(/\s+/).filter(Boolean).length : 0,
            inCatalog: !!entry,
            biography: !!authorSlug && bios.has(authorSlug),
        };
    });
}

/** "<first> — then …, one at a time, for each of: a, b" for a skill that takes one item per run. */
function oneByOne(skill: string, items: string[], noun: string, tail = '') {
    const [first, ...rest] = items;
    return `/${skill} ${first}${tail}` + (rest.length ? ` — then do the same, one ${noun} at a time (each its own full run of the skill), for each of: ${rest.map((x) => `«${x}»`).join('، ')}.` : '');
}

/** Bulk runs from the Trending tab: keywords people are searching for in Arab countries today. */
const TRENDING_NOTE = 'These come from today\'s trending searches in Arab countries (the admin\'s Trending tab), so a keyword may be misspelled, be a nickname, or not be what it seems. Skip any that doesn\'t fit (say why in one line) and carry on with the rest; one failure must not stop the batch. Finish with a short report: done, skipped (and why).';

const AI_TASKS: Record<string, Record<string, AiTask>> = {
    books: {
        trending: {
            label: 'Add trending books',
            prompt: (x) => {
                if (!x.names.length) throw new HttpError(400, 'Pick at least one book');
                return [
                    oneByOne('famous-book', x.names, 'book', ` ${x.count}`),
                    TRENDING_NOTE,
                    'Skip a keyword that is not a book (a person, a film or series that isn\'t based on a book, a news event), or whose book you cannot find on Goodreads. When it names an author rather than a book, use that author\'s best-known book. Skip books already on books.elhellal.com.',
                ].join(' ');
            },
        },
        summaries: { label: 'Write book summaries', prompt: (x) => `/long-form-summary ${x.target || x.count}` },
        famous: {
            label: 'Add a famous book',
            prompt: (x) => {
                if (!x.target) throw new HttpError(400, 'Give a book title or Goodreads book URL');
                return `/famous-book ${x.target} ${x.count}`;
            },
        },
    },
    biographies: {
        trending: {
            label: 'Write trending biographies',
            prompt: (x) => {
                if (!x.names.length) throw new HttpError(400, 'Pick at least one name');
                return [
                    oneByOne('write-biography', x.names, 'person'),
                    TRENDING_NOTE,
                    'Follow the skill\'s section on people who aren\'t quotes authors. Skip anyone who already has a biography in src/data/authors.json.',
                ].join(' ');
            },
        },
        biography: {
            label: 'Write biographies',
            prompt: (x) => {
                const names = x.target ? [x.target] : bioCandidates().slice(0, x.count).map((a) => a.slug);
                if (!names.length) throw new HttpError(400, 'Every quotes author already has a biography');
                const [first, ...rest] = names;
                return rest.length ? `/write-biography ${first} — then do the same, one author at a time, for each of: ${rest.join(', ')}` : `/write-biography ${first}`;
            },
        },
    },
    quiz: {
        // ../elhellal-quiz-ios/.claude/skills/topic-pack: a topic, or a theme drawn from trending keywords.
        pack: {
            label: 'Make a topic pack',
            dir: QUIZ_IOS,
            prompt: (x) => {
                const opts = `${x.langs.length ? ` --langs ${x.langs.join(',')}` : ''} --count ${x.count}`;
                if (x.topic) return `/topic-pack ${x.topic}${opts}`;
                return `/topic-pack --trends${x.names.length ? ` ${x.names.join(', ')}` : ''}${opts}`;
            },
        },
        // ../elhellal-quiz-ios/.claude/skills/journey-unit: writes journey/drafts/<lang>-….json, reviewed in Quiz → Journey.
        journey: {
            label: 'Draft a Journey unit',
            dir: QUIZ_IOS,
            prompt: (x) => {
                const lang = journeyLang(x.lang);
                if (x.target) {
                    if (!journeySource(lang).chapters.some((c) => (x.cat === 'puzzles' && c.id === x.target) || c.units.some((u) => u.id === x.target))) throw new HttpError(404, `Unit ${x.target} not found`);
                    if (x.cat === 'puzzles') return `/journey-unit ${lang} puzzles ${x.target} --count ${Math.min(12, x.count)}`;
                    return `/journey-unit ${lang} more ${x.target}${x.topic ? ` ${x.topic}` : ''} --count ${x.count}`;
                }
                if (!x.topic) throw new HttpError(400, 'Type a topic for the unit');
                const chapter = journeySource(lang).chapters.find((c) => c.id === x.name)?.id;
                return `/journey-unit ${lang} new ${x.topic}${chapter ? ` --chapter ${chapter}` : ''} --count ${x.count}`;
            },
        },
        // ../elhellal-quiz-ios/.claude/skills/journey-chapter: chapter ideas (journey/ideas/<lang>.json), then one as a draft.
        'journey-ideas': {
            label: 'Suggest Journey chapters',
            dir: QUIZ_IOS,
            prompt: (x) => `/journey-chapter ${journeyLang(x.lang)} suggest --count ${Math.min(10, x.count)}${x.topic ? ` ${x.topic}` : ''}`,
        },
        'journey-chapter': {
            label: 'Write a Journey chapter',
            dir: QUIZ_IOS,
            prompt: (x) => {
                const lang = journeyLang(x.lang);
                if (x.target && !journeyIdeas(lang).some((i) => i.id === x.target)) throw new HttpError(404, `Idea ${x.target} not found`);
                if (!x.target && !x.topic) throw new HttpError(400, 'Type a topic for the chapter');
                return `/journey-chapter ${lang} write ${x.target ? `--idea ${x.target}` : x.topic} --count ${Math.min(40, x.count)}`;
            },
        },
        questions: { label: 'Generate questions', prompt: (x) => `/add-questions ${x.count} ${x.cat || 'any'}${x.topic ? ` ${x.topic}` : ''}` },
        storetext: {
            label: 'Write App Store text',
            prompt: (x) => {
                if (!/^[a-z]{2}$/.test(x.lang)) throw new HttpError(400, 'Pick a language');
                const file = `../elhellal-quiz-ios/AppStore/locales/${x.lang}.json`;
                return [
                    `Follow step 3 ("App Store listing") of .claude/skills/add-language/SKILL.md for the language "${x.lang}"${x.name ? ` (${x.name})` : ''}.`,
                    fs.existsSync(storeLocale(x.lang)) ? `${file} already exists: improve it in place (keep what is good, fix anything over a limit, sharpen the keywords for that market).` : `Write ${file}.`,
                    x.topic ? `The user's notes: ${x.topic}` : '',
                    'Only touch that one file; check every character limit with Node before finishing.',
                ].filter(Boolean).join(' ');
            },
        },
        translate: {
            label: 'Translate questions',
            prompt: (x) => {
                if (!QUIZ_LANG_FILES.includes(x.lang)) throw new HttpError(400, `Pick one of ${QUIZ_LANG_FILES.join(', ')}`);
                return `/translate-quiz ${x.lang} ${x.count}`;
            },
        },
        language: {
            label: 'Add a language',
            prompt: (x) => {
                if (!/^[a-z]{2}$/.test(x.lang)) throw new HttpError(400, 'Language code must be 2 lowercase letters (ISO 639-1), e.g. fr');
                const status = quizLangStatus(x.lang);
                const targets = (x.targets.length ? x.targets : ['web', 'ios', 'store']).filter((t) => !status[t as keyof typeof status]);
                if (!targets.length) throw new HttpError(409, `${x.lang} is already done for ${x.targets.length ? x.targets.join(', ') : 'the website, the iOS app and the App Store text'}`);
                if (targets.includes('ios') && !status.web && !targets.includes('web')) throw new HttpError(400, 'The iOS app needs the website language first');
                const name = x.name || QUIZ_LANG_CANDIDATES.find((c) => c.code === x.lang)?.name || '';
                return `/add-language ${x.lang}${name ? ` ${name}` : ''} ${targets.join(',')}`;
            },
        },
    },
};
const AI_MODELS = ['', 'opus', 'sonnet', 'haiku'];

function aiInfo() {
    let bios: ReturnType<typeof bioCandidates> = [];
    try { bios = bioCandidates(); } catch {}
    return {
        tasks: Object.fromEntries(Object.entries(AI_TASKS).map(([site, tasks]) => [site, Object.entries(tasks).map(([key, t]) => ({ key, label: t.label }))])),
        models: AI_MODELS,
        bioCandidates: bios.slice(0, 60),
        bioMissing: bios.length,
        famous: (() => { try { return famousBooks(); } catch { return []; } })(),
        quiz: { langs: QUIZ_LANG_FILES, allLangs: QUIZ_LANGS, cats: QUIZ_CATS },
    };
}

function runAi(body: Body) {
    const s = site(body.site);
    const taskName = str(body.task);
    const task = AI_TASKS[s.name]?.[taskName];
    if (!task) throw new HttpError(400, `Unknown AI task ${taskName}`);
    const i = (body.input ?? {}) as Body;
    // Free text ends up in a prompt (and, for Terminal, a shell line): one line, bounded.
    const text = (v: unknown, max = 200) => str(v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
    const count = Number(i.count) || 0;
    const input: AiInput = {
        count: Math.min(200, Math.max(1, Math.round(count || 5))),
        target: text(i.target),
        cat: QUIZ_CATS.includes(str(i.cat)) || (taskName === 'journey' && i.cat === 'puzzles') ? str(i.cat) : '',
        topic: text(i.topic),
        lang: text(i.lang, 2).toLowerCase(),
        name: text(i.name, 40),
        names: [...new Set((Array.isArray(i.names) ? i.names : []).map((n) => text(n, 120)).filter(Boolean))].slice(0, 30),
        targets: (Array.isArray(i.targets) ? i.targets : []).map(str).filter((t) => ['web', 'ios', 'store'].includes(t)),
        langs: [...new Set((Array.isArray(i.langs) ? i.langs : []).map(str).filter((l) => PACK_LANGS.includes(l)))],
    };
    const prompt = task.prompt(input);
    const model = str(body.model);
    if (!AI_MODELS.includes(model)) throw new HttpError(400, `model must be one of ${AI_MODELS.filter(Boolean).join(', ')}`);
    // The skills read and write each other's data (a famous book touches quotes, books and biographies;
    // a quiz language also goes into the iOS app).
    // A topic pack (run in the iOS repo) reads the quiz bank's skill and elhellal's trending keywords (.trends/).
    const dir = task.dir ?? s.dir;
    const addDirs = [SITES.quotes!.dir, SITES.books!.dir, SITES.biographies!.dir, ...(s.name === 'quiz' ? [QUIZ_IOS, s.dir] : []), ...(task.dir ? [ROOT] : [])]
        .filter((d) => d !== dir).flatMap((d) => ['--add-dir', d]);
    if (str(body.where) === 'terminal') return openClaude(prompt, [...addDirs.map(shellQuote), ...(model ? ['--model', model] : [])], dir);
    if (sitesSlot.proc) throw new HttpError(409, `${sitesSlot.job?.mode} is already running`);
    const cmd = [BUN, path.join(ROOT, 'scripts/lib/claude-run.ts'), '--cwd', dir, ...addDirs, ...(model ? ['--model', model] : []), '--', prompt];
    return startCommand(sitesSlot, cmd, `claude -p ${shellQuote(prompt)}`, { mode: `${s.name}:ai-${taskName}`, scopes: [s.name] }, dir);
}

// ─── Functional-food leads ────────────────────────────────────────────────────
// news-medical.net "Functional Food" items queued by the abderahmane blog's
// /functional-food-leads skill (../abderahmane/.claude/skills/functional-food-leads).
// Writing and X publishing open an interactive Claude Code session in Terminal,
// so tools are approved as usual and the skill asks before posting to X. Leads,
// the articles they produced, deploys and X links are managed here directly.

const BLOG_DIR = siteDir('abderahmane');
const BLOG_URL = 'https://abderahmane.elhellal.com';
const LEADS_DIR = path.join(BLOG_DIR, '.claude/skills/functional-food-leads');
const LEADS_JSON = path.join(LEADS_DIR, 'leads.json');
const BLOG_ARTICLES = 'src/content/article';
const LEAD_STATUSES = ['pending', 'written', 'published', 'skipped'] as const;
const LEAD_URL_RE = /^https:\/\/www\.news-medical\.net\/news\/(\d{8})\/[^\s"'<>]+\.aspx$/;
const BLOG_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const leadSlot: Slot = { job: null, proc: null };

interface Lead {
    title: string;
    url: string;
    date: string;
    status: (typeof LEAD_STATUSES)[number];
    slug: string | null;
    x_url?: string;
}

const readLeads = () => readJson<Lead[]>(LEADS_JSON);
const articleFile = (slug: string) => path.join(BLOG_DIR, BLOG_ARTICLES, `${slug}.md`);

function blogSlug(v: unknown) {
    const slug = str(v);
    if (!BLOG_SLUG_RE.test(slug)) throw new HttpError(400, 'Invalid slug');
    return slug;
}

function leadByUrl(leads: Lead[], url: unknown) {
    const lead = leads.find((l) => l.url === str(url));
    if (!lead) throw new HttpError(404, 'Lead not found');
    return lead;
}

function leadUrls(leads: Lead[], v: unknown) {
    const urls = ids(v);
    if (!urls.size) throw new HttpError(400, 'Pick at least one lead');
    const picked = leads.filter((l) => urls.has(l.url));
    if (picked.length !== urls.size) throw new HttpError(404, 'Some leads were not found — reload');
    return picked;
}

function articleInfo(slug: string) {
    const file = articleFile(slug);
    if (!fs.existsSync(file)) return null;
    const text = fs.readFileSync(file, 'utf-8');
    const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
    const field = (k: string) => {
        const m = fm && new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(fm[1]!);
        return m ? m[1]!.trim().replace(/^"(.*)"$/, '$1') : '';
    };
    const body = fm ? text.slice(fm[0].length) : text;
    return {
        title: field('title'),
        description: field('description'),
        pubDate: field('pubDate'),
        thumb: field('thumb') || null,
        draft: field('draft') === 'true',
        words: body.split(/\s+/).filter(Boolean).length,
        modified: fs.statSync(file).mtimeMs,
    };
}

/** Which article files are on origin/main, and which differ from HEAD (new, edited or deleted). */
function blogGitState() {
    const onMain = new Set(gitIn(BLOG_DIR, 'ls-tree', '-r', '--name-only', 'origin/main', '--', BLOG_ARTICLES).out.split('\n').filter(Boolean));
    const changed = new Map<string, string>();
    for (const entry of gitIn(BLOG_DIR, 'status', '--porcelain', '-z', '--untracked-files=all', '--', BLOG_ARTICLES).out.split('\0')) {
        if (entry) changed.set(entry.slice(3), entry.slice(0, 2).trim());
    }
    return { onMain, changed };
}

function listLeads(params: URLSearchParams) {
    if (!fs.existsSync(LEADS_JSON)) throw new HttpError(404, `${LEADS_JSON} not found`);
    const leads = readLeads();
    const status = params.get('status') ?? '';
    const q = (params.get('q') ?? '').trim().toLowerCase();
    const counts: Record<string, number> = Object.fromEntries(LEAD_STATUSES.map((s) => [s, 0]));
    for (const l of leads) counts[l.status] = (counts[l.status] ?? 0) + 1;
    const git = blogGitState();
    const matches = leads
        .map((lead, i) => ({ lead, n: i + 1 }))
        .filter(({ lead }) => (!status || lead.status === status) && (!q || `${lead.title} ${lead.slug ?? ''} ${lead.url}`.toLowerCase().includes(q)));
    const page = Math.max(1, Number(params.get('page')) || 1);
    const items = matches.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(({ lead, n }) => {
        const rel = lead.slug ? `${BLOG_ARTICLES}/${lead.slug}.md` : '';
        return {
            ...lead,
            n,
            article: lead.slug ? articleInfo(lead.slug) : null,
            onMain: rel ? git.onMain.has(rel) : false,
            change: rel ? git.changed.get(rel) ?? null : null,
        };
    });
    return {
        counts,
        total: matches.length,
        page,
        pages: Math.max(1, Math.ceil(matches.length / PAGE_SIZE)),
        items,
        savedPages: fs.existsSync(path.join(LEADS_DIR, 'pages')) ? fs.readdirSync(path.join(LEADS_DIR, 'pages')).filter((f) => f.endsWith('.html')).length : 0,
        blogUrl: BLOG_URL,
    };
}

/** Every blog article for the Sites tab, newest first, with its git state. */
function listBlogArticles(params: URLSearchParams) {
    const dir = path.join(BLOG_DIR, BLOG_ARTICLES);
    const q = (params.get('q') ?? '').trim().toLowerCase();
    const git = blogGitState();
    const leadSlugs = new Set(fs.existsSync(LEADS_JSON) ? readLeads().map((l) => l.slug).filter(Boolean) : []);
    const slugs = new Set(fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)));
    // Deleted but not yet committed articles still show, so they can be deployed.
    for (const rel of git.changed.keys()) if (rel.endsWith('.md') && !fs.existsSync(path.join(BLOG_DIR, rel))) slugs.add(path.basename(rel, '.md'));
    const all = [...slugs].map((slug) => {
        const rel = `${BLOG_ARTICLES}/${slug}.md`;
        return { slug, article: articleInfo(slug), onMain: git.onMain.has(rel), change: git.changed.get(rel) ?? null, lead: leadSlugs.has(slug) };
    });
    const matches = all
        .filter((x) => !q || `${x.slug} ${x.article?.title ?? ''} ${x.article?.description ?? ''}`.toLowerCase().includes(q))
        .sort((a, b) => Number(!!b.change) - Number(!!a.change) || (b.article?.pubDate ?? '').localeCompare(a.article?.pubDate ?? ''));
    const page = Math.max(1, Number(params.get('page')) || 1);
    return {
        total: matches.length,
        changed: all.filter((x) => x.change).length,
        page,
        pages: Math.max(1, Math.ceil(matches.length / PAGE_SIZE)),
        items: matches.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
        blogUrl: BLOG_URL,
    };
}

function setLeadStatus(body: Body) {
    const status = str(body.status) as Lead['status'];
    if (status !== 'pending' && status !== 'skipped') throw new HttpError(400, 'status must be pending or skipped');
    const leads = readLeads();
    const picked = leadUrls(leads, body.urls);
    const withArticle = picked.find((l) => l.slug && fs.existsSync(articleFile(l.slug)));
    if (withArticle) throw new HttpError(409, `"${withArticle.title}" has an article — remove the article first`);
    for (const l of picked) {
        l.status = status;
        l.slug = null;
        delete l.x_url;
    }
    writeJson(LEADS_JSON, leads);
    return { changed: picked.length };
}

function addLead(body: Body) {
    const url = str(body.url).trim().replace(/[?#].*$/, '');
    const m = LEAD_URL_RE.exec(url);
    if (!m) throw new HttpError(400, 'Expected a https://www.news-medical.net/news/YYYYMMDD/….aspx URL');
    const leads = readLeads();
    if (leads.some((l) => l.url === url)) throw new HttpError(409, 'That lead is already in the list');
    const d = m[1]!;
    const fromUrl = decodeURIComponent(url.split('/').pop()!.replace(/\.aspx$/, '')).replace(/-/g, ' ');
    leads.push({ title: str(body.title).trim() || fromUrl, url, date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, status: 'pending', slug: null });
    leads.sort((a, b) => b.date.localeCompare(a.date));
    writeJson(LEADS_JSON, leads);
    return { ok: true };
}

function removeLeads(body: Body) {
    const leads = readLeads();
    const picked = new Set(leadUrls(leads, body.urls));
    const withArticle = [...picked].find((l) => l.slug && fs.existsSync(articleFile(l.slug)));
    if (withArticle) throw new HttpError(409, `"${withArticle.title}" has an article — remove the article first`);
    writeJson(LEADS_JSON, leads.filter((l) => !picked.has(l)));
    return { removed: picked.size };
}

function runLeadScrape() {
    if (leadSlot.proc) throw new HttpError(409, `${leadSlot.job?.mode} is already running`);
    const pages = fs.existsSync(path.join(LEADS_DIR, 'pages'));
    const args = pages ? ['--html-dir', 'pages'] : [];
    return startCommand(leadSlot, ['python3', 'scrape.py', ...args], ['python3 scrape.py', ...args].join(' '), { mode: 'scrape', scopes: [] }, LEADS_DIR);
}

function runBlogBuild() {
    if (leadSlot.proc) throw new HttpError(409, `${leadSlot.job?.mode} is already running`);
    return startCommand(leadSlot, [BUN, 'run', 'build'], 'bun run build', { mode: 'build', scopes: [] }, BLOG_DIR);
}

/** Commits just this article's file (new, edited or deleted) and pushes main, which deploys the blog. */
function deployArticle(body: Body) {
    if (leadSlot.proc) throw new HttpError(409, `${leadSlot.job?.mode} is already running`);
    const slug = blogSlug(body.slug);
    const rel = `${BLOG_ARTICLES}/${slug}.md`;
    const branch = gitIn(BLOG_DIR, 'branch', '--show-current').out.trim();
    if (branch !== 'main') throw new HttpError(409, `The blog repo is on ${branch || 'a detached HEAD'}, not main`);
    if (!blogGitState().changed.has(rel)) throw new HttpError(400, 'Nothing to deploy — the article matches the last commit');
    const exists = fs.existsSync(articleFile(slug));
    const message = str(body.message).trim() || (exists ? `Add new article ${slug}` : `Remove article ${slug}`);
    return startCommand(
        leadSlot,
        ['sh', '-c', 'git add -A -- "$1" && git commit -m "$2" -- "$1" && git push origin main', 'sh', rel, message],
        `git add -A -- ${rel} && git commit -m ${JSON.stringify(message)} && git push origin main`,
        { mode: `deploy ${slug}`, scopes: [slug] },
        BLOG_DIR,
    );
}

async function checkLive(params: URLSearchParams) {
    const slug = blogSlug(params.get('slug'));
    const info = articleInfo(slug);
    if (!info) throw new HttpError(404, 'No article file');
    const url = `${BLOG_URL}/article/${slug}/`;
    // The site answers 200 with a generic page for any path, so look for the title.
    const html = await fetch(url, { headers: { 'cache-control': 'no-cache' } }).then((r) => r.text()).catch(() => '');
    return { url, live: !!info.title && html.includes(info.title) };
}

function readBlogArticle(params: URLSearchParams) {
    const slug = blogSlug(params.get('slug'));
    if (!fs.existsSync(articleFile(slug))) throw new HttpError(404, 'No article file');
    return { text: fs.readFileSync(articleFile(slug), 'utf-8'), path: `${BLOG_ARTICLES}/${slug}.md` };
}

function saveBlogArticle(body: Body) {
    const slug = blogSlug(body.slug);
    if (!fs.existsSync(articleFile(slug))) throw new HttpError(404, 'No article file');
    const text = str(body.text).replace(/\r\n/g, '\n');
    if (!/^---\n[\s\S]*?\ntitle:[\s\S]*?\n---\n/.test(text)) throw new HttpError(400, 'The file must start with a --- frontmatter block that has a title');
    fs.writeFileSync(articleFile(slug), text.endsWith('\n') ? text : text + '\n');
    return { ok: true };
}

/** Deletes the article file and puts its lead back to pending or skipped. Deploy afterwards to take it off the site. */
function removeBlogArticle(body: Body) {
    const slug = blogSlug(body.slug);
    if (str(body.confirm) !== slug) throw new HttpError(400, 'Removal not confirmed');
    const status = str(body.status) === 'skipped' ? 'skipped' : 'pending';
    const leads = readLeads();
    const lead = leads.find((l) => l.slug === slug);
    if (fs.existsSync(articleFile(slug))) fs.rmSync(articleFile(slug));
    if (lead) {
        lead.status = status;
        lead.slug = null;
        delete lead.x_url;
        writeJson(LEADS_JSON, leads);
    }
    return { ok: true, live: gitIn(BLOG_DIR, 'cat-file', '-e', `origin/main:${BLOG_ARTICLES}/${slug}.md`).ok };
}

function setXUrl(body: Body) {
    const leads = readLeads();
    const lead = leadByUrl(leads, body.url);
    const x = str(body.x_url).trim();
    if (!x) {
        delete lead.x_url;
        if (lead.status === 'published') lead.status = 'written';
    } else {
        if (!/^https:\/\/(x|twitter)\.com\/\w+\/(status|article)\/\d+/.test(x)) throw new HttpError(400, 'Expected an x.com post or article URL');
        if (!lead.slug) throw new HttpError(400, 'This lead has no article yet');
        lead.x_url = x;
        lead.status = 'published';
    }
    writeJson(LEADS_JSON, leads);
    return { ok: true };
}

/** The skill's X paste step: the built <article> as rich text on the clipboard, plus the blog link. */
function copyForX(body: Body) {
    const slug = blogSlug(body.slug);
    const built = path.join(BLOG_DIR, 'dist/article', slug, 'index.html');
    if (!fs.existsSync(built)) throw new HttpError(400, 'Not built yet — run "Build blog" first');
    if (fs.statSync(built).mtimeMs < fs.statSync(articleFile(slug)).mtimeMs) throw new HttpError(400, 'The article changed since the last build — run "Build blog" first');
    const article = /<article[\s\S]*?<\/article>/.exec(fs.readFileSync(built, 'utf-8'))?.[0];
    if (!article) throw new HttpError(500, 'No <article> in the built page');
    const clean = article
        .replace(/<(script|style)[\s\S]*?<\/\1>/g, '')
        .replace(/\s(?:class|style|id|data-[\w-]+)=("[^"]*"|'[^']*')/g, '');
    const link = `${BLOG_URL}/article/${slug}`;
    const html = `<html dir="rtl"><meta charset="utf-8"><body>${clean}<p>نُشر أولا على مدونتي: ${link}</p></body></html>`;
    const rtf = Bun.spawnSync(['textutil', '-convert', 'rtf', '-format', 'html', '-stdin', '-stdout'], { stdin: Buffer.from(html) });
    if (rtf.exitCode !== 0) throw new HttpError(500, rtf.stderr.toString() || 'textutil failed');
    const copy = Bun.spawnSync(['pbcopy', '-Prefer', 'rtf'], { stdin: rtf.stdout });
    if (copy.exitCode !== 0) throw new HttpError(500, 'pbcopy failed');
    return { ok: true, thumb: articleInfo(slug)?.thumb ?? null };
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Opens Terminal on a repo (the blog by default) running an interactive `claude <prompt>`. */
function openClaude(prompt: string, flags: string[] = [], dir = BLOG_DIR) {
    // Prompt first: variadic flags (--add-dir <directories...>) would swallow a prompt after them.
    const command = `cd ${shellQuote(dir)} && claude ${shellQuote(prompt)} ${flags.join(' ')}`.replace(/ {2,}/g, ' ').trimEnd();
    const script = `tell application "Terminal"\nactivate\ndo script "${command.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"\nend tell`;
    const res = Bun.spawnSync(['osascript', '-e', script]);
    if (res.exitCode !== 0) throw new HttpError(500, res.stderr.toString() || 'Could not open Terminal');
    return { ok: true, command };
}

function writeLeads(body: Body) {
    const picked = leadUrls(readLeads(), body.urls);
    const taken = picked.find((l) => l.slug && fs.existsSync(articleFile(l.slug)));
    if (taken) throw new HttpError(409, `"${taken.title}" already has an article`);
    const [first, ...rest] = picked.map((l) => l.url);
    const prompt = rest.length
        ? `/functional-food-leads write ${first} — then run Mode write the same way, one at a time, for each of these leads too: ${rest.join(' ')}`
        : `/functional-food-leads write ${first}`;
    return openClaude(prompt);
}

function publishLead(body: Body) {
    const slug = blogSlug(body.slug);
    if (!fs.existsSync(articleFile(slug))) throw new HttpError(404, 'No article file');
    return openClaude(`/functional-food-leads publish ${slug}`, ['--chrome']);
}

function leadJob(params: URLSearchParams) {
    return { job: leadSlot.job ? publicJob(leadSlot.job, Number(params.get('from')) || 0) : null };
}

// ─── Stats ────────────────────────────────────────────────────────────────────
// Everything is by created_at (the post's publish date): the catalog doesn't
// record when an article was imported.

const DAY = 86_400_000;

/** Monday of the article's week, YYYY-MM-DD. */
function weekOf(date: string) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
}

let mostReadCache: { at: number; value: unknown } | null = null;

/** The views worker's leaderboard, mapped to titles. */
async function mostRead() {
    if (mostReadCache && Date.now() - mostReadCache.at < 60_000) return mostReadCache.value;
    let value: unknown;
    try {
        const res = await fetch(`${SITE}/api/most-read?limit=25`, { signal: AbortSignal.timeout(6000) });
        const body = (await res.json()) as { items?: { slug: string; count: number }[] };
        const bySlug = new Map(rows().map((r) => [r.article.slug, r]));
        value = {
            items: (body.items ?? []).map((e) => {
                const r = bySlug.get(e.slug);
                return { ...e, title: r?.article.title, screen_name: r?.article.screen_name, category: r?.category };
            }),
        };
    } catch (err) {
        value = { error: `Could not reach ${SITE}/api/most-read: ${err}` };
    }
    mostReadCache = { at: Date.now(), value };
    return value;
}

async function statsDashboard() {
    const now = Date.now();
    const todayStr = today();
    const blogSlugs = new Set(registeredBlogs().map((b) => b.slug));
    const sourceOf = (a: Article) => {
        if (blogSlugs.has(a.screen_name)) return 'blogs';
        const host = URL.parse(a.url ?? '')?.hostname ?? '';
        return host === 'substack.com' || host.endsWith('.substack.com') ? 'substack' : 'other';
    };
    const ago = (date: string) => (now - Date.parse(`${date}T00:00:00Z`)) / DAY;

    const WEEKS = 26;
    const firstWeek = weekOf(new Date(now - (WEEKS - 1) * 7 * DAY).toISOString().slice(0, 10));
    const weeks = new Map<string, { week: string; total: number; substack: number; blogs: number; other: number }>();
    for (let i = 0; i < WEEKS; i++) {
        const week = new Date(Date.parse(`${firstWeek}T00:00:00Z`) + i * 7 * DAY).toISOString().slice(0, 10);
        weeks.set(week, { week, total: 0, substack: 0, blogs: 0, other: 0 });
    }
    const sources = { substack: { total: 0, last30: 0, authors: new Set<string>() }, blogs: { total: 0, last30: 0, authors: new Set<string>() }, other: { total: 0, last30: 0, authors: new Set<string>() } };
    const categories = new Map<string, { category: string; title: string; total: number; last7: number; last30: number }>();
    const authors = new Map<string, { screen_name: string; total: number; last90: number; latest: string; source: string; image?: string | undefined }>();
    let future = 0;

    for (const cat of data.articles) categories.set(cat.category, { category: cat.category, title: cat.title, total: 0, last7: 0, last30: 0 });
    for (const r of rows()) {
        const a = r.article;
        const src = sourceOf(a);
        const valid = DATE_RE.test(a.created_at ?? '');
        const age = valid ? ago(a.created_at) : Infinity;
        if (valid && a.created_at > todayStr) future++;
        const c = categories.get(r.category)!;
        c.total++;
        if (age < 7) c.last7++;
        if (age < 30) c.last30++;
        sources[src].total++;
        sources[src].authors.add(a.screen_name);
        if (age < 30) sources[src].last30++;
        const w = valid ? weeks.get(weekOf(a.created_at)) : undefined;
        if (w) {
            w.total++;
            w[src]++;
        }
        let au = authors.get(a.screen_name);
        if (!au) authors.set(a.screen_name, (au = { screen_name: a.screen_name, total: 0, last90: 0, latest: '', source: src }));
        au.total++;
        if (age < 90) au.last90++;
        if (valid && a.created_at > au.latest) au.latest = a.created_at;
        au.image ??= a.profile_image_url_https;
    }

    // Written on elhellal: reader articles (/write/), house personas, personal blogs.
    const native = { total: 0, last30: 0, byOrigin: {} as Record<string, { total: number; last30: number; last7: number }>, weeks: [...weeks.keys()].map((week) => ({ week, total: 0 })) };
    const nativeWeeks = new Map(native.weeks.map((w) => [w.week, w]));
    for (const p of readNativePosts(ROOT)) {
        const valid = DATE_RE.test(p.pubDate);
        const age = valid ? ago(p.pubDate) : Infinity;
        const o = (native.byOrigin[p.origin] ??= { total: 0, last30: 0, last7: 0 });
        o.total++;
        native.total++;
        if (age < 30) { o.last30++; native.last30++; }
        if (age < 7) o.last7++;
        const w = valid ? nativeWeeks.get(weekOf(p.pubDate)) : undefined;
        if (w) w.total++;
    }

    const authorList = [...authors.values()];
    return {
        native,
        total: rows().length,
        future,
        weeks: [...weeks.values()],
        sources: Object.entries(sources).map(([source, s]) => ({ source, total: s.total, last30: s.last30, authors: s.authors.size })),
        categories: [...categories.values()].sort((a, b) => b.total - a.total),
        topAuthors: authorList.sort((a, b) => b.total - a.total).slice(0, 25),
        // Regular writers (5+ articles) whose newest post is over 60 days old.
        stale: authorList
            .filter((a) => a.total >= 5 && a.latest && ago(a.latest) > 60)
            .sort((a, b) => b.total - a.total)
            .slice(0, 60)
            .map((a) => ({ ...a, daysSilent: Math.floor(ago(a.latest)) })),
        totalAuthors: authors.size,
        mostRead: await mostRead(),
    };
}

// ─── Server ───────────────────────────────────────────────────────────────────

class HttpError extends Error {
    constructor(public status: number, message: string) {
        super(message);
    }
}

const json = (value: unknown, status = 200) => Response.json(value, { status });

// ─── Push notifications ──────────────────────────────────────────────────────
// Subscribers live in the push Worker's remote D1 database (workers/push/).
// A send here only queues rows in its outbox; the Worker's cron trigger
// delivers them, PUSH_BATCH every 5 minutes.

const PUSH_DIR = path.join(ROOT, 'workers', 'push');
const PUSH_BATCH = 40;
const pushD1 = (sql: string) => d1Results(sql, 'elhellal-push', PUSH_DIR);
const sqlText = (value: string) => `'${value.replace(/'/g, "''")}'`;

const PUSH_SERVICES: Record<string, string> = {
    apple: 'web.push.apple.com',
    fcm: 'googleapis.com',
    mozilla: 'mozilla.com',
    windows: 'notify.windows.com',
};

/** SQL condition for a send's audience: category, installed app vs browser, push service. */
function pushTarget(body: Body) {
    const category = String(body.category ?? '').trim();
    const audience = String(body.audience ?? '');
    const service = String(body.service ?? '');
    if (category && !/^[a-z0-9-]{1,40}$/.test(category)) throw new HttpError(400, 'Invalid category');
    if (audience && audience !== 'app' && audience !== 'web') throw new HttpError(400, 'Invalid audience');
    if (service && !PUSH_SERVICES[service]) throw new HttpError(400, 'Invalid push service');
    const where = ['1'];
    if (category) where.push(`(categories = '*' OR categories LIKE ${sqlText(`%,${category},%`)})`);
    if (audience) where.push(`app = ${audience === 'app' ? 1 : 0}`);
    if (service) where.push(`endpoint LIKE ${sqlText(`https://%${PUSH_SERVICES[service]}/%`)}`);
    const label = [category || '*', audience, service].filter(Boolean).join(' · ');
    return { where: where.join(' AND '), label };
}

/** Which push service (≈ browser) a subscription belongs to, as SQL. */
const SERVICE_SQL = `CASE ${Object.entries(PUSH_SERVICES)
    .map(([name, host]) => `WHEN endpoint LIKE '%${host}/%' THEN '${name}'`)
    .join(' ')} ELSE 'other' END`;

async function pushStats(params: URLSearchParams) {
    const days = Math.min(365, Math.max(1, Number(params.get('days')) || 14));
    const since = `date('now', '-${days - 1} day')`;
    const sinceMs = `(unixepoch(${since}) * 1000)`;
    const dayOf = (col: string) => `date(${col} / 1000, 'unixepoch')`;
    const ago = (n: number) => `(unixepoch('now') - ${n * 86400}) * 1000`;
    const [totals, categoryRows, events, outbox, broadcasts, services, allTime, installs, platforms, newDays, reading, suggestions] = await pushD1(
        [
            "SELECT COUNT(*) AS total, COALESCE(SUM(frequency = 'daily'), 0) AS daily, COALESCE(SUM(frequency = 'weekly'), 0) AS weekly, COALESCE(SUM(categories = '*'), 0) AS everything, COALESCE(SUM(app), 0) AS app, COALESCE(SUM(extra = 1 AND frequency = 'daily'), 0) AS extra FROM subscriptions",
            "SELECT categories FROM subscriptions WHERE categories != '*'",
            `SELECT day, name, n FROM events WHERE day >= ${since} ORDER BY day DESC`,
            'SELECT COUNT(*) AS pending FROM outbox',
            'SELECT * FROM broadcasts ORDER BY id DESC LIMIT 15',
            `SELECT ${SERVICE_SQL} AS service, COUNT(*) AS n, COALESCE(SUM(app), 0) AS app FROM subscriptions GROUP BY 1 ORDER BY 2 DESC`,
            'SELECT name, SUM(n) AS n FROM events GROUP BY name',
            `SELECT COUNT(*) AS total, COALESCE(SUM(last_seen >= ${ago(1)}), 0) AS d1, COALESCE(SUM(last_seen >= ${ago(7)}), 0) AS d7, COALESCE(SUM(last_seen >= ${ago(30)}), 0) AS d30, COALESCE(SUM(push), 0) AS push, COALESCE(SUM(days >= 2), 0) AS came_back, COALESCE(ROUND(AVG(days), 1), 0) AS avg_days FROM installs`,
            `SELECT platform, COUNT(*) AS n, COALESCE(SUM(last_seen >= ${ago(30)}), 0) AS active, COALESCE(SUM(push), 0) AS push FROM installs GROUP BY platform ORDER BY n DESC`,
            // Per-day series not kept as counters: new installs and new subscriptions.
            `SELECT ${dayOf('first_seen')} AS day, 'new-install' AS name, COUNT(*) AS n FROM installs WHERE first_seen >= ${sinceMs} GROUP BY 1
             UNION ALL SELECT ${dayOf('created_at')}, 'new-sub', COUNT(*) FROM subscriptions WHERE created_at >= ${sinceMs} GROUP BY 1`,
            // The reading habit (migrations/0004_reading.sql): streaks, follows, recaps.
            `SELECT COALESCE(SUM(read_day >= unixepoch('now') / 86400 - 1), 0) AS active, COALESCE(SUM(read_streak >= 2), 0) AS streaking,
                COALESCE(MAX(read_streak), 0) AS longest, COALESCE(SUM(follows != ''), 0) AS following FROM subscriptions`,
            'SELECT url, title, n, created_at FROM suggestions ORDER BY created_at DESC LIMIT 50',
        ].join('; ')
    );
    const byCategory = new Map<string, number>();
    for (const row of categoryRows ?? []) {
        for (const c of String(row.categories).split(',').filter(Boolean)) byCategory.set(c, (byCategory.get(c) ?? 0) + 1);
    }
    return {
        days,
        totals: totals?.[0],
        categories: [...byCategory].sort((a, b) => b[1] - a[1]).map(([category, n]) => ({ category, n })),
        events: [...(events ?? []), ...(newDays ?? [])],
        allTime: Object.fromEntries((allTime ?? []).map((r) => [r.name, r.n])),
        services,
        installs: installs?.[0],
        platforms,
        pending: outbox?.[0]?.pending ?? 0,
        batch: PUSH_BATCH,
        broadcasts,
        reading: reading?.[0],
        suggestions: suggestions ?? [],
    };
}

async function pushSend(body: Body) {
    const title = String(body.title ?? '').trim();
    const text = String(body.body ?? '').trim();
    const url = String(body.url ?? '/').trim() || '/';
    const image = String(body.image ?? '').trim();
    if (!title || title.length > 80) throw new HttpError(400, 'Title is required (80 characters max)');
    if (!text || text.length > 240) throw new HttpError(400, 'Body is required (240 characters max)');
    if (!url.startsWith('/') && !url.startsWith('https://elhellal.com/')) throw new HttpError(400, 'URL must be a path on elhellal.com');
    if (image && (!/^https:\/\//.test(image) || image.length > 500)) throw new HttpError(400, 'Image must be an https URL');
    const { where, label } = pushTarget(body);

    const now = Date.now();
    const payload = JSON.stringify({ title, body: text, url, tag: `broadcast-${now}`, ...(image ? { image } : {}) });
    const [count] = await pushD1(
        [
            `SELECT COUNT(*) AS n FROM subscriptions WHERE ${where}`,
            `INSERT INTO broadcasts (title, body, url, target, queued, created_at) SELECT ${sqlText(title)}, ${sqlText(text)}, ${sqlText(url)}, ${sqlText(label)}, COUNT(*), ${now} FROM subscriptions WHERE ${where}`,
            `INSERT INTO outbox (endpoint, payload, created_at) SELECT endpoint, ${sqlText(payload)}, ${now} FROM subscriptions WHERE ${where}`,
        ].join('; ')
    );
    return { queued: count?.[0]?.n ?? 0 };
}

/** How many subscribers a send would reach, for the form's live count. */
async function pushAudience(params: URLSearchParams) {
    const { where } = pushTarget(Object.fromEntries(params));
    const [rows] = await pushD1(`SELECT COUNT(*) AS n FROM subscriptions WHERE ${where}`);
    return { n: rows?.[0]?.n ?? 0 };
}

async function pushClearOutbox() {
    await pushD1('DELETE FROM outbox');
    return { ok: true };
}

// ─── Reader-written articles (/write/) ───────────────────────────────────────
// Queued in the push Worker's D1 (submissions, POST /api/push/submit). Approve
// writes src/content/community/<slug>.md, which ships with the next Publish.

const COMMUNITY_DIR = path.join(ROOT, 'src', 'content', 'community');

/** Markdown with no raw HTML (the build would render it) and tidy spacing. */
function cleanMarkdown(md: string): string {
    return md
        .replace(/\r\n?/g, '\n')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<\/?[a-zA-Z][^>]*>/g, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

const yamlString = (v: string) => JSON.stringify(v.replace(/\s+/g, ' ').trim());

async function listSubmissions(params: URLSearchParams) {
    const status = params.get('status') || 'pending';
    if (!['pending', 'approved', 'rejected'].includes(status)) throw new HttpError(400, 'Invalid status');
    const [rows] = await pushD1(
        `SELECT id, title, description, body, category, author_name, author_email, author_url, cover_url, status, slug, created_at FROM submissions WHERE status = ${sqlText(status)} ORDER BY created_at DESC LIMIT 100`
    );
    const [counts] = await pushD1("SELECT status, COUNT(*) AS n FROM submissions GROUP BY status");
    return { submissions: rows ?? [], counts: Object.fromEntries((counts ?? []).map((r) => [r.status, r.n])) };
}

async function approveSubmission(body: Body) {
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid id');
    const [rows] = await pushD1(`SELECT * FROM submissions WHERE id = ${id}`);
    const row = rows?.[0];
    if (!row) throw new HttpError(404, 'Submission not found');
    if (row.status === 'approved') throw new HttpError(409, `Already approved as ${row.slug}`);
    // The panel can correct fields before approving.
    const pick = (key: string, fallback: string) => (typeof body[key] === 'string' ? String(body[key]).trim() : fallback);
    const title = pick('title', row.title);
    const description = pick('description', row.description);
    const category = pick('category', row.category);
    const author = pick('author', row.author_name);
    const authorUrl = pick('authorUrl', row.author_url);
    const cover = pick('cover', row.cover_url);
    const markdown = cleanMarkdown(pick('body', row.body));
    if (!title || !description || !author || !markdown) throw new HttpError(400, 'Title, description, author and body are required');
    if (!readArticles().articles.some((c) => c.category === category)) throw new HttpError(400, `Unknown category: ${category}`);
    for (const [k, v] of [['authorUrl', authorUrl], ['cover', cover]] as const) {
        if (v && !/^https:\/\/\S+$/.test(v)) throw new HttpError(400, `${k} must be an https URL`);
    }

    const slug = articleSlug(ROOT, title);
    const front = [
        '---',
        `title: ${yamlString(title)}`,
        `description: ${yamlString(description)}`,
        `pubDate: ${new Date().toISOString().slice(0, 10)}`,
        `author: ${yamlString(author)}`,
        ...(authorUrl ? [`authorUrl: ${yamlString(authorUrl)}`] : []),
        `category: ${yamlString(category)}`,
        ...(cover ? [`large: ${yamlString(cover)}`] : []),
        '---',
        '',
    ];
    fs.mkdirSync(COMMUNITY_DIR, { recursive: true });
    const file = path.join(COMMUNITY_DIR, `${slug}.md`);
    fs.writeFileSync(file, `${front.join('\n')}${markdown}\n`);
    await pushD1(`UPDATE submissions SET status = 'approved', slug = ${sqlText(slug)} WHERE id = ${id}`);
    return { ok: true, slug, file: path.relative(ROOT, file), url: `https://elhellal.com/articles/${encodeURIComponent(slug)}/` };
}

async function rejectSubmission(body: Body) {
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid id');
    await pushD1(`UPDATE submissions SET status = 'rejected' WHERE id = ${id} AND status = 'pending'`);
    return { ok: true };
}

// ─── Community (accounts, posts and pictures readers send) ───────────────────
// The review queue of workers/community/. It isn't deployed: this talks to the
// copy inside `astro dev` (scripts/lib/community-dev.mjs) unless COMMUNITY_URL
// and COMMUNITY_ADMIN_KEY point somewhere else.

const COMMUNITY_URL = (process.env.COMMUNITY_URL || 'http://localhost:4321/api/community').replace(/\/$/, '');

function communityKey(): string {
    if (process.env.COMMUNITY_URL) return process.env.COMMUNITY_ADMIN_KEY ?? '';
    // The local key, made by the dev server on its first request.
    const file = path.join(ROOT, 'workers', 'community', '.dev.vars');
    return fs.existsSync(file) ? (fs.readFileSync(file, 'utf8').match(/^ADMIN_KEY=(.+)$/m)?.[1] ?? '') : '';
}

async function community(at: string, body?: Body | Uint8Array): Promise<Response> {
    let res: Response;
    try {
        res = await fetch(`${COMMUNITY_URL}/admin/${at}`, {
            method: body ? 'POST' : 'GET',
            headers: { authorization: `Bearer ${communityKey()}` },
            ...(body ? { body: body instanceof Uint8Array ? new Blob([new Uint8Array(body)]) : JSON.stringify(body) } : {}),
        });
    } catch {
        throw new HttpError(502, `Nothing answers at ${COMMUNITY_URL}. Start the site with \`bun run start\`, then refresh.`);
    }
    if (res.ok) return res;
    const { error } = (await res.json().catch(() => ({}))) as { error?: string };
    throw new HttpError(res.status, error || `Community Worker answered ${res.status}`);
}

/** Names under /authors/ that belong to writers of the catalog or the house: a reader can't have one. */
const catalogNames = () => new Set([...readArticles().articles.flatMap((c) => c.content.map((x) => x.screen_name.toLowerCase())), ...Object.keys(personalBlogs)]);
async function communityQueue(params: URLSearchParams) {
    const queue = (await (await community(`queue?state=${encodeURIComponent(params.get('state') || 'pending')}`)).json()) as { items: Array<{ kind: string; id: string; content?: { handle?: string } }> };
    const taken = queue.items.some((x) => x.kind === 'profile') ? catalogNames() : null;
    const pages = new Map(mainPages(COMMUNITY_DIR).map((p) => [p.id, { slug: p.slug, category: p.category }]));
    return { ...queue, items: queue.items.map((x) => ({ ...x, main: (x.kind === 'post' && pages.get(x.id)) || null, taken: x.kind === 'profile' && !!taken?.has((x.content?.handle ?? '').toLowerCase()) })) };
}
/** After a decision: the pages on the main site follow it. While something is being published they wait for the next build, which does the same. */
async function followOnMain<T extends object>(done: T) {
    // Posts of a local copy never replace the real pages.
    if (publishSlot.proc || !COMMUNITY_URL.startsWith('https://')) return done;
    try {
        return { ...done, main: await syncMain(ROOT, COMMUNITY_URL) };
    } catch (e) {
        console.error('main site pages:', e);
        return done;
    }
}
/** An approved article gets its page, /articles/<slug>/, right away (syncMain); `category` is the reviewer's choice for it. */
async function communityDecide({ category, ...body }: Body) {
    const chosen = String(category ?? '');
    if (chosen && !readArticles().articles.some((c) => c.category === chosen)) throw new HttpError(400, 'Pick a category');
    if (body.kind === 'profile' && body.action === 'approve') {
        const { items } = await communityQueue(new URLSearchParams());
        if (items.find((x) => x.kind === 'profile' && x.id === body.id)?.taken) throw new HttpError(409, 'Another writer on the site has this handle, and /authors/<handle>/ is their page. Send it back and ask for a different one');
    }
    const done = (await (await community('decide', body)).json()) as object;
    if (body.kind === 'post' && body.action === 'approve' && chosen) setMainCategory(ROOT, String(body.id), chosen);
    return followOnMain(done);
}
const communityBlock = async (body: Body) => followOnMain((await (await community('block', body)).json()) as object);

/** Takes an article's page off the main site for good (`off`), or gives it back / moves it to another category. */
async function communityMain(body: Body) {
    const id = String(body.id ?? '');
    if (!/^n\d{10,25}$/.test(id)) throw new HttpError(400, 'Invalid id');
    if (publishSlot.proc) throw new HttpError(409, 'A publish step is running. Try again when it has finished');
    const category = String(body.category ?? '');
    if (!body.off && !readArticles().articles.some((c) => c.category === category)) throw new HttpError(400, 'Pick a category');
    keepOff(ROOT, id, !!body.off);
    if (!body.off) setMainCategory(ROOT, id, category);
    await syncMain(ROOT, COMMUNITY_URL).catch((e: Error) => { throw new HttpError(502, e.message); });
    const page = mainPages(COMMUNITY_DIR).find((p) => p.id === id);
    if (!body.off && !page) throw new HttpError(409, 'Readers can\'t see this article: approve it first');
    return { ok: true, slug: page?.slug, url: page && `https://elhellal.com/articles/${encodeURIComponent(page.slug)}/` };
}
async function communityImage(params: URLSearchParams) {
    // A ready-made picture (src/lib/avatars.ts), not an upload.
    const ready = `/avatars/${params.get('file') ?? ''}`;
    if (isAvatar(ready)) return new Response(Bun.file(path.join(ROOT, 'public', ready)));
    const res = await community(`image/${encodeURIComponent(params.get('file') ?? '')}`);
    return new Response(res.body, { headers: { 'content-type': res.headers.get('content-type') ?? '', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' } });
}

// ─── Personas (AI house writers) ─────────────────────────────────────────────
// src/data/personas.json defines them (the site reads it at build). Generate runs a
// headless Claude Code session (scripts/lib/claude-run.ts) that researches and writes
// drafts into .drafts/house/ (gitignored); Approve moves one into the persona's
// collection — src/content/house/ for new personas, src/content/<slug>/ for the first
// four — which ships with the next Publish. Weekly caps count approved posts.

const PERSONAS_JSON = path.join(ROOT, 'src/data/personas.json');
const CONTENT_DIR = path.join(ROOT, 'src/content');
const DRAFTS_DIR = path.join(ROOT, '.drafts/house');
const HOUSE = 'house';
const PERSONA_SLUG_RE = /^[a-z][a-z0-9-]{1,30}$/;
/** Draft files are <persona>--<english-slug>.md. */
const DRAFT_RE = /^([a-z][a-z0-9-]{1,30})--([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
const RESERVED_PERSONA_SLUGS = new Set([HOUSE, 'community', 'admin', 'write', 'written', 'me', 'today']);
const personaSlot: Slot = {
    job: null,
    proc: null,
    // Every generated draft gets a title card as soon as the run ends, then Claude draws its scene over it.
    onExit: () => {
        const { job } = personaSlot;
        const writer = drawAfter;
        drawAfter = '';
        if (job?.mode.startsWith('persona:') && job.mode !== 'persona:suggest') void drawDraftHeaders().catch((e) => console.error('draft headers:', e));
        if (writer && job?.exitCode === 0 && !job.stopped) startScenes(['--new', writer], writer);
    },
};
const THUMBS_DIR = path.join(ROOT, 'public/thumbs');

interface PersonaFile { caps: { perPersona: number; total: number }; personas: PersonalBlogPerson[]; me: PersonalBlogPerson }

const readPersonas = () => readJson<PersonaFile>(PERSONAS_JSON);
/** Everyone the Studio writes for: the owner of the site (on their own account), then the house writers. */
const everyone = (f = readPersonas()) => [f.me, ...f.personas];
const isMe = (slug: string, f = readPersonas()) => slug === f.me.slug;
const isoDaysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
/** The persona a native post belongs to, or null for reader articles. */
const postPersona = (p: NativePost) => (p.collection === HOUSE ? (p.persona ?? null) : p.origin === 'personal' ? p.collection : null);

function personaPosts() {
    const by = new Map<string, NativePost[]>();
    for (const p of readNativePosts(ROOT)) {
        const who = postPersona(p);
        if (who) by.set(who, [...(by.get(who) ?? []), p]);
    }
    for (const list of by.values()) list.sort((a, b) => b.pubDate.localeCompare(a.pubDate));
    return by;
}

/** Approved posts in the last 7 days, per persona and in all. */
function weekCounts(by = personaPosts()) {
    const since = isoDaysAgo(6);
    const per = new Map<string, number>();
    let total = 0;
    for (const [who, list] of by) {
        const n = list.filter((p) => p.pubDate >= since).length;
        per.set(who, n);
        total += n;
    }
    return { per, total };
}

interface Draft {
    file: string;
    persona: string;
    slug: string;
    title: string;
    description: string;
    topic: string;
    trend: string;
    words: number;
    citations: number;
    warnings: string[];
    modified: number;
    /** A header image exists (.drafts/house/<draft>.webp). */
    header: boolean;
}

const draftBody = (text: string) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');

function draftPath(v: unknown) {
    const file = str(v);
    if (!DRAFT_RE.test(file) || path.basename(file) !== file) throw new HttpError(400, 'Invalid draft file');
    const full = path.join(DRAFTS_DIR, file);
    if (!fs.existsSync(full)) throw new HttpError(404, 'Draft not found');
    return full;
}

/** House-style checks (see .claude/skills/elhellal-author/SKILL.md). Warnings, not blockers. */
function lintDraft(fm: Record<string, string>, body: string, personas: PersonalBlogPerson[]): Pick<Draft, 'words' | 'citations' | 'warnings'> {
    const words = body.trim() ? body.trim().split(/\s+/).length : 0;
    const citations = (body.match(/\]\(https?:\/\/[^)\s]+\)/g) ?? []).length;
    const warnings: string[] = [];
    if (!fm.title) warnings.push('no title');
    if (!fm.description) warnings.push('no description');
    if (Studio.machineTitle(fm.title ?? '')) warnings.push('the title sounds machine-made: say it plainly');
    if (!personas.some((p) => p.slug === fm.persona)) warnings.push(`unknown persona "${fm.persona ?? ''}"`);
    if (words < 450) warnings.push(`short (${words} words)`);
    if (words > 950) warnings.push(`long (${words} words)`);
    if (citations < 3) warnings.push(`${citations} citation(s)`);
    if (!/^## /m.test(body)) warnings.push('no ## sections');
    if (/^# /m.test(body)) warnings.push('has an H1');
    if (/<\/?[a-zA-Z][^>]*>/.test(body)) warnings.push('raw HTML (stripped on approve)');
    if (/^\s*([-*]|\d+\.)\s/m.test(body)) warnings.push('has lists');
    if (/^\|/m.test(body)) warnings.push('has a table');
    if (/[a-zA-Z]{3,}/.test(fm.title ?? '') && !/[ء-ي]/.test(fm.title ?? '')) warnings.push('title is not Arabic');
    return { words, citations, warnings };
}

function listDrafts(personas = everyone()): Draft[] {
    if (!fs.existsSync(DRAFTS_DIR)) return [];
    return fs
        .readdirSync(DRAFTS_DIR)
        .filter((f) => DRAFT_RE.test(f))
        .map((file): Draft => {
            const full = path.join(DRAFTS_DIR, file);
            const text = fs.readFileSync(full, 'utf-8');
            const fm = frontmatter(text);
            const [, persona, slug] = DRAFT_RE.exec(file)!;
            return {
                file,
                persona: fm.persona || persona!,
                slug: slug!,
                title: fm.title ?? '',
                description: fm.description ?? '',
                topic: fm.topic ?? '',
                trend: fm.trend ?? '',
                ...lintDraft(fm, draftBody(text), personas),
                modified: fs.statSync(full).mtimeMs,
                header: fs.existsSync(headerPath(full)),
            };
        })
        .sort((a, b) => b.modified - a.modified);
}

function personasOverview() {
    const f = readPersonas();
    const by = personaPosts();
    const week = weekCounts(by);
    const drafts = listDrafts(everyone(f));
    return {
        caps: f.caps,
        weekTotal: week.total,
        draftTotal: drafts.filter((d) => !isMe(d.persona, f)).length,
        models: AI_MODELS,
        categories: data.articles.map((c) => ({ category: c.category, title: c.title })),
        me: f.me.slug,
        designs: Object.entries(DESIGNS).map(([id, d]) => ({ id, label: d.label })),
        personas: everyone(f).map((p) => ({
            ...p,
            posts: by.get(p.slug)?.length ?? 0,
            week: week.per.get(p.slug) ?? 0,
            drafts: drafts.filter((d) => d.persona === p.slug).length,
            latest: (by.get(p.slug) ?? []).slice(0, 5).map((x) => ({ slug: x.slug, title: x.title, pubDate: x.pubDate, communityId: x.communityId })),
        })),
        drafts,
    };
}

function savePersona(body: Body) {
    const f = readPersonas();
    const i = (body.persona ?? {}) as Body;
    const isNew = body.isNew === true;
    const slug = str(i.slug).trim().toLowerCase();
    if (!PERSONA_SLUG_RE.test(slug)) throw new HttpError(400, 'Slug: lowercase English letters, digits and dashes (2–31), starting with a letter');
    const me = isMe(slug, f);
    const existing = everyone(f).find((p) => p.slug === slug);
    if (isNew) {
        if (existing) throw new HttpError(409, `A persona "${slug}" already exists`);
        if (RESERVED_PERSONA_SLUGS.has(slug) || fs.existsSync(path.join(CONTENT_DIR, slug))) throw new HttpError(409, `"${slug}" is reserved`);
        const lower = slug.toLowerCase();
        if (data.articles.some((c) => c.content.some((a) => a.screen_name.toLowerCase() === lower))) {
            throw new HttpError(409, `A catalog author is already called "${slug}" (their page is /authors/${slug}/)`);
        }
    } else if (!existing) throw new HttpError(404, `No persona "${slug}"`);

    const text = (k: string, max: number) => str(i[k]).replace(/\s+/g, ' ').trim().slice(0, max);
    const p: PersonalBlogPerson = {
        slug,
        collection: existing?.collection ?? HOUSE,
        nameAr: text('nameAr', 60),
        nameLatin: text('nameLatin', 60).toUpperCase(),
        tagline: text('tagline', 80),
        bio: text('bio', 400),
        accent: text('accent', 7).toLowerCase(),
        category: text('category', 60),
        voice: text('voice', 800),
        topics: (Array.isArray(i.topics) ? i.topics.map(str) : str(i.topics).split(/[\n,،]/))
            .map((t) => t.replace(/\s+/g, ' ').trim().slice(0, 80))
            .filter(Boolean)
            .slice(0, 20),
        style: text('style', 30) || 'moon',
        ...(text('scene', 1200) ? { scene: text('scene', 1200) } : {}),
        ...(existing?.also ? { also: existing.also } : {}),
        active: me || i.active !== false,
    };
    if (!DESIGNS[p.style!]) throw new HttpError(400, 'Pick a header design');
    if (!p.nameAr || !p.nameLatin || !p.tagline || !p.bio) throw new HttpError(400, 'Arabic name, Latin name, tagline and bio are required');
    if (!/^#[0-9a-f]{6}$/.test(p.accent)) throw new HttpError(400, 'Accent must be a #rrggbb colour');
    if (!data.articles.some((c) => c.category === p.category)) throw new HttpError(400, `Unknown category: ${p.category}`);
    const personas = existing ? f.personas.map((x) => (x.slug === slug ? p : x)) : [...f.personas, p];
    writeJson(PERSONAS_JSON, me ? { ...f, me: p } : { ...f, personas });
    if (!me && (existing?.style !== p.style || existing?.accent !== p.accent)) void drawWriterArt([p], true).catch((e) => console.error('writer art:', e));
    return { ok: true, persona: p };
}

function removePersona(body: Body) {
    const f = readPersonas();
    const p = f.personas.find((x) => x.slug === str(body.slug));
    if (!p) throw new HttpError(404, 'No such persona');
    if (p.collection !== HOUSE) throw new HttpError(400, `${p.slug} has its own collection — mark it inactive instead`);
    if (personaPosts().get(p.slug)?.length) throw new HttpError(409, `${p.slug} has published articles — mark it inactive instead`);
    if (listDrafts(f.personas).some((d) => d.persona === p.slug)) throw new HttpError(409, `Delete ${p.slug}'s drafts first`);
    writeJson(PERSONAS_JSON, { ...f, personas: f.personas.filter((x) => x !== p) });
    return { ok: true };
}

function saveCaps(body: Body) {
    const f = readPersonas();
    const n = (v: unknown) => {
        const x = Number(v);
        if (!Number.isInteger(x) || x < 0 || x > 100) throw new HttpError(400, 'Caps are whole numbers 0–100');
        return x;
    };
    const caps = { perPersona: n(body.perPersona), total: n(body.total) };
    writeJson(PERSONAS_JSON, { ...f, caps });
    return { ok: true, caps };
}

/** How many more drafts the weekly caps allow for `p` (pending drafts count against them). */
function capRoom(f: PersonaFile, p: PersonalBlogPerson) {
    // The caps keep the house writers from flooding the site; the owner decides for themselves.
    if (isMe(p.slug, f)) return Infinity;
    const week = weekCounts();
    const drafts = listDrafts(f.personas);
    const mine = (week.per.get(p.slug) ?? 0) + drafts.filter((d) => d.persona === p.slug).length;
    return Math.max(0, Math.min(f.caps.perPersona - mine, f.caps.total - week.total - drafts.filter((d) => !isMe(d.persona, f)).length));
}

// ─── Trends: what to write about, and which personas are missing ───
// Catalog keywords rising on Arabic Substack (scripts/lib/trends.ts) plus Google's daily
// search trends for Arab countries; cached for 30 minutes.

const SUGGESTIONS_JSON = path.join(ROOT, '.drafts/persona-suggestions.json');
let trendCache: { at: number; catalog: CatalogTrend[]; google: GoogleTrend[]; errors: string[] } | null = null;

async function loadTrends(refresh = false) {
    if (!refresh && trendCache && Date.now() - trendCache.at < 30 * 60000) return trendCache;
    const g = await googleTrends().catch((e) => ({ trends: [] as GoogleTrend[], errors: [String(e?.message ?? e)] }));
    trendCache = { at: Date.now(), catalog: catalogTrends(data.articles), google: g.trends.slice(0, 40), errors: g.errors };
    return trendCache;
}

async function trendsOverview(params: URLSearchParams) {
    const t = await loadTrends(params.get('refresh') === '1');
    const personas = everyone();
    const title = (c: string) => data.articles.find((x) => x.category === c)?.title ?? c;
    const catalog = t.catalog.map((x) => ({ ...x, tagSlug: slugifyTag(x.keyword), persona:matchPersona(x.keyword, x.categories.map((c) => c.category), personas)?.slug ?? null }));
    const google = t.google.map((x) => ({ ...x, persona: matchPersona(x.term, [], personas)?.slug ?? null }));
    // Rising keywords no persona covers, grouped by their main category: where a new persona would help.
    const gaps = new Map<string, { category: string; title: string; keywords: string[]; authors: number }>();
    for (const x of catalog) {
        const c = x.categories[0]?.category;
        if (x.persona || !c) continue;
        const g = gaps.get(c) ?? { category: c, title: title(c), keywords: [], authors: 0 };
        g.keywords.push(x.keyword);
        g.authors += x.recent;
        gaps.set(c, g);
    }
    return {
        fetchedAt: t.at,
        errors: t.errors,
        catalog,
        google,
        gaps: [...gaps.values()].sort((a, b) => b.authors - a.authors),
        suggestions: readSuggestions(),
    };
}

/** Trending keywords that fit `p`, for the prompt when no topic is given. */
function trendsFor(p: PersonalBlogPerson, personas: PersonalBlogPerson[]) {
    return (trendCache?.catalog ?? catalogTrends(data.articles))
        .filter((x) => matchPersona(x.keyword, x.categories.map((c) => c.category), personas)?.slug === p.slug)
        .slice(0, 10)
        .map((x) => `${x.keyword} (${x.recent} writers in 14 days, e.g. «${x.titles[0] ?? ''}»)`);
}

function readSuggestions(): Body[] {
    try {
        const list = JSON.parse(fs.readFileSync(SUGGESTIONS_JSON, 'utf-8'));
        return Array.isArray(list) ? list.filter((x) => x && typeof x === 'object' && typeof x.slug === 'string') : [];
    } catch {
        return [];
    }
}

function removeSuggestion(body: Body) {
    const list = readSuggestions().filter((x) => x.slug !== str(body.slug));
    fs.mkdirSync(path.dirname(SUGGESTIONS_JSON), { recursive: true });
    fs.writeFileSync(SUGGESTIONS_JSON, JSON.stringify(list, null, 2) + '\n');
    return { ok: true };
}

async function suggestPersonas(body: Body) {
    if (personaSlot.proc) throw new HttpError(409, `${personaSlot.job?.mode} is already running`);
    const count = Math.min(6, Math.max(1, Math.round(Number(body.count) || 3)));
    const model = str(body.model);
    if (!AI_MODELS.includes(model)) throw new HttpError(400, `model must be one of ${AI_MODELS.filter(Boolean).join(', ')}`);
    const t = await trendsOverview(new URLSearchParams());
    const f = readPersonas();
    const focus = str(body.category);
    const cats = data.articles.map((c) => `${c.category} (${c.title})`).join(', ');
    const prompt = [
        `Suggest ${count} new house writer persona${count > 1 ? 's' : ''} for elhellal.com, an Arabic site that curates Substack articles and publishes AI-assisted essays (600–700 words, researched, cited) under editorial personas.`,
        focus ? `Focus on the "${focus}" category.` : 'Aim them at the rising topics below that no current persona covers.',
        '',
        'Current personas (do not duplicate their niches, names or colours):',
        ...f.personas.map((p) => `- ${p.slug}: ${p.nameAr}, ${p.tagline}, category ${p.category}, accent ${p.accent}`),
        '',
        'Rising keywords on Arabic Substack with no persona, by category (writers using them in the last 14 days):',
        ...t.gaps.slice(0, 10).map((g) => `- ${g.category}: ${g.keywords.slice(0, 12).join('، ')} (${g.authors})`),
        '',
        'All rising keywords: ' + t.catalog.slice(0, 40).map((x) => x.keyword).join('، '),
        t.google.length ? 'Google searches today (news-driven; use only for evergreen niches): ' + t.google.slice(0, 25).map((x) => x.term).join('، ') : '',
        '',
        'Rules: niches must sustain evergreen, AdSense-safe essays (no politics/war, celebrity gossip, gambling, adult, or medical advice beyond general wellbeing). Personas are clearly editorial voices: plausible Arabic names from across the Arab world, no real people, no claimed credentials.',
        `Valid categories: ${cats}`,
        '',
        `Write the result to .drafts/persona-suggestions.json (create the folder; keep any entries already there and append yours) as a JSON array of objects with exactly these keys: slug (lowercase English, a first name, not one of: ${f.personas.map((p) => p.slug).join(', ')}), nameAr, nameLatin (caps), tagline (2–4 Arabic words, "أ · ب" style), bio (2 Arabic sentences, third person, like the existing ones), accent (#rrggbb, distinct), category (one of the valid categories), voice (one English sentence on how they open, argue and close), topics (5–8 Arabic topics), scene (2–3 English sentences: the art style of their article headers, a technique, palette and light unlike every "scene" in src/data/personas.json), keywords (the rising keywords that motivated it), why (one English sentence).`,
        'Read nothing but src/data/personas.json if you need more detail. Write no other files.',
    ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
    return startCommand(personaSlot, [BUN, path.join(ROOT, 'scripts/lib/claude-run.ts'), '--cwd', ROOT, ...(model ? ['--model', model] : []), '--', prompt], `claude -p <suggest ${count} persona(s)>`, { mode: 'persona:suggest', scopes: [] });
}

function personaPrompt(p: PersonalBlogPerson, count: number, topic: string, by: Map<string, NativePost[]>, trend?: Body) {
    const own = by.get(p.slug) ?? [];
    const trending = topic ? [] : trendsFor(p, everyone());
    const others = [...by.entries()].filter(([who]) => who !== p.slug).flatMap(([, l]) => l.slice(0, 8));
    const refs = (own.length ? own : others).slice(0, 2).map((x) => `src/content/${x.collection}/${x.slug}.md`);
    const lines = [
        `Draft ${count} new article${count > 1 ? 's' : ''} for elhellal.com's house writer ${p.nameAr} (${p.nameLatin}, slug "${p.slug}").`,
        '',
        Studio.who(p, isMe(p.slug)),
        '',
        topic
            ? `Topic: ${topic}${count > 1 ? ' (one angle per article, no two alike)' : ''}`
            : trending.length
              ? `Pick ${count > 1 ? 'distinct topics' : 'a topic'} from these keywords now rising on Arabic Substack that fit this persona (prefer them), else from the persona's topics:\n${trending.map((t) => `- ${t}`).join('\n')}`
              : `Pick ${count > 1 ? 'distinct topics' : 'a topic'} yourself from the persona's topics: timely (2025–2026), useful to Arabic readers, and not already covered below.`,
        trend ? trendContext(trend) : '',
        '',
        own.length ? `Already published by this persona (don't repeat these):\n${own.slice(0, 30).map((x) => `- ${x.title}`).join('\n')}` : 'This persona has no published articles yet.',
        others.length ? `\nRecent titles by the other house writers (avoid overlap):\n${others.slice(0, 20).map((x) => `- ${x.title}`).join('\n')}` : '',
        '',
        'Steps:',
        '1. Read .claude/skills/elhellal-author/SKILL.md, section "House style", and follow it exactly: length, structure, its rule for titles (plain and human, no number at the start, no colon + question, even if older titles have them), two-sentence description, 4–6 inline citations, register.',
        `2. Read ${refs.join(' and ')} as the reference for format${own.length ? ' and voice' : ' only (different writers)'}.`,
        '3. Research each topic with WebSearch/WebFetch. Cite only pages you actually opened; prefer named studies, primary sources and original reporting from 2024–2026. Every number must come from the source cited next to it. Never invent quotes, people, studies or URLs.',
        isMe(p.slug)
            ? '4. Arabic letters only, names and terms too (transliterate them): this goes through the readers\' server, which refuses any other script. Latin letters only inside link addresses.'
            : '4. The persona is an editorial voice, not a real person: no first-person anecdotes presented as fact ("when I visited…", "in my lab…").',
        `5. Write each draft to .drafts/house/${p.slug}--<english-kebab-slug>.md (create the folder if needed), starting with exactly this frontmatter, then the markdown body (no H1, no images, no HTML):`,
        '---',
        'title: "<Arabic title>"',
        'description: "<two Arabic sentences>"',
        `persona: ${p.slug}`,
        'topic: "<the topic, a few words>"',
        ...(trend || trending.length ? ['trend: "<the trending keyword it answers, if any>"'] : []),
        '---',
        '6. Write nothing else: no edits under src/, no git, no build. Finish with one line per draft: its path and title.',
    ];
    return lines.filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
}

/** Why a trend-driven topic is trending, for the prompt, with the evergreen/AdSense screen. */
function trendContext(trend: Body) {
    const text = (v: unknown, max = 160) => str(v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
    const items = (Array.isArray(trend.context) ? trend.context : []).slice(0, 4).map((x) => `- ${text(x, 200)}`);
    const where = text(trend.source) === 'google' ? `Google searches today${trend.geos ? ` (${text(trend.geos, 40)})` : ''}` : 'Arabic Substack (rising in the last 14 days)';
    return [
        `This topic comes from a trending keyword: "${text(trend.keyword, 80)}" on ${where}.${items.length ? ' What people are reading about it:' : ''}`,
        ...items,
        'Write an evergreen essay that explains the idea behind the trend for a reader who searches for it months from now — not a news report. If the trend is about war or violence, politics, a crime, a disaster, a celebrity, sports results or anything not AdSense-safe, or it does not fit this persona, write no draft: say why in one line and stop.',
    ].join('\n');
}

function generatePersona(body: Body) {
    const f = readPersonas();
    const p = everyone(f).find((x) => x.slug === str(body.slug));
    if (!p) throw new HttpError(404, 'No such persona');
    if (p.active === false) throw new HttpError(400, `${p.slug} is inactive`);
    const count = Math.min(5, Math.max(1, Math.round(Number(body.count) || 1)));
    const room = capRoom(f, p);
    if (count > room && body.force !== true) {
        throw new HttpError(409, `Weekly cap: room for ${room} more draft(s) (${f.caps.perPersona}/persona, ${f.caps.total} in all, pending drafts included). Tick "ignore cap" to go over.`);
    }
    const topic = str(body.topic).replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
    const model = str(body.model);
    if (!AI_MODELS.includes(model)) throw new HttpError(400, `model must be one of ${AI_MODELS.filter(Boolean).join(', ')}`);
    const trend = body.trend && typeof body.trend === 'object' ? (body.trend as Body) : undefined;
    const prompt = personaPrompt(p, count, topic, personaPosts(), trend);
    fs.mkdirSync(DRAFTS_DIR, { recursive: true });
    if (str(body.where) === 'terminal') return openClaude(prompt, model ? ['--model', model] : [], ROOT);
    if (personaSlot.proc) throw new HttpError(409, `${personaSlot.job?.mode} is already running`);
    drawAfter = p.slug;
    const cmd = [BUN, path.join(ROOT, 'scripts/lib/claude-run.ts'), '--cwd', ROOT, ...(model ? ['--model', model] : []), '--', prompt];
    return startCommand(personaSlot, cmd, `claude -p <persona ${p.slug} ×${count}${topic ? `: ${topic}` : ''}>`, { mode: `persona:${p.slug}`, scopes: [p.slug] });
}

// ─── Header images ───────────────────────────────────────────────────────────
// Each draft gets a cover next to it as <draft>.webp: a title card (scripts/lib/article-header.ts)
// until Claude has drawn its scene (scripts/draw-scenes.ts, <draft>.svg);
// Approve moves it to public/thumbs/<slug>.webp and points the post's `thumb:` at it.

const headerPath = (draft: string) => draft.replace(/\.md$/, '.webp');
/** The drawn scene a header came from (scripts/draw-scenes.ts). It has no title on it, so editing the text never outdates it. */
const scenePath = (draft: string) => draft.replace(/\.md$/, '.svg');
/** The writer whose new drafts get their scenes when Claude has finished writing. */
let drawAfter = '';

/** Claude draws scenes: one draft's, again, or those of a writer's new drafts. Takes a few minutes each. */
function startScenes(args: string[], slug: string, model = '') {
    return startCommand(personaSlot, [BUN, path.join(ROOT, 'scripts/draw-scenes.ts'), ...(model ? ['--model', model] : []), ...args], `draw the header (${slug})`, { mode: `studio:${slug}:scene`, scopes: [] });
}
function redrawScene(body: Body) {
    const full = draftPath(body.file);
    if (personaSlot.proc) throw new HttpError(409, 'Claude is still busy with the last thing you asked for. Wait for it, or stop it');
    const note = str(body.note).replace(/\s+/g, ' ').trim().slice(0, 400);
    return startScenes([...(note ? ['--note', note] : []), full], DRAFT_RE.exec(path.basename(full))![1]!);
}

function draftHeaderInput(full: string, personas = everyone()): HeaderInput {
    const fm = frontmatter(fs.readFileSync(full, 'utf-8'));
    const p = personas.find((x) => x.slug === fm.persona) ?? personas.find((x) => x.slug === DRAFT_RE.exec(path.basename(full))?.[1]);
    return { title: (fm.title ?? '').trim() || path.basename(full, '.md'), author: p?.nameAr ?? fm.persona ?? '', kicker: p?.tagline || fm.topic, accent: p?.accent, style: p?.style };
}

let headerQueue: Promise<unknown> = Promise.resolve();
/** Draws headers one batch at a time (each launches a headless Chrome). */
function drawHeaders(jobs: { out: string; header: HeaderInput }[]) {
    const run = headerQueue.then(() => renderHeaders(jobs));
    headerQueue = run.catch(() => {});
    return run;
}

/** Headers for the drafts that have none (or all of them, with `force`). */
async function drawDraftHeaders(files?: string[], force = false) {
    if (!fs.existsSync(DRAFTS_DIR)) return [];
    const personas = everyone();
    const drafts = (files ?? fs.readdirSync(DRAFTS_DIR).filter((f) => DRAFT_RE.test(f))).map((f) => path.join(DRAFTS_DIR, f));
    const jobs = drafts.filter((d) => !fs.existsSync(scenePath(d)) && (force || !fs.existsSync(headerPath(d)))).map((d) => ({ out: headerPath(d), header: draftHeaderInput(d, personas) }));
    return drawHeaders(jobs);
}

/** GET: the draft's header image, drawn first if it has none. */
async function draftHeader(params: URLSearchParams) {
    const full = draftPath(params.get('file'));
    if (!fs.existsSync(headerPath(full))) await drawDraftHeaders([path.basename(full)]);
    if (!fs.existsSync(headerPath(full))) throw new HttpError(500, 'Could not draw the header');
    return new Response(Bun.file(headerPath(full)), { headers: { 'content-type': 'image/webp', 'cache-control': 'no-store' } });
}

/** POST: redraw a draft's header (after editing its title), or every draft's with `all`. */
async function redrawDraftHeader(body: Body) {
    if (body.all === true) {
        const failed = await drawDraftHeaders(undefined, true);
        return { ok: failed.length === 0, failed: failed.length };
    }
    const full = draftPath(body.file);
    if (typeof body.content === 'string' && body.content.trim()) fs.writeFileSync(full, body.content.replace(/\r\n?/g, '\n'));
    const failed = await drawDraftHeaders([path.basename(full)], true);
    if (failed.length) throw new HttpError(500, 'Could not draw the header');
    return { ok: true };
}

function readDraft(params: URLSearchParams) {
    const full = draftPath(params.get('file'));
    return { file: path.basename(full), content: fs.readFileSync(full, 'utf-8') };
}

function saveDraft(body: Body) {
    const full = draftPath(body.file);
    if (typeof body.content !== 'string' || !body.content.trim()) throw new HttpError(400, 'Empty draft');
    fs.writeFileSync(full, body.content.replace(/\r\n?/g, '\n'));
    return { ok: true };
}

function removeDraft(body: Body) {
    const full = draftPath(body.file);
    fs.unlinkSync(full);
    fs.rmSync(headerPath(full), { force: true });
    fs.rmSync(scenePath(full), { force: true });
    return { ok: true };
}

async function approveDraft(body: Body) {
    const full = draftPath(body.file);
    if (typeof body.content === 'string' && body.content.trim()) fs.writeFileSync(full, body.content.replace(/\r\n?/g, '\n'));
    const f = readPersonas();
    const text = fs.readFileSync(full, 'utf-8');
    const fm = frontmatter(text);
    const p = everyone(f).find((x) => x.slug === fm.persona);
    if (!p) throw new HttpError(400, `Unknown persona "${fm.persona ?? ''}" in the frontmatter`);
    const title = (fm.title ?? '').trim();
    const description = (fm.description ?? '').trim();
    const markdown = cleanMarkdown(draftBody(text));
    if (!title || !description || !markdown) throw new HttpError(400, 'Title, description and body are required');
    if (isMe(p.slug, f)) return publishMyArticle(p, full, { title, markdown, tags: fm.tags || fm.topic || '', category: str(body.category) || p.category, ai: body.ai !== false });
    const week = weekCounts();
    if (body.force !== true && ((week.per.get(p.slug) ?? 0) >= f.caps.perPersona || week.total >= f.caps.total)) {
        throw new HttpError(409, `Weekly cap reached (${week.per.get(p.slug) ?? 0}/${f.caps.perPersona} for ${p.slug}, ${week.total}/${f.caps.total} in all) — tick "ignore cap" to publish anyway`);
    }
    const slug = freeSlug(ROOT, DRAFT_RE.exec(path.basename(full))![2]!);
    // The header image: redrawn if the title changed since it was drawn (or it has none).
    const header = headerPath(full);
    if (!fs.existsSync(header) || (!fs.existsSync(scenePath(full)) && fs.statSync(header).mtimeMs < fs.statSync(full).mtimeMs)) await drawDraftHeaders([path.basename(full)], true);
    let thumb = '';
    if (fs.existsSync(header)) {
        let name = slug;
        for (let i = 2; fs.existsSync(path.join(THUMBS_DIR, `${name}.webp`)); i++) name = `${slug}-${i}`;
        fs.mkdirSync(THUMBS_DIR, { recursive: true });
        fs.renameSync(header, path.join(THUMBS_DIR, `${name}.webp`));
        fs.rmSync(scenePath(full), { force: true });
        thumb = `/thumbs/${name}.webp`;
    }
    const front = [
        '---',
        `title: ${yamlString(title)}`,
        `description: ${yamlString(description)}`,
        `pubDate: ${new Date().toISOString().slice(0, 10)}`,
        ...(p.collection === HOUSE ? [`persona: ${p.slug}`] : []),
        ...(thumb ? [`thumb: ${yamlString(thumb)}`] : []),
        '---',
        '',
    ];
    const dir = path.join(CONTENT_DIR, p.collection);
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, `${slug}.md`);
    fs.writeFileSync(out, `${front.join('\n')}${markdown}\n`);
    fs.unlinkSync(full);
    // Live at once as a post, like the owner's. If the server can't, the article is safe in its file: "Publish now" tries again.
    const done = { ok: true, slug, thumb: thumb || null, file: path.relative(ROOT, out) };
    try {
        return { ...done, ...(await goLive(p, out)) };
    } catch (e) {
        return { ...done, url: '', problem: (e as Error).message };
    }
}

/** Posts a house article that is only a file so far, and ties the two together: once the site is built, the post's address leads to /articles/<slug>/. */
async function goLive(p: PersonalBlogPerson, file: string): Promise<{ id: string; url: string }> {
    const text = fs.readFileSync(file, 'utf-8');
    const fm = frontmatter(text);
    if (fm.communityId) throw new HttpError(409, 'It is already live');
    const picture = fm.thumb?.startsWith('/thumbs/') ? path.join(PUBLIC_DIR, fm.thumb) : '';
    const cover = picture && fs.existsSync(picture) ? await uploadFor(p, new Uint8Array(fs.readFileSync(picture))) : '';
    // An older article keeps its date. The server pages by time, so two of one day need different ones.
    const day = (fm.pubDate ?? '').slice(0, 10);
    const date = day && day < new Date().toISOString().slice(0, 10) ? Date.parse(`${day}T08:00:00Z`) + Math.floor(Math.random() * 7_200_000) : undefined;
    const done = await publishAs(p, { type: 'article', title: fm.title ?? '', html: await Studio.htmlOf(draftBody(text)), cover, category: fm.category || p.category, tags: [] }, true, date);
    fs.writeFileSync(file, text.replace(/^---\r?\n/, `---\ncommunityId: ${yamlString(done.id)}\n`));
    return done;
}
async function studioGoLive(body: Body) {
    const p = writerOf(body.writer);
    const post = (personaPosts().get(p.slug) ?? []).find((x) => x.slug === str(body.slug));
    if (!post) throw new HttpError(404, 'No such article');
    return { ok: true, ...(await goLive(p, path.join(CONTENT_DIR, post.collection, `${post.slug}.md`))) };
}

// ─── Studio: everything the writers publish besides house articles ───────────
// Book summaries, biographies, picture cards and quotes, for the house writers and for the
// owner's own page, published through workers/community/src/studio.ts: live at once, no build.
// What a draft is, the prompts and the checks are in scripts/lib/studio.ts; the writers'
// designs in scripts/lib/persona-art.ts.

const STUDIO_DIR = path.join(ROOT, '.drafts/studio');
const IDEAS_DIR = path.join(ROOT, '.drafts/ideas');
const PUBLIC_DIR = path.join(ROOT, 'public');

function writerOf(v: unknown): PersonalBlogPerson {
    const p = everyone().find((x) => x.slug === str(v));
    if (!p) throw new HttpError(404, 'No such writer');
    return p;
}

let shelfCache: { at: number; shelf: Studio.Shelf } | null = null;
/** The books and people the site has a page for. */
function shelf(): Studio.Shelf {
    const files = ['../elhellal-books/src/data/books.json', '../elhellal-biographies/src/data/authors.json'].map((f) => path.join(ROOT, f));
    const at = Math.max(0, ...files.map((f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0)));
    if (shelfCache?.at !== at) {
        const [books, people] = files.map((f) => (fs.existsSync(f) ? readJson<any[]>(f) : [])) as [any[], any[]];
        shelfCache = { at, shelf: { books: books.map(({ slug, title, author }) => ({ slug, title, author })), people: people.map(({ slug, name }) => ({ slug, name })) } };
    }
    return shelfCache.shelf;
}

function studioPath(v: unknown) {
    const file = str(v);
    const m = Studio.STUDIO_RE.exec(file);
    if (!m) throw new HttpError(400, 'Invalid draft file');
    const full = path.join(STUDIO_DIR, file);
    if (!fs.existsSync(full)) throw new HttpError(404, 'Draft not found');
    return { full, file, writer: m[1]!, kind: m[2] as Studio.Kind };
}

/** Everything waiting to be reviewed, articles included, newest first. */
function studioDrafts() {
    const files = fs.existsSync(STUDIO_DIR) ? fs.readdirSync(STUDIO_DIR).filter((f) => Studio.STUDIO_RE.test(f)) : [];
    const others = files.map((file) => {
        const { full, writer, kind } = studioPath(file);
        const d = Studio.parseDraft(fs.readFileSync(full, 'utf-8'));
        const { stop, warn, words, links } = Studio.lint(kind, d, shelf());
        return { file, writer, kind: kind as string, title: d.fields.title || d.fields.name || file, sub: d.fields.author || d.fields.tagline || d.fields.caption || '', stop, warn, words, links, trend: '', modified: fs.statSync(full).mtimeMs };
    });
    const articles = listDrafts().map((d) => ({ file: d.file, writer: d.persona, kind: 'article', title: d.title || d.file, sub: d.description, stop: [] as string[], warn: d.warnings, words: d.words, links: d.citations, trend: d.trend, scene: fs.existsSync(scenePath(path.join(DRAFTS_DIR, d.file))), modified: Math.max(d.modified, fs.existsSync(headerPath(path.join(DRAFTS_DIR, d.file))) ? fs.statSync(headerPath(path.join(DRAFTS_DIR, d.file))).mtimeMs : 0) }));
    return [...others, ...articles].sort((a, b) => b.modified - a.modified);
}

const ideasPath = (slug: string) => path.join(IDEAS_DIR, `${slug}.json`);
const ideasOf = (slug: string) => (fs.existsSync(ideasPath(slug)) ? Studio.readIdeas(fs.readFileSync(ideasPath(slug), 'utf-8')) : []);

/** Trends that fit a writer: rising on Arabic Substack, and today's Google searches. Medicine goes to those who write about health. */
function trendsOf(p: PersonalBlogPerson, all = everyone()): Studio.Trend[] {
    const health = p.category === 'health';
    const day = annotatedDay(trendToday()) ?? annotatedDay(listDays()[0] ?? '');
    const kinds = readTrendCategories();
    const kindOf = (k: string) => kinds[normalizeKeyword(k)]?.category;
    const fits = (k: string, cats: string[]) => (health && kindOf(k) === 'medicine') || (cats.some((c) => p.also?.includes(c)) && !cats.some((c) => ['religion', 'islamic-fiqh', 'quran'].includes(c))) || matchPersona(k, cats, all)?.slug === p.slug;
    const google = (day?.google ?? []).filter((t) => !['news', 'sports', 'entertainment'].includes(kindOf(t.term) ?? '') && fits(t.term, [])).map((t) => ({ keyword: t.term, where: `Google ${t.geos.join(', ')}`, titles: t.news.map((n) => n.title) }));
    const catalog = (trendCache?.catalog ?? day?.catalog ?? []).filter((t) => fits(t.keyword, t.categories.map((c) => c.category))).map((t) => ({ keyword: t.keyword.replace(/_/g, ' '), where: `${t.recent} writers on Substack`, titles: t.titles }));
    // Few searches fit a writer; those that do are today's.
    return [...google.slice(0, 8), ...catalog.slice(0, 12)];
}

function studioOverview() {
    const all = everyone();
    return {
        ...personasOverview(),
        allDrafts: studioDrafts(),
        ideas: Object.fromEntries(all.map((p) => [p.slug, ideasOf(p.slug)])),
        trending: Object.fromEntries(all.map((p) => [p.slug, trendsOf(p, all)])),
        trendsAt: readDay(trendToday())?.updatedAt ?? null,
        fields: Studio.FIELDS,
        // Where the posts go: the live server, or the copy in `astro dev`.
        live: COMMUNITY_URL.startsWith('https://'),
    };
}

/** What a writer already has, so that nothing is made twice. */
function doneBy(p: PersonalBlogPerson): string[] {
    return [...(personaPosts().get(p.slug) ?? []).map((x) => x.title), ...(publishedCache.get(p.slug)?.titles ?? []), ...studioDrafts().filter((d) => d.writer === p.slug).map((d) => d.title)];
}

function startWriter(prompt: string, model: unknown, mode: string, label: string) {
    if (!AI_MODELS.includes(str(model))) throw new HttpError(400, `model must be one of ${AI_MODELS.filter(Boolean).join(', ')}`);
    if (personaSlot.proc) throw new HttpError(409, 'Claude is still busy with the last thing you asked for. Wait for it, or stop it');
    return startCommand(personaSlot, [BUN, path.join(ROOT, 'scripts/lib/claude-run.ts'), '--cwd', ROOT, ...(str(model) ? ['--model', str(model)] : []), '--', prompt], label, { mode, scopes: [] });
}

function studioMake(body: Body) {
    const p = writerOf(body.writer);
    const kind = str(body.kind);
    const topic = str(body.topic).replace(/\s+/g, ' ').trim().slice(0, 200);
    if (kind === 'article') return generatePersona({ ...body, slug: p.slug, topic });
    if (!Studio.isKind(kind)) throw new HttpError(400, 'Pick what to make');
    if (p.active === false) throw new HttpError(400, `${p.nameAr} is inactive`);
    const count = Math.min(3, Math.max(1, Math.round(Number(body.count) || 1)));
    fs.mkdirSync(STUDIO_DIR, { recursive: true });
    const s = shelf();
    const prompt = Studio.makePrompt(p, isMe(p.slug), kind, {
        dir: '.drafts/studio', topic, count, trends: topic ? [] : trendsOf(p), done: doneBy(p), idea: str(body.idea).slice(0, 300),
        have: kind === 'book' ? s.books.map((b) => b.title) : kind === 'person' ? s.people.map((x) => x.name) : [],
    });
    return startWriter(prompt, body.model, `studio:${p.slug}:${kind}`, `claude -p <${kind} for ${p.slug}${topic ? `: ${topic}` : ''}>`);
}

function studioIdeas(body: Body) {
    const p = writerOf(body.writer);
    fs.mkdirSync(IDEAS_DIR, { recursive: true });
    const out = path.relative(ROOT, ideasPath(p.slug));
    const prompt = Studio.ideasPrompt(p, isMe(p.slug), { out, trends: trendsOf(p), done: [...doneBy(p), ...ideasOf(p.slug).map((i) => i.title)], count: 8 });
    return startWriter(prompt, body.model, `studio:${p.slug}:ideas`, `claude -p <ideas for ${p.slug}>`);
}

function removeIdea(body: Body) {
    const p = writerOf(body.writer);
    fs.writeFileSync(ideasPath(p.slug), JSON.stringify(ideasOf(p.slug).filter((i) => i.id !== str(body.id)), null, 2));
    return { ok: true };
}

/** A draft's fields and text, and how the text will look. */
async function studioDraft(params: URLSearchParams) {
    const file = params.get('file') ?? '';
    const full = Studio.STUDIO_RE.test(file) ? studioPath(file).full : draftPath(file);
    const d = Studio.parseDraft(fs.readFileSync(full, 'utf-8'));
    return { ...d, html: await Studio.htmlOf(d.body) };
}

function studioSave(body: Body) {
    const file = str(body.file);
    const full = Studio.STUDIO_RE.test(file) ? studioPath(file).full : draftPath(file);
    const d = { fields: Object.fromEntries(Object.entries((body.fields ?? {}) as Body).map(([k, v]) => [k, str(v)])), body: str(body.body) };
    if (!d.body.trim()) throw new HttpError(400, 'The text is empty');
    // What isn't in a box stays: the writer and the trend of an article.
    const text = Studio.writeDraft({ fields: { ...Studio.parseDraft(fs.readFileSync(full, 'utf-8')).fields, ...d.fields }, body: d.body });
    if (text !== fs.readFileSync(full, 'utf-8')) fs.writeFileSync(full, text);
    return { ok: true };
}

function studioRemove(body: Body) {
    const file = str(body.file);
    if (!Studio.STUDIO_RE.test(file)) return removeDraft(body);
    fs.unlinkSync(studioPath(file).full);
    return { ok: true };
}

/** One drawn picture, as bytes. */
async function draw(html: string, width: number, height: number): Promise<Buffer> {
    const out = path.join(os.tmpdir(), `elhellal-${crypto.randomUUID()}.webp`);
    const run = headerQueue.then(() => renderPages([{ out, html, width, height }]));
    headerQueue = run.catch(() => {});
    try {
        if ((await run).length) throw new HttpError(500, 'Could not draw the picture');
        return fs.readFileSync(out);
    } finally {
        fs.rmSync(out, { force: true });
    }
}
function drawCard(file: string) {
    const { full, writer } = studioPath(file);
    const p = writerOf(writer);
    const { fields: f, body } = Studio.parseDraft(fs.readFileSync(full, 'utf-8'));
    return draw(cardHtml({ title: f.title ?? '', points: Studio.pointsOf(body), author: p.nameAr, kicker: p.tagline, source: f.source, accent: p.accent, style: p.style }), 1080, 1350);
}
const studioCard = async (params: URLSearchParams) => new Response(new Uint8Array(await drawCard(params.get('file') ?? '')), { headers: { 'content-type': 'image/webp', 'cache-control': 'no-store' } });

/** GET: a design in a colour, for the editor's picker and the writers' list. */
function studioArt(params: URLSearchParams) {
    return new Response(motif(params.get('style') ?? '', params.get('accent') ?? ''), { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'max-age=3600', 'content-security-policy': "default-src 'none'" } });
}

/** The banner and picture of the writers' pages (public/personas/): those missing, or all with `force`. */
async function drawWriterArt(writers = readPersonas().personas, force = false) {
    const jobs = writers.flatMap((p) => {
        const at = personaArt(p.slug);
        return [{ out: path.join(PUBLIC_DIR, at.cover), html: bannerHtml(p), width: 1500, height: 500 }, { out: path.join(PUBLIC_DIR, at.image), html: faceHtml(p), width: 256, height: 256 }];
    }).filter((j) => force || !fs.existsSync(j.out));
    const run = headerQueue.then(() => renderPages(jobs));
    headerQueue = run.catch(() => {});
    return run;
}
void drawWriterArt().catch((e) => console.error('writer art:', e));

// ─── Publishing on the community server ───

async function onServer<T>(at: string, body: Body | Uint8Array): Promise<T> {
    try {
        return (await (await community(at, body)).json()) as T;
    } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        const said: Record<string, string> = {
            'not found': 'The posts server doesn\'t know the Studio yet. Update it once: Publish → Single steps → Update the posts server',
            'arabic only': 'The server only takes Arabic letters: something here is in another script',
            'a reader has this handle': 'A reader already uses this writer\'s name as their username, so the writer can\'t have a page there',
            'no such writer': 'This account isn\'t on the server',
            'not a writer of the house': 'The server doesn\'t have this account in OWN_HANDLES (workers/community/wrangler.jsonc)',
        };
        throw new HttpError(e.status, said[e.message] ?? e.message);
    }
}
/** Posts as this writer. A house writer's page on the server is made or brought up to date first. */
async function publishAs(p: PersonalBlogPerson, post: Record<string, unknown>, ai: boolean, date?: number): Promise<{ id: string; url: string }> {
    const id = `n${Date.now()}${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`;
    if (foreignInPost(post) && (isMe(p.slug) || !houseArticle(post))) throw new HttpError(400, `“${foreignInPost(post)}” is not in Arabic letters`);
    await readyPage(p);
    await onServer('publish', { handle: p.slug, ai, date, post: { ...post, id } });
    publishedCache.delete(p.slug);
    const at = post.type === 'book' || post.type === 'person' ? `/${post.type}/${encodeURIComponent(String(post.slug))}/` : `/post/${id}/`;
    return { id, url: `${SITE_URL}${at}` };
}
async function readyPage(p: PersonalBlogPerson) {
    if (!isMe(p.slug)) await onServer('page', { handle: p.slug, name: p.nameAr, bio: p.bio, ...personaArt(p.slug) });
}
const uploadFor = async (p: PersonalBlogPerson, bytes: Uint8Array) => {
    await readyPage(p);
    return (await onServer<{ url: string }>(`upload/${p.slug}`, bytes)).url;
};
const SITE_URL = COMMUNITY_URL.startsWith('https://') ? SITE : new URL(COMMUNITY_URL).origin;

async function studioPublish(body: Body) {
    if (body.fields) studioSave(body);
    const { full, file, writer, kind } = studioPath(body.file);
    const p = writerOf(writer);
    const d = Studio.parseDraft(fs.readFileSync(full, 'utf-8'));
    const { stop } = Studio.lint(kind, d, shelf());
    if (stop.length) throw new HttpError(400, `Fix this first: ${stop.join(' · ')}`);
    const photo = kind === 'photo' ? await uploadFor(p, new Uint8Array(await drawCard(file))) : '';
    const done = await publishAs(p, await Studio.toPost(kind, d, shelf(), photo), body.ai !== false);
    fs.unlinkSync(full);
    return { ok: true, ...done };
}

/** The owner's article goes on their account like one they wrote in the site's own editor; its /articles/ page follows with the next publish. */
async function publishMyArticle(p: PersonalBlogPerson, full: string, a: { title: string; markdown: string; tags: string; category: string; ai: boolean }) {
    if (!data.articles.some((c) => c.category === a.category)) throw new HttpError(400, 'Pick a category');
    const header = headerPath(full);
    if (!fs.existsSync(header) || (!fs.existsSync(scenePath(full)) && fs.statSync(header).mtimeMs < fs.statSync(full).mtimeMs)) await drawDraftHeaders([path.basename(full)], true);
    const cover = fs.existsSync(header) ? await uploadFor(p, new Uint8Array(fs.readFileSync(header))) : '';
    const { id, url } = await publishAs(p, { type: 'article', title: a.title, html: await Studio.htmlOf(a.markdown), cover, category: a.category, tags: Studio.tagsOf(a.tags) }, a.ai);
    fs.unlinkSync(full);
    fs.rmSync(header, { force: true });
    fs.rmSync(scenePath(full), { force: true });
    return followOnMain({ ok: true, id, url, file: `${p.nameAr}'s page` });
}

let saidCache: { at: number; lines: Array<Studio.SaidLine & { key: string }> } | null = null;
function said() {
    const file = path.join(ROOT, '../elhellal-quotes/src/data/quotes.json');
    const at = fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
    if (saidCache?.at !== at) {
        saidCache = { at, lines: readSpeakers().flatMap((w) => {
            const from = new Map(w.books.flatMap((b) => b.quotes.map((q) => [q, b.title] as const)));
            return linesOf(w).map((q) => ({ id: q.id, text: q.text, who: w.name, ...(from.has(q) ? { source: from.get(q)! } : {}), likes: q.likes ?? 0, key: matchKey(`${q.text} ${w.name}`) }));
        }) };
    }
    return saidCache.lines;
}
const studioQuotes = (params: URLSearchParams) => ({ quotes: Studio.findQuotes(said(), params.get('q') ?? '') });

/** One from the collection (by id, so its words and its author are the collection's), or typed in. */
async function studioQuote(body: Body) {
    const p = writerOf(body.writer);
    const line = body.id ? said().find((l) => l.id === str(body.id)) : null;
    if (body.id && !line) throw new HttpError(404, 'That quote is gone from the collection');
    const q = line ? { text: line.text, author: line.who, source: line.source ?? '' } : { text: str(body.text).trim(), author: str(body.author).trim(), source: str(body.source).trim() };
    if (!q.text || !q.author) throw new HttpError(400, 'A quote needs its words and who said them');
    // Nobody wrote anything here with AI: these are somebody's own words.
    return { ok: true, ...(await publishAs(p, { type: 'quote', q, tags: Studio.tagsOf(str(body.tags) || q.author) }, false)) };
}

/** Renames a post on the server; the page of an article follows. */
async function studioRetitle(body: Body) {
    const p = writerOf(body.writer);
    const title = str(body.title).replace(/\s+/g, ' ').trim();
    if (isMe(p.slug) && foreignInPost({ title })) throw new HttpError(400, `“${foreignInPost({ title })}” is not in Arabic letters`);
    await onServer('retitle', { handle: p.slug, id: str(body.id), title });
    const mine = (personaPosts().get(p.slug) ?? []).find((x) => x.communityId === str(body.id));
    if (mine) {
        const file = path.join(CONTENT_DIR, mine.collection, `${mine.slug}.md`);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf-8').replace(/^title:.*$/m, () => `title: ${yamlString(title)}`));
    }
    publishedCache.delete(p.slug);
    return followOnMain({ ok: true });
}

/** A picture of the owner's choosing, for any writer. */
async function studioPicture(body: Body) {
    const p = writerOf(body.writer);
    const bytes = Uint8Array.from(Buffer.from(str(body.data).replace(/^data:[^,]*,/, ''), 'base64'));
    if (!bytes.length) throw new HttpError(400, 'Pick a picture');
    if (bytes.length > 10_000_000) throw new HttpError(413, 'The picture is over 10 MB');
    const post = { type: 'photo', text: str(body.caption).trim(), tags: Studio.tagsOf(str(body.tags)) };
    if (foreignInPost(post)) throw new HttpError(400, `“${foreignInPost(post)}” is not in Arabic letters`);
    return { ok: true, ...(await publishAs(p, { ...post, photos: [await uploadFor(p, bytes)] }, body.ai === true)) };
}

/** Puts the owner's header design (and bio) on their page. */
async function studioBanner() {
    const { me } = readPersonas();
    const cover = await uploadFor(me, new Uint8Array(await draw(bannerHtml(me), 1500, 500)));
    await onServer('page', { handle: me.slug, bio: me.bio, cover });
    return { ok: true };
}

const publishedCache = new Map<string, { at: number; waiting: string[]; titles: string[]; total: number; posts: Body[]; page: Body | null }>();
/** What readers see of a writer on the server. */
async function studioPublished(params: URLSearchParams) {
    const p = writerOf(params.get('writer'));
    const kept = publishedCache.get(p.slug);
    if (kept && Date.now() - kept.at < 60_000) return kept;
    // `now`: the server keeps an answer to the same address for a minute.
    const res = await fetch(`${COMMUNITY_URL}/writer/${p.slug}?now=${Date.now()}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!res || (!res.ok && res.status !== 404)) throw new HttpError(502, `The posts server didn't answer (${COMMUNITY_URL})`);
    const got = res.ok ? ((await res.json()) as any) : { posts: [], total: 0, author: null };
    const slim = got.posts.filter((x: any) => !x.reblog).map((x: any) => ({
        id: x.id, type: x.type, date: x.date, ai: !!x.ai,
        title: x.title || x.entry?.title || x.entry?.name || x.q?.text || [...shelf().books.map((b) => ({ slug: b.slug, t: b.title })), ...shelf().people.map((y) => ({ slug: y.slug, t: y.name }))].find((y) => y.slug === x.slug)?.t || x.text || '',
        url: `${SITE_URL}${(x.type === 'book' || x.type === 'person') && x.slug ? `/${x.type}/${encodeURIComponent(x.slug)}/` : `/post/${x.id}/`}`,
    }));
    // House articles come with a publish of the site: say which of the newest are still waiting for one.
    const newest = (personaPosts().get(p.slug) ?? []).filter((a) => !a.communityId).sort((a, b) => b.pubDate.localeCompare(a.pubDate)).slice(0, 5);
    const waiting = isMe(p.slug) ? [] : (await Promise.all(newest.map(async (a) => {
        const r = await fetch(`${SITE}/articles/${encodeURIComponent(a.slug)}/`, { method: 'HEAD', signal: AbortSignal.timeout(10_000) }).catch(() => null);
        return r?.status === 404 ? a.slug : '';
    }))).filter(Boolean);
    const out = { at: Date.now(), waiting, titles: slim.map((x: any) => String(x.title).slice(0, 120)), total: got.total, posts: slim, page: got.author && { cover: got.author.cover, bio: got.author.bio, name: got.author.name } };
    publishedCache.set(p.slug, out);
    return out;
}

// ─── Roadmap: the platform plan as a to-do list (scripts/admin/roadmap.json, committed) ───
const ROADMAP_JSON = path.join(ROOT, 'scripts/admin/roadmap.json');
const ROADMAP_STATUSES = ['todo', 'doing', 'done', 'dropped'];
type RoadmapItem = { id: string; title: string; detail?: string; status: string; done_at?: string };
type Roadmap = { vision: string; stages: { id: string; title: string; window: string; goal: string; items: RoadmapItem[] }[] };

const readRoadmap = () => readJson<Roadmap>(ROADMAP_JSON);

/** Adds, edits or removes one roadmap item: { stage, id?, title?, detail?, status?, remove? }. */
function saveRoadmapItem(body: Body) {
    const data = structuredClone(readRoadmap());
    const stage = data.stages.find((s) => s.id === body.stage);
    if (!stage) throw new HttpError(404, `stage ${String(body.stage)} not found`);
    const id = typeof body.id === 'string' ? body.id : '';
    const i = stage.items.findIndex((x) => x.id === id);
    if (body.remove) {
        if (i < 0) throw new HttpError(404, `item ${id} not found`);
        stage.items.splice(i, 1);
    } else {
        const item: RoadmapItem = i >= 0 ? stage.items[i]! : { id: `item-${Date.now().toString(36)}`, title: '', status: 'todo' };
        if (typeof body.title === 'string') item.title = body.title.trim();
        if (typeof body.detail === 'string') { if (body.detail.trim()) item.detail = body.detail.trim(); else delete item.detail; }
        if (typeof body.status === 'string') {
            if (!ROADMAP_STATUSES.includes(body.status)) throw new HttpError(400, `bad status ${body.status}`);
            if (body.status === 'done' && item.status !== 'done') item.done_at = new Date().toISOString().slice(0, 10);
            if (body.status !== 'done') delete item.done_at;
            item.status = body.status;
        }
        if (!item.title) throw new HttpError(400, 'title is required');
        if (i < 0) stage.items.push(item);
    }
    writeJson(ROADMAP_JSON, data);
    return data;
}

// ─── Trending tab: a daily log of trending keywords (scripts/lib/trend-history.ts) ───
// Snapshotted on start and every 3 hours while the admin runs; each run merges into the day's file.

let trendRun: Promise<unknown> | null = null;
function snapshotTrends() {
    trendRun ??= snapshot(data.articles)
        .then((d) => console.log(`📈 Trends ${d.date}: ${d.google.length} Google, ${d.catalog.length} catalog`))
        .catch((e) => console.warn('📈 Trends snapshot failed:', e?.message ?? e))
        .then(() => categorizeTrends())
        .finally(() => (trendRun = null));
    return trendRun;
}
let categorizeError = '';
/** Files new keywords under a category (headless Claude); errors are shown in the tab. */
async function categorizeTrends() {
    try {
        const n = await categorize();
        categorizeError = '';
        if (n) console.log(`🏷️  Categorized ${n} trending keyword(s)`);
    } catch (e: any) {
        categorizeError = String(e?.message ?? e);
        console.warn('🏷️  Categorize failed:', categorizeError);
    }
}

if (QUIET) {
    // Only what is asked for.
} else if (isStale(3)) snapshotTrends();
else if (uncategorized().length) trendRun ??= categorizeTrends().finally(() => (trendRun = null));
if (!QUIET) setInterval(() => isStale(3) && snapshotTrends(), 15 * 60000);

function trendingDay(params: URLSearchParams) {
    const days = listDays();
    const date = params.get('date') || days[0] || trendToday();
    return {
        today: trendToday(),
        running: !!trendRun,
        uncategorized: uncategorized().length,
        categorizeError,
        dates: days.map((d) => {
            const x = readDay(d);
            return { date: d, google: x?.google.length ?? 0, catalog: x?.catalog.length ?? 0 };
        }),
        day: annotatedDay(date),
    };
}

async function categorizeTrending() {
    await (trendRun ??= categorizeTrends().finally(() => (trendRun = null)));
    return { ok: true };
}

function setTrendCategory(body: Body) {
    setCategory(String(body.term ?? ''), String(body.category ?? ''));
    return { ok: true };
}

async function refreshTrending() {
    await (trendRun ?? snapshotTrends());
    return trendingDay(new URLSearchParams());
}

const POST: Record<string, (body: Body) => unknown | Promise<unknown>> = {
    '/api/roadmap/item': saveRoadmapItem,
    '/api/studio/make': studioMake,
    '/api/studio/ideas': studioIdeas,
    '/api/studio/idea/remove': removeIdea,
    '/api/studio/scene': redrawScene,
    '/api/studio/retitle': studioRetitle,
    '/api/studio/golive': studioGoLive,
    '/api/studio/save': studioSave,
    '/api/studio/remove': studioRemove,
    '/api/studio/publish': studioPublish,
    '/api/studio/quote': studioQuote,
    '/api/studio/picture': studioPicture,
    '/api/studio/banner': studioBanner,
    '/api/personas/save': savePersona,
    '/api/personas/remove': removePersona,
    '/api/personas/caps': saveCaps,
    '/api/personas/generate': generatePersona,
    '/api/personas/stop': () => stopJob(personaSlot),
    '/api/personas/draft': saveDraft,
    '/api/personas/draft/remove': removeDraft,
    '/api/personas/draft/approve': approveDraft,
    '/api/personas/draft/header': redrawDraftHeader,
    '/api/personas/suggest': suggestPersonas,
    '/api/personas/suggestions/remove': removeSuggestion,
    '/api/trending/refresh': refreshTrending,
    '/api/trending/categorize': categorizeTrending,
    '/api/trending/category': setTrendCategory,
    '/api/remove': removeAction,
    '/api/authors/block': blockAuthor,
    '/api/authors/unblock': unblockAuthor,
    '/api/restore': restoreArticle,
    '/api/edit': editArticle,
    '/api/decide': decide,
    '/api/reload': () => (reload(), { ok: true }),
    '/api/pins/run': runPins,
    '/api/pins/stop': () => stopJob(pinSlot),
    '/api/import/run': runImport,
    '/api/import/stop': () => stopJob(importSlot),
    '/api/candidates/add': addCandidates,
    '/api/candidates/remove': removeCandidates,
    '/api/candidates/merge': () => ({ added: mergeDiscovery() }),
    '/api/candidates/count': countCandidatePosts,
    '/api/discover/run': runDiscover,
    '/api/discover/stop': () => stopJob(discoverSlot),
    '/api/publish/run': runPublish,
    '/api/publish/stop': () => stopJob(publishSlot),
    '/api/publish/commit': commitData,
    '/api/publish/commit-all': commitAllSites,
    '/api/health/rewrite': rewriteCatalog,
    '/api/social/run': runSocial,
    '/api/social/stop': () => stopJob(socialSlot),
    '/api/social/open': openOutput,
    '/api/social/tiktok-chrome': tiktokPostInChrome,
    '/api/social/coverage': setSocialCoverage,
    '/api/social/x-plan': saveXPlan,
    '/api/tumblr/delete': tumblrDelete,
    '/api/quiz/tumblr/preview': quizTumblrPreview,
    '/api/quiz/tumblr/list': quizTumblrList,
    '/api/quiz/tumblr/run': quizTumblrRun,
    '/api/tumblr/disconnect': () => (Tumblr.disconnect(), { ok: true }),
    '/api/media/delete': deleteMedia,
    '/api/sites/run': runSite,
    '/api/sites/stop': () => stopJob(sitesSlot),
    '/api/sites/ai': runAi,
    '/api/sites/commit': commitSite,
    '/api/quotes/edit': editQuote,
    '/api/quotes/goodreads-scan': scanGoodreads,
    '/api/quotes/goodreads-set': setGoodreadsAuthors,
    '/api/quotes/remove': removeQuotes,
    '/api/quotes/remove-author': removeQuoteAuthor,
    '/api/entries/save': saveEntry,
    '/api/entries/remove': removeEntry,
    '/api/entries/markdown': saveMarkdown,
    '/api/quiz/bank/edit': editBank,
    '/api/quiz/batch/open': openQuizBatch,
    '/api/quiz/reports/clear': clearQuizReport,
    '/api/quiz/gate': addQuizGate,
    '/api/quiz/bank/add': addBankRow,
    '/api/quiz/ios/open': openIos,
    '/api/quiz/journey/save': saveJourney,
    '/api/leads/status': setLeadStatus,
    '/api/leads/add': addLead,
    '/api/leads/remove': removeLeads,
    '/api/leads/scrape': runLeadScrape,
    '/api/leads/build': runBlogBuild,
    '/api/leads/deploy': deployArticle,
    '/api/leads/stop': () => stopJob(leadSlot),
    '/api/leads/article': saveBlogArticle,
    '/api/leads/article/remove': removeBlogArticle,
    '/api/leads/x-url': setXUrl,
    '/api/leads/copy-x': copyForX,
    '/api/leads/write': writeLeads,
    '/api/leads/publish': publishLead,
    '/api/push/send': pushSend,
    '/api/push/clear': pushClearOutbox,
    '/api/submissions/approve': approveSubmission,
    '/api/submissions/reject': rejectSubmission,
    '/api/community/decide': communityDecide,
    '/api/community/block': communityBlock,
    '/api/community/main': communityMain,
};

const GET: Record<string, (params: URLSearchParams) => unknown | Promise<unknown>> = {
    '/api/stats': stats,
    '/api/roadmap': readRoadmap,
    '/api/articles': listArticles,
    '/api/authors': listAuthors,
    '/api/review': listReview,
    '/api/blocked': listBlocked,
    '/api/pins/status': pinStatus,
    '/api/pins/job': pinJobState,
    '/api/import/job': importState,
    '/api/candidates': listCandidates,
    '/api/discover/job': discoverState,
    '/api/discover/trending': discoverTrending,
    '/api/publish/job': publishState,
    '/api/publish/git': gitState,
    '/api/health': listHealth,
    '/api/social/job': socialState,
    '/api/social/snippet': socialSnippet,
    '/api/social/x-plan': xPlan,
    '/api/social/x-card': xCard,
    '/api/social/tiktok-prompt': tiktokPrompt,
    '/api/tumblr/connect': tumblrConnect,
    '/api/tumblr/callback': tumblrCallback,
    '/api/quiz/tumblr': quizTumblrBlogs,
    '/api/tumblr/status': tumblrStatus,
    '/api/tumblr/queue': tumblrQueue,
    '/api/tumblr/top': tumblrTop,
    '/api/media': listMedia,
    '/api/dashboard': statsDashboard,
    '/api/sites': sitesOverview,
    '/api/sites/job': sitesJob,
    '/api/sites/ai': aiInfo,
    '/api/quotes': listQuotes,
    '/api/quotes/goodreads-authors': goodreadsAuthors,
    '/api/entries': listCollection,
    '/api/entries/markdown': readMarkdown,
    '/api/quiz/bank': listBank,
    '/api/quiz/reports': quizReports,
    '/api/quiz/stats': quizStats,
    '/api/quiz/daily': quizDaily,
    '/api/quiz/languages': quizLanguages,
    '/api/quiz/packs': quizPacks,
    '/api/quiz/journey': quizJourney,
    '/api/quiz/journey/find': findJourney,
    '/api/quiz/batches': quizBatches,
    '/api/quiz/batch/prompt': quizBatchPrompt,
    '/api/leads': listLeads,
    '/api/blog/articles': listBlogArticles,
    '/api/leads/job': leadJob,
    '/api/leads/live': checkLive,
    '/api/leads/article': readBlogArticle,
    '/api/push/stats': pushStats,
    '/api/push/audience': pushAudience,
    '/api/submissions': listSubmissions,
    '/api/community/queue': communityQueue,
    '/api/community/image': communityImage,
    '/api/studio': studioOverview,
    '/api/studio/draft': studioDraft,
    '/api/studio/card': studioCard,
    '/api/studio/quotes': studioQuotes,
    '/api/studio/published': studioPublished,
    '/api/studio/art': studioArt,
    '/api/personas': personasOverview,
    '/api/personas/draft/header': draftHeader,
    '/api/personas/job': (params) => ({ job: personaSlot.job ? publicJob(personaSlot.job, Number(params.get('from')) || 0) : null }),
    '/api/personas/draft': readDraft,
    '/api/personas/trends': trendsOverview,
    '/api/trending': trendingDay,
};

const server = {
    port: PORT,
    // Some handlers (Substack fetches, catalog-wide stats) outlast Bun's 10s default; 255 is the max.
    idleTimeout: 255,
    async fetch(req: Request) {
        const url = new URL(req.url);
        // Reject other hostnames (DNS rebinding) and cross-site writes: browsers
        // won't send the custom header cross-origin without a preflight we never answer.
        if (!HOSTS.has(req.headers.get('host') ?? '')) return new Response('Forbidden', { status: 403 });
        try {
            if (req.method === 'GET' && url.pathname === '/') {
                return new Response(Bun.file(PAGE), { headers: { 'content-type': 'text/html; charset=utf-8' } });
            }
            if (req.method === 'GET' && url.pathname === '/studio.js') return new Response(Bun.file(path.join(path.dirname(PAGE), 'studio.js')), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
            if (req.method === 'GET' && GET[url.pathname]) {
                const out = await GET[url.pathname]!(url.searchParams);
                return out instanceof Response ? out : json(out);
            }
            if (req.method === 'POST' && POST[url.pathname]) {
                const origin = req.headers.get('origin');
                if (req.headers.get('x-admin') !== '1' || (origin && !HOSTS.has(URL.parse(origin)?.host ?? ''))) {
                    return new Response('Forbidden', { status: 403 });
                }
                const body = ((await req.json().catch(() => ({}))) ?? {}) as Body;
                return json(await POST[url.pathname]!(body));
            }
            return new Response('Not found', { status: 404 });
        } catch (err) {
            if (err instanceof HttpError) return json({ error: err.message }, err.status);
            if (err instanceof Tumblr.TumblrError) return json({ error: err.message }, err.status === 401 ? 401 : 502);
            console.error(err);
            return json({ error: String(err) }, 500);
        }
    },
};
Bun.serve({ ...server, hostname: '127.0.0.1' });
// Browsers try ::1 first for "localhost". Left free, a second `bun run dev` lands there
// and http://localhost:4322 shows the site instead of the admin.
let address = `http://localhost:${PORT}`;
try {
    Bun.serve({ ...server, hostname: '::1' });
} catch (e) {
    if ((e as { code?: string }).code === 'EADDRINUSE') {
        address = `http://127.0.0.1:${PORT}`;
        console.log(`⚠️  Another program (probably a second \`bun run dev\`) already answers at http://localhost:${PORT}. Use the address below, or stop it and restart the admin.`);
    }
}

console.log(`🛠️  Admin panel: ${address}`);
console.log('   Changes are written to src/data/ immediately — review with `git diff`.');
