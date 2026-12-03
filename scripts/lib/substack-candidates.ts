// The Import tab's list of Substack authors to import (.substack-discovery/candidates.json):
// added by hand, or by a discovery run (scripts/discover-substack.ts → latest.json, merged here).
// A discovered author also carries the posts that matched a trending keyword; scripts/discover-daily.ts
// imports just those first (summarized by Ollama), and the author stays listed until their whole
// archive is imported from the Import tab.

import fs from 'node:fs';
import path from 'node:path';
import { readArticles } from '../../src/lib/articles-store.ts';
import { loadBlocklist } from './moderation.ts';

export const DISCOVERY_DIR = path.join(import.meta.dirname, '../../.substack-discovery');
export const CANDIDATES_PATH = path.join(DISCOVERY_DIR, 'candidates.json');
export const DAILY_PATH = path.join(DISCOVERY_DIR, 'daily.json');

/** Trending posts imported per new author (most liked first). */
export const TRENDING_POSTS_PER_AUTHOR = 5;

export type TrendingStatus = 'added' | 'exists' | 'skipped' | 'failed';

export interface TrendingPost {
    title: string;
    url: string;
    /** "subdomain/slug", what import-substack2.ts --posts takes */
    ref: string;
    keyword?: string | undefined;
    date?: string | undefined;
    reactions?: number | undefined;
    /** Unset until an import has tried it */
    status?: TrendingStatus | undefined;
}

export interface Candidate {
    username: string;
    source: 'manual' | 'discover';
    added_at: string;
    name?: string | undefined;
    score?: number | undefined;
    matches?: number | undefined;
    reactions?: number | undefined;
    keywords?: string[] | undefined;
    latest_post?: string | undefined;
    sample?: { title: string; url: string } | undefined;
    /** Posts on their Substack, and the day that was counted. */
    posts?: number | undefined;
    posts_at?: string | undefined;
    /** Their posts that matched a trending keyword, imported ahead of the archive. */
    trending?: TrendingPost[] | undefined;
}

export interface DailyRun {
    at: string;
    discovered: number;
    imported: number;
    note?: string | undefined;
}

export interface DailyState {
    /** Last 60 runs, newest first */
    runs?: DailyRun[];
    last_run?: string;
    last_ok?: string;
    discovered?: number;
    imported?: number;
    pending?: number;
    note?: string;
}

const today = () => new Date().toISOString().slice(0, 10);

export function loadCandidates(): Candidate[] {
    try {
        return JSON.parse(fs.readFileSync(CANDIDATES_PATH, 'utf-8')) as Candidate[];
    } catch {
        return [];
    }
}

export function saveCandidates(list: Candidate[]) {
    fs.mkdirSync(DISCOVERY_DIR, { recursive: true });
    fs.writeFileSync(CANDIDATES_PATH, JSON.stringify(list, null, 2) + '\n');
}

export function loadDaily(): DailyState {
    try {
        return JSON.parse(fs.readFileSync(DAILY_PATH, 'utf-8')) as DailyState;
    } catch {
        return {};
    }
}

export function saveDaily(d: DailyState) {
    fs.mkdirSync(DISCOVERY_DIR, { recursive: true });
    fs.writeFileSync(DAILY_PATH, JSON.stringify(d, null, 2) + '\n');
}

/** "foo", "@foo", "foo.substack.com", "https://foo.substack.com/p/x", "substack.com/@foo" → "foo". */
export function substackUsername(raw: string): string | null {
    const s = raw.trim().replace(/^\[[^\]]*\]\(([^)]+)\)$/, '$1');
    const m =
        s.match(/^@?([a-z0-9_-]+)$/i) ??
        s.match(/^(?:https?:\/\/)?(?:www\.)?([a-z0-9_-]+)\.substack\.com\b/i) ??
        s.match(/^(?:https?:\/\/)?(?:www\.)?substack\.com\/@([a-z0-9_-]+)/i);
    const name = m?.[1]?.toLowerCase();
    return name && name !== 'www' ? name : null;
}

/** Articles on the site per author (lowercased screen_name). */
export function articleCountsByAuthor(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const c of readArticles().articles) {
        for (const a of c.content) {
            const name = a.screen_name?.toLowerCase();
            if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
        }
    }
    return counts;
}

/** Trending posts of `c` that made it into the catalog. */
export const trendingImported = (c: Candidate) => (c.trending ?? []).filter((p) => p.status === 'added' || p.status === 'exists').length;

/**
 * Still waiting for a full import: nothing on the site yet, or only the trending posts
 * imported ahead of the archive.
 */
export const stillPending = (c: Candidate, onSite: number) => onSite === 0 || onSite <= trendingImported(c);

interface DiscoveredPublication {
    subdomain: string;
    name?: string;
    score?: number;
    matches?: number;
    total_reactions?: number;
    keywords?: string[];
    latest_post?: string;
    posts?: { title: string; url: string; date?: string; reactions?: number; keyword?: string }[];
}

/** Substack post URL → "subdomain/slug" for import-substack2.ts --posts. */
function postRef(sub: string, url: string): string | null {
    const slug = url.match(/\/p\/([^/?#]+)/)?.[1];
    return slug ? `${sub}/${decodeURIComponent(slug)}` : null;
}

/** Adds latest.json's publications to the candidates (refreshing stats of ones already listed). Returns how many are new. */
export function mergeDiscovery(): number {
    let pubs: DiscoveredPublication[];
    try {
        pubs = (JSON.parse(fs.readFileSync(path.join(DISCOVERY_DIR, 'latest.json'), 'utf-8')) as { publications?: DiscoveredPublication[] }).publications ?? [];
    } catch {
        return 0;
    }
    const list = loadCandidates();
    const byName = new Map(list.map((c) => [c.username, c]));
    const blocked = new Set(loadBlocklist().authors);
    const onSite = articleCountsByAuthor();
    let added = 0;
    for (const p of pubs) {
        const username = substackUsername(p.subdomain);
        if (!username || blocked.has(username)) continue;
        const existing = byName.get(username);
        // Authors with articles on the site already are imported: not candidates any more.
        if (!existing && onSite.has(username)) continue;
        const sample = p.posts?.[0];
        const stats = {
            name: p.name || undefined,
            score: p.score,
            matches: p.matches,
            reactions: p.total_reactions,
            keywords: p.keywords?.slice(0, 5),
            latest_post: p.latest_post?.slice(0, 10),
            sample: sample ? { title: sample.title, url: sample.url } : undefined,
        };
        const c: Candidate = existing ?? { username, source: 'discover', added_at: today() };
        Object.assign(c, stats);
        // The posts that matched a trending keyword, most liked first (newest on ties).
        const known = new Set((c.trending ?? []).map((t) => t.ref));
        const fresh = [...(p.posts ?? [])]
            .sort((a, b) => (b.reactions ?? 0) - (a.reactions ?? 0) || (b.date ?? '').localeCompare(a.date ?? ''))
            .map((x) => ({ x, ref: postRef(username, x.url) }))
            .filter((y): y is { x: typeof y.x; ref: string } => !!y.ref && !known.has(y.ref) && (known.add(y.ref), true))
            .map(({ x, ref }) => ({ title: x.title, url: x.url, ref, keyword: x.keyword, date: x.date, reactions: x.reactions }));
        const room = TRENDING_POSTS_PER_AUTHOR - (c.trending?.length ?? 0);
        if (room > 0 && fresh.length) c.trending = [...(c.trending ?? []), ...fresh.slice(0, room)];
        if (!existing) {
            list.push(c);
            byName.set(username, c);
            added++;
        }
    }
    saveCandidates(list);
    return added;
}

/** Trending posts not tried yet, across the list. */
export function pendingTrendingPosts(list = loadCandidates()): TrendingPost[] {
    const blocked = new Set(loadBlocklist().authors);
    return list.filter((c) => !blocked.has(c.username)).flatMap((c) => (c.trending ?? []).filter((p) => !p.status));
}

/** Records an import report ({ ref: status }) on the candidates. */
export function recordTrendingReport(report: Record<string, string>) {
    const list = loadCandidates();
    for (const c of list) for (const p of c.trending ?? []) {
        const s = report[p.ref];
        if (s === 'added' || s === 'exists' || s === 'skipped' || s === 'failed') p.status = s;
    }
    saveCandidates(list);
}

// ─── History: every daily run, and every article it added (shown in the Trending tab) ───

export const TRENDING_LOG_PATH = path.join(DISCOVERY_DIR, 'trending-added.json');

export interface TrendingAdded {
    /** Day it was imported (YYYY-MM-DD, local) */
    date: string;
    author: string;
    title: string;
    url: string;
    keyword?: string | undefined;
}

export function loadTrendingLog(): TrendingAdded[] {
    try {
        return JSON.parse(fs.readFileSync(TRENDING_LOG_PATH, 'utf-8')) as TrendingAdded[];
    } catch {
        return [];
    }
}

/** Appends the posts an import report marks "added" to the history. Returns them. */
export function logTrendingAdded(report: Record<string, string>): TrendingAdded[] {
    const date = new Date().toLocaleDateString('en-CA');
    const added = loadCandidates().flatMap((c) => (c.trending ?? [])
        .filter((p) => report[p.ref] === 'added')
        .map((p) => ({ date, author: c.username, title: p.title, url: p.url, keyword: p.keyword })));
    if (added.length) {
        fs.mkdirSync(DISCOVERY_DIR, { recursive: true });
        fs.writeFileSync(TRENDING_LOG_PATH, JSON.stringify([...loadTrendingLog(), ...added], null, 2) + '\n');
    }
    return added;
}
