// Daily trending-keyword log for the admin panel's Trending tab.
// One file per day in .trends/<YYYY-MM-DD>.json (gitignored). Each snapshot of a day merges
// into its file, so a day's list holds every Google search trend seen that day (Google's RSS
// only shows the last ~24h, so missed days can't be filled in later) plus the latest
// catalog keywords rising on Arabic Substack.
// Written by the admin server (on start and every few hours while it runs) and by
// `bun run trends` (for cron / launchd).
// Each keyword gets a category (which elhellal site it could feed: books, biographies, quiz…,
// or noise like sports/news) from a headless `claude -p` (Haiku) call, cached per keyword in
// .trends/categories.json so it's asked once; manual changes in the admin win over Claude.
import fs from 'node:fs';
import path from 'node:path';
import type { Category } from '../../src/types/index.ts';
import { catalogTrends, googleTrends, normalizeKeyword, type CatalogTrend, type GoogleTrend } from './trends.ts';

export const TRENDS_DIR = path.join(import.meta.dirname, '../../.trends');
const CATEGORIES_JSON = path.join(TRENDS_DIR, 'categories.json');
const SISTER_JSON = path.join(import.meta.dirname, '../../src/data/sister-sites.json');

/** Where a trending keyword could go. Order = display order in the admin. */
export const TREND_CATEGORIES = {
    books: 'A book, novel or literary work (or a famous author mostly known for one)',
    biographies: 'Any named person: athletes, players, coaches, celebrities, singers, actors, politicians, leaders, writers, scientists, historical figures, founders, influencers',
    quotes: 'A saying, proverb, poem line or wisdom people search for',
    quiz: 'General-knowledge trivia: geography, history, science, language, a famous date or fact',
    articles: 'An evergreen topic worth a long-form essay: technology, AI, psychology, health habits, economy, business, education, culture, religion, society',
    medicine: 'Medicine, a disease, a drug, nutrition science or medical studies',
    sports: 'Matches, teams, clubs, results, leagues, tournaments (not a player by name)',
    news: 'Breaking news, politics, war, crime, accidents, government decisions, exams results, holidays dates (not a person by name)',
    entertainment: 'TV series, shows, films, songs, albums, games (not a person by name)',
    other: 'Weather, shopping, services, prices, anything else',
} as const;
export type TrendCategory = keyof typeof TREND_CATEGORIES;

interface CategoryEntry { category: TrendCategory; note?: string; manual?: boolean; at: string }

export interface DayGoogleTrend extends GoogleTrend {
    /** ISO time it was first seen that day. */
    firstSeen: string;
}

export interface TrendDay {
    date: string;
    updatedAt: string;
    /** Snapshots merged into this day. */
    runs: number;
    google: DayGoogleTrend[];
    catalog: CatalogTrend[];
    errors: string[];
}

/** Local calendar date (the admin runs on the user's machine). */
export const today = () => new Date().toLocaleDateString('en-CA');

const fileOf = (date: string) => path.join(TRENDS_DIR, `${date}.json`);

export function readDay(date: string): TrendDay | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    try {
        return JSON.parse(fs.readFileSync(fileOf(date), 'utf8')) as TrendDay;
    } catch {
        return null;
    }
}

/** Saved dates, newest first. */
export function listDays(): string[] {
    try {
        return fs
            .readdirSync(TRENDS_DIR)
            .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
            .map((f) => f.slice(0, 10))
            .sort()
            .reverse();
    } catch {
        return [];
    }
}

/** Fetches Google + catalog trends now and merges them into today's file. */
export async function snapshot(categories: Category[]): Promise<TrendDay> {
    const date = today();
    const now = new Date().toISOString();
    const g = await googleTrends().catch((e) => ({ trends: [] as GoogleTrend[], errors: [String(e?.message ?? e)] }));
    const prev = readDay(date);
    const google = new Map<string, DayGoogleTrend>((prev?.google ?? []).map((t) => [normalizeKeyword(t.term), t]));
    for (const t of g.trends) {
        const key = normalizeKeyword(t.term);
        const e = google.get(key);
        if (!e) google.set(key, { ...t, firstSeen: now });
        else {
            e.traffic = Math.max(e.traffic, t.traffic);
            for (const geo of t.geos) if (!e.geos.includes(geo)) e.geos.push(geo);
            if (e.news.length < 3) e.news.push(...t.news.filter((n) => !e.news.some((m) => m.url === n.url)).slice(0, 3 - e.news.length));
        }
    }
    const day: TrendDay = {
        date,
        updatedAt: now,
        runs: (prev?.runs ?? 0) + 1,
        google: [...google.values()].sort((a, b) => b.traffic - a.traffic),
        catalog: catalogTrends(categories),
        errors: g.errors,
    };
    fs.mkdirSync(TRENDS_DIR, { recursive: true });
    fs.writeFileSync(fileOf(date), JSON.stringify(day, null, 2) + '\n');
    return day;
}

/** True when today has no snapshot yet, or the last one is older than `maxAgeH` hours. */
export function isStale(maxAgeH: number): boolean {
    const d = readDay(today());
    return !d || Date.now() - Date.parse(d.updatedAt) > maxAgeH * 3600000;
}

/**
 * A day with history annotations: `days` = how many of the last 30 saved days a keyword
 * appeared on, `isNew` = not on the previous saved day.
 */
export function annotatedDay(date: string) {
    const day = readDay(date);
    if (!day) return null;
    const all = listDays().filter((d) => d <= date).slice(0, 31);
    const before = all.filter((d) => d < date).map(readDay).filter((d): d is TrendDay => !!d);
    const count = (pick: (d: TrendDay) => string[]) => {
        const m = new Map<string, number>();
        for (const d of before) for (const k of new Set(pick(d).map(normalizeKeyword))) m.set(k, (m.get(k) ?? 0) + 1);
        return m;
    };
    const gCount = count((d) => d.google.map((t) => t.term));
    const cCount = count((d) => d.catalog.map((t) => t.keyword));
    const prev = before[0];
    const cats = readCategories();
    const sisters = sisterIndex();
    const label = (text: string) => {
        const e = cats[normalizeKeyword(text)];
        return { category: e?.category ?? null, note: e?.note ?? '', manual: !!e?.manual, sister: sisterMatch(sisters, text) };
    };
    const prevG = new Set(prev?.google.map((t) => normalizeKeyword(t.term)));
    const prevC = new Set(prev?.catalog.map((t) => normalizeKeyword(t.keyword)));
    return {
        ...day,
        categories: TREND_CATEGORIES,
        google: day.google.map((t) => {
            const k = normalizeKeyword(t.term);
            return { ...t, ...label(t.term), days: (gCount.get(k) ?? 0) + 1, isNew: !!prev && !prevG.has(k) };
        }),
        catalog: day.catalog.map((t) => {
            const k = normalizeKeyword(t.keyword);
            return { ...t, ...label(t.keyword), days: (cCount.get(k) ?? 0) + 1, isNew: !!prev && !prevC.has(k) };
        }),
    };
}

// ─── Categories ───

export function readCategories(): Record<string, CategoryEntry> {
    try {
        return JSON.parse(fs.readFileSync(CATEGORIES_JSON, 'utf8'));
    } catch {
        return {};
    }
}

function writeCategories(c: Record<string, CategoryEntry>) {
    fs.mkdirSync(TRENDS_DIR, { recursive: true });
    fs.writeFileSync(CATEGORIES_JSON, JSON.stringify(c, null, 1) + '\n');
}

export function setCategory(term: string, category: string) {
    if (!(category in TREND_CATEGORIES)) throw new Error(`Unknown category: ${category}`);
    const c = readCategories();
    c[normalizeKeyword(term)] = { category: category as TrendCategory, manual: true, at: new Date().toISOString() };
    writeCategories(c);
}

/** Every keyword in the saved days with no category yet. */
export function uncategorized(dates = listDays().slice(0, 7)): string[] {
    const c = readCategories();
    const out = new Map<string, string>();
    for (const d of dates.map(readDay)) {
        if (!d) continue;
        for (const t of [...d.google.map((x) => x.term), ...d.catalog.map((x) => x.keyword)]) {
            const k = normalizeKeyword(t);
            if (!c[k] && !out.has(k)) out.set(k, t);
        }
    }
    return [...out.values()];
}

/** Asks Claude (headless, no tools) to categorize `terms`; saves and returns how many were filed. */
export async function categorize(terms = uncategorized(), model = 'haiku', { force = false } = {}): Promise<number> {
    if (!terms.length) return 0;
    let filed = 0;
    for (let i = 0; i < terms.length; i += 80) {
        const batch = terms.slice(i, i + 80);
        const prompt = [
            'You sort trending search keywords (mostly Arabic, from Google Trends in Arab countries and from Arabic Substack) for elhellal, a family of Arabic sites: an articles directory, a books-summaries site, a biographies site, a quotes site, a general-knowledge quiz, and a medicine blog.',
            'Pick exactly one category per keyword:',
            ...Object.entries(TREND_CATEGORIES).map(([k, v]) => `- ${k}: ${v}`),
            'A keyword that is a person\'s name (in any language) is ALWAYS biographies, whatever they are famous for: e.g. a footballer, a singer, a president.',
            'When a keyword fits a content category (books, biographies, quotes, quiz, articles, medicine) prefer it over news/sports/entertainment only if an evergreen page could be written on it.',
            'Reply with ONLY a JSON array, no prose, one object per keyword in the same order: {"k": "<keyword exactly as given>", "c": "<category>", "n": "<at most 8 words in English: what it is>"}.',
            'Keywords:',
            ...batch.map((t) => `- ${t}`),
        ].join('\n');
        // The claude.ai login, not elhellal/.env's API key (same as scripts/lib/claude-run.ts).
        const { ANTHROPIC_API_KEY: _key, ...env } = process.env;
        const proc = Bun.spawn(['claude', '-p', prompt, '--model', model, '--output-format', 'json', '--tools', ''], {
            env, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', timeout: 240000,
        });
        const [out, err] = [await new Response(proc.stdout).text(), await new Response(proc.stderr).text()];
        if ((await proc.exited) !== 0) throw new Error(`claude exited ${proc.exitCode}: ${(err || out).slice(0, 300)}`);
        const text = String(JSON.parse(out).result ?? '');
        const json = text.slice(text.indexOf('['), text.lastIndexOf(']') + 1);
        const rows = JSON.parse(json) as { k: string; c: string; n?: string }[];
        const c = readCategories();
        const at = new Date().toISOString();
        rows.forEach((r, j) => {
            const term = batch.includes(r.k) ? r.k : batch[j];
            if (!term || !(r.c in TREND_CATEGORIES)) return;
            const k = normalizeKeyword(term);
            if (c[k]?.manual || (c[k] && !force)) return;
            c[k] = { category: r.c as TrendCategory, note: r.n, at };
            filed++;
        });
        writeCategories(c);
    }
    return filed;
}

/** Re-asks Claude for every cached keyword you haven't set by hand (after the categories change). */
export function recategorizeAll(model = 'haiku') {
    const c = readCategories();
    return categorize(Object.keys(c).filter((k) => !c[k]!.manual), model, { force: true });
}

/** Pages on the sibling sites (books / biographies / quotes) whose title matches a keyword. */
function sisterIndex() {
    const idx = new Map<string, { site: string; title: string; url: string }>();
    try {
        const s = JSON.parse(fs.readFileSync(SISTER_JSON, 'utf8')) as Record<string, { title: string; url: string }[]>;
        for (const site of ['books', 'biographies', 'quotes']) {
            for (const x of s[site] ?? []) {
                const k = normalizeKeyword(x.title);
                if (k.length >= 4 && !idx.has(k)) idx.set(k, { site, title: x.title, url: x.url });
            }
        }
    } catch {}
    // Pages written locally since the last snapshot (e.g. bulk-generated from this tab), not deployed yet.
    const local: [string, string, (x: Record<string, string>) => string, (x: Record<string, string>) => string][] = [
        ['books', '../../../elhellal-books/src/data/books.json', (x) => x.title ?? '', (x) => `https://books.elhellal.com/${encodeURIComponent(x.slug ?? '')}/`],
        ['biographies', '../../../elhellal-biographies/src/data/authors.json', (x) => x.name ?? '', (x) => `https://biographies.elhellal.com/${encodeURIComponent(x.slug ?? '')}/`],
    ];
    for (const [site, rel, title, url] of local) {
        try {
            for (const x of JSON.parse(fs.readFileSync(path.join(import.meta.dirname, rel), 'utf8')) as Record<string, string>[]) {
                const k = normalizeKeyword(title(x) ?? '');
                if (k.length >= 4 && !idx.has(k)) idx.set(k, { site, title: title(x), url: url(x) });
            }
        } catch {}
    }
    return idx;
}

function sisterMatch(idx: ReturnType<typeof sisterIndex>, text: string) {
    const k = normalizeKeyword(text);
    const exact = idx.get(k);
    if (exact) return exact;
    for (const [title, x] of idx) if (title.length >= 6 && (k.includes(title) || (k.length >= 6 && title.includes(k)))) return x;
    return null;
}
