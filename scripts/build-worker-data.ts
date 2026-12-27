/**
 * Post-build step (runs after `astro build`): prepares everything the site
 * Worker (workers/site/) needs to serve article, tag and author pages on
 * demand.
 *
 *  1. Writes every catalog article as a precomputed ArticleRecord into
 *     dist/_data/articles/<shard>.json (see src/lib/article-page.ts).
 *  2. Writes every tag and catalog author as a ListingRecord into
 *     dist/_data/listings/<shard>.json, and the feed pages of the big ones
 *     into dist/_data/feeds/<shard>.json (see src/lib/listing-page.ts).
 *  3. Moves the page shells (dist/{articles,tags,authors}/__shell__/) out of
 *     dist/ into .worker-build/, where the Worker bundles them as strings — so
 *     the token-filled templates are never served as pages of their own.
 *  4. Writes .worker-build/meta.json with a build id the Worker uses to key
 *     its edge cache, so a deploy never serves pages cached from the last one.
 *  5. Lists the Worker-rendered pages in sitemaps, since Astro doesn't know them.
 *  6. Writes dist/_data/push-digest.json, the recent articles the push Worker
 *     (workers/push/) builds notifications from (see src/lib/push-digest.ts).
 *  7. Stamps the build id into dist/sw.js, so each deploy installs a new
 *     service worker with a fresh precache.
 *  8. Writes dist/sister-links.json: which articles mention each sibling-site
 *     page (src/lib/sister-sites.ts), for those sites to link back here.
 *  9. Writes dist/_data/random.json, the pool /random/ draws "مقال عشوائي"
 *     from: summarised articles, a fresh sample each build.
 * 10. Makes the home page (src/pages/tumblr.astro) the site's /, with the title
 *     and meta tags of index.astro (scripts/lib/main-home.ts), and writes
 *     dist/community-data/, the catalog it browses and searches
 *     (scripts/lib/community-data.ts). Its lists become a hashed file, and the
 *     page also the frame of its other pages (/book/*, /person/*, …), which the
 *     Worker fills: .worker-build/community-*. Needs the sibling repositories
 *     (books, biographies, quotes) next to this one: without them the build fails.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { Article } from '../src/types/index.ts';
import { communityShell, mainHome, splitData } from './lib/main-home.ts';
import { booksPage, facesOf, peoplePage, quoteSaid, sayingsPage, sheet } from '../src/lib/community-pages.ts';
import {
    ARTICLE_SHELL_SLUG,
    SHARD_COUNT,
    isThinArticle,
    shardOf,
    type ArticleRecord,
    type ArticleShard,
} from '../src/lib/article-page.ts';
import {
    LISTING_INITIAL,
    LISTING_SHARDS,
    LISTING_SHELL_SLUG,
    LISTING_TILES,
    listingKey,
    listingName,
    listingShardOf,
    isThinListing,
    type AuthorRecord,
    type ListingRecord,
    type ListingShard,
} from '../src/lib/listing-page.ts';
import {
    FEED_PAGE_SIZE,
    LISTING_FEED_SHARDS,
    compareAlpha,
    listingFeedKey,
    listingFeedShardOf,
    toFeedCard,
    type FeedCard,
    type FeedSort,
} from '../src/lib/feed.ts';
import { fnv1a } from '../src/lib/hash.ts';
import { loadArticles } from '../src/lib/articles-data.ts';
import { slugifyTag } from '../src/utils/tag-slug.ts';
import { getQualifyingTags, getQualifyingTagSlugSet, type TaggedArticle } from '../src/utils/tags.ts';
import { categoryTiles, tagTiles } from '../src/utils/exploreTiles.ts';
import { buildAuthorIndex } from '../src/utils/author-index.ts';
import { personalBlogs } from '../src/data/personal-blogs.ts';
import { buildPushDigest } from '../src/lib/push-digest.ts';
import { writeCommunityData } from './lib/community-data.ts';
import type { QuoteCard } from '../src/lib/community-catalog.ts';
import { readNativePosts } from '../src/lib/native-posts.ts';
import { loadSisterIndex } from './lib/sisters.ts';
import {
    matchSisterLinks,
    sisterStrip,
} from '../src/lib/sister-sites.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const DATA_DIR = path.join(DIST, '_data');
const WORKER_BUILD = path.join(ROOT, '.worker-build');

/** Prerendered shells: dist/<section>/__shell__/index.html → .worker-build/<name> */
const SHELLS = [
    { section: 'articles', slug: ARTICLE_SHELL_SLUG, out: 'article-shell.html' },
    { section: 'tags', slug: LISTING_SHELL_SLUG, out: 'tag-shell.html' },
    { section: 'authors', slug: LISTING_SHELL_SLUG, out: 'author-shell.html' },
].map((s) => ({ ...s, src: path.join(DIST, s.section, s.slug, 'index.html') }));

const RELATED_COUNT = 6;
/** Tags this broad say little about what two articles share; they don't count for relatedness. */
const RELATED_MAX_TAG_SIZE = 400;

interface RelatedPick {
    article: Article;
    category: string;
}

/**
 * Up to RELATED_COUNT articles for `self`: the ones sharing the most (and the
 * most specific) tags first — from any category, so pages link across topics
 * — topped up with deterministic picks from its own category.
 */
function pickRelated(
    self: Article,
    category: string,
    categoryArticles: Article[],
    tagArticles: Map<string, TaggedArticle[]>
): RelatedPick[] {
    const scores = new Map<string, { score: number; pick: RelatedPick }>();
    for (const kw of new Set((self.keywords ?? []).map(slugifyTag))) {
        const list = tagArticles.get(kw);
        if (!list || list.length > RELATED_MAX_TAG_SIZE) continue;
        const weight = 1 / Math.log2(list.length + 1);
        for (const other of list) {
            if (!other.slug || other.slug === self.slug) continue;
            const entry = scores.get(other.slug) ?? { score: 0, pick: { article: other, category: other.category } };
            entry.score += weight;
            scores.set(other.slug, entry);
        }
    }
    const tie = (slug: string) => fnv1a(`${self.slug}|${slug}`);
    const result = [...scores.entries()]
        .sort(([slugA, a], [slugB, b]) => b.score - a.score || tie(slugA) - tie(slugB))
        .slice(0, RELATED_COUNT)
        .map(([, { pick }]) => pick);

    const taken = new Set(result.map((r) => r.article.slug));
    for (const article of pickFromCategory(categoryArticles, self, RELATED_COUNT)) {
        if (result.length >= RELATED_COUNT) break;
        if (taken.has(article.slug)) continue;
        taken.add(article.slug);
        result.push({ article, category });
    }
    return result;
}

/** Up to `count` other articles of the category, picked deterministically per slug. */
function pickFromCategory(articles: Article[], self: Article, count: number): Article[] {
    const others = articles.length - 1;
    if (others <= 0) return [];
    const picked = new Set<number>();
    const result: Article[] = [];
    let state = fnv1a(self.slug!) || 1;
    for (let attempts = 0; result.length < Math.min(count, others) && attempts < 50; attempts++) {
        state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) >>> 0; // xorshift-multiply step
        const index = state % articles.length;
        const candidate = articles[index]!;
        if (picked.has(index) || candidate === self || !candidate.slug || candidate.slug === self.slug) continue;
        picked.add(index);
        result.push(candidate);
    }
    return result;
}

const MONTHS_AR = [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

/**
 * "8 يونيو 2024" — what Node's toLocaleDateString('ar', { day, month: 'long',
 * year }) produced for the old static pages. Spelled out because ICU output
 * differs between runtimes (bun adds a comma).
 */
function formatDateAr(dateStr: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
    const month = m ? MONTHS_AR[Number(m[2]) - 1] : undefined;
    return m && month ? `${Number(m[3])} ${month} ${m[1]}` : dateStr;
}

function writeShards(dir: string, shards: object[]): number {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    let largest = 0;
    shards.forEach((shard, i) => {
        const json = JSON.stringify(shard);
        largest = Math.max(largest, json.length);
        fs.writeFileSync(path.join(dir, `${i}.json`), json);
    });
    return largest;
}

/** Sibling page URL → the articles that name it (dist/sister-links.json). */
type SisterBacklinks = Record<string, Array<{ title: string; url: string; author: string }>>;
const SISTER_BACKLINKS_PER_PAGE = 12;

/** Articles /random/ draws from (src/pages/random.astro). */
const RANDOM_POOL_SIZE = 2000;

/**
 * [slug, category, minutes] of up to RANDOM_POOL_SIZE summarised articles
 * (the ones whose page has something to read), sampled per build so the pool
 * changes with each deploy without growing with the catalog.
 */
function buildRandomPool(shards: ArticleShard[], buildId: string): Array<[string, string, number]> {
    return shards
        .flatMap((shard) => Object.values(shard))
        .filter((r) => r.tldr)
        .map((r) => ({ r, key: fnv1a(`${buildId}|${r.slug}`) }))
        .sort((a, b) => a.key - b.key)
        .slice(0, RANDOM_POOL_SIZE)
        .map(({ r }) => [r.slug, r.category, r.minutes ?? 0]);
}

/** `only`: the one shard wanted in full (the dev server); the others hold just what the chronology needs. */
export function buildArticleShards(categoryTitles: Record<string, string>, sisters: ReturnType<typeof loadSisterIndex>, only?: number) {
    const data = loadArticles();
    // A tag gets a page once it has MIN_TAG_ARTICLES keyword occurrences.
    const tagPages = getQualifyingTagSlugSet();
    const tagArticles = new Map(getQualifyingTags().map((t) => [t.slug, t.articles]));
    const backlinks: SisterBacklinks = {};
    const authorNames = buildAuthorIndex();

    const shards: ArticleShard[] = Array.from({ length: SHARD_COUNT }, () => ({}));
    let count = 0;
    let duplicates = 0;
    const seen = new Set<string>();

    for (const cat of data.articles) {
        for (const a of cat.content) {
            if (!a.slug) continue;
            // First occurrence wins, as with slug-map.json before.
            if (seen.has(a.slug)) {
                duplicates++;
                continue;
            }
            seen.add(a.slug);
            if (only !== undefined && shardOf(a.slug) !== only) {
                shards[shardOf(a.slug)]![a.slug] = { ...a, category: cat.category } as unknown as ArticleRecord;
                continue;
            }

            const record: ArticleRecord = {
                slug: a.slug,
                title: a.title,
                preview_text: a.preview_text,
                original_img_url: a.original_img_url,
                profile_image_url_https: a.profile_image_url_https,
                id_str: a.id_str,
                screen_name: a.screen_name,
                created_at: a.created_at,
                url: a.url,
                tag: (a as Article & { tag?: string }).tag,
                tldr: a.tldr,
                whyThisMatters: a.whyThisMatters,
                whoShouldRead: a.whoShouldRead,
                metaDescription: a.metaDescription,
                ...(a.faq?.length ? { faq: a.faq.map((f): [string, string] => [f.q, f.a]) } : {}),
                minutes: a.minutes,
                category: cat.category,
                categoryTitle: categoryTitles[cat.category]!,
                dateAr: formatDateAr(a.created_at),
                keywords: a.keywords?.map((kw): [string, string | null] => {
                    const slug = slugifyTag(kw);
                    return [kw, tagPages.has(slug) ? slug : null];
                }),
                related: pickRelated(a, cat.category, cat.content, tagArticles).map(({ article: r, category }) => [
                    r.slug!,
                    r.title,
                    r.original_img_url,
                    r.screen_name,
                    categoryTitles[category]!,
                ]),
            };
            const matched = matchSisterLinks(sisters, a.keywords, a.title);
            record.sister = sisterStrip(sisters, matched, a.slug);
            for (const link of matched) {
                const list = (backlinks[link[4]] ??= []);
                if (list.length < SISTER_BACKLINKS_PER_PAGE) {
                    list.push({
                        title: a.title,
                        url: `https://elhellal.com/articles/${encodeURIComponent(a.slug)}/`,
                        author: authorNames.get(a.screen_name)?.displayName || a.screen_name,
                    });
                }
            }
            shards[shardOf(a.slug)]![a.slug] = record;
            count++;
        }
    }
    linkChronology(shards);
    return { shards, count, duplicates, backlinks };
}

/** Newest first; slug breaks ties so the order is the same every build. */
function byDateThenSlug(a: { created_at: string; slug: string }, b: { created_at: string; slug: string }): number {
    return b.created_at.localeCompare(a.created_at) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
}

/**
 * Chains each category's indexable articles by date (ArticleRecord.newer /
 * .older). Related links favour well-tagged articles, so without this many
 * articles had no plain link pointing at them and Google only knew them from
 * the sitemap ("Discovered – currently not indexed").
 */
function linkChronology(shards: ArticleShard[]) {
    const byCategory = new Map<string, ArticleRecord[]>();
    for (const shard of shards) {
        for (const r of Object.values(shard)) {
            if (isThinArticle(r)) continue;
            const list = byCategory.get(r.category) ?? [];
            list.push(r);
            byCategory.set(r.category, list);
        }
    }
    for (const list of byCategory.values()) {
        list.sort(byDateThenSlug);
        list.forEach((r, i) => {
            const newer = list[i - 1];
            const older = list[i + 1];
            if (newer) r.newer = [newer.slug, newer.title];
            if (older) r.older = [older.slug, older.title];
        });
    }
}

/** Newest first, like the static listing pages sorted (stable for equal dates). */
function byNewest<T extends { created_at: string }>(a: T, b: T): number {
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
}

const TAG_TOP_WRITERS = 3;
const TAG_TOP_CATEGORIES = 3;

function buildListingShards(categoryTitles: Record<string, string>, sisters: ReturnType<typeof loadSisterIndex>) {
    const authorIndex = buildAuthorIndex();
    const listings: ListingShard[] = Array.from({ length: LISTING_SHARDS }, () => ({}));
    const feeds: Array<Record<string, FeedCard[]>> = Array.from({ length: LISTING_FEED_SHARDS }, () => ({}));
    let tagCount = 0;
    let authorCount = 0;
    let pagedCount = 0;

    const add = (record: ListingRecord, cards: FeedCard[]) => {
        const key = listingKey(record.kind, listingName(record));
        listings[listingShardOf(key)]![key] = record;
        if (cards.length <= LISTING_INITIAL) return;
        // Big listings page through the rest (see fetchFeedPage in src/lib/feed.ts).
        pagedCount++;
        const sorts: Array<[FeedSort, FeedCard[]]> = [
            ['newest', cards],
            ['alpha', [...cards].sort(compareAlpha)],
        ];
        for (const [sort, list] of sorts) {
            for (let page = 0; page * FEED_PAGE_SIZE < list.length; page++) {
                const feedKey = listingFeedKey(key, sort, page);
                feeds[listingFeedShardOf(feedKey)]![feedKey] = list.slice(page * FEED_PAGE_SIZE, (page + 1) * FEED_PAGE_SIZE);
            }
        }
    };

    for (const tag of getQualifyingTags()) {
        // An article listing the same keyword twice is indexed twice; show it once.
        const seen = new Set<string>();
        const cards = [...tag.articles]
            .sort(byNewest)
            .filter((a) => a.slug && !seen.has(a.slug) && !!seen.add(a.slug))
            .map((a) => toFeedCard(a, a.category));

        const writerCounts = new Map<string, number>();
        const categoryCounts = new Map<string, number>();
        for (const a of tag.articles) {
            if (a.screen_name) writerCounts.set(a.screen_name, (writerCounts.get(a.screen_name) || 0) + 1);
            categoryCounts.set(a.category, (categoryCounts.get(a.category) || 0) + 1);
        }
        const top = (counts: Map<string, number>, n: number) =>
            [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([k]) => k);
        const newest = cards[0]?.date;
        const sister = matchSisterLinks(sisters, [tag.label], '');

        add(
            {
                kind: 'tag',
                slug: tag.slug,
                label: tag.label,
                writerCount: writerCounts.size,
                writers: top(writerCounts, TAG_TOP_WRITERS).map((screenName): [string, string] => [
                    screenName,
                    authorIndex.get(screenName)?.displayName || `@${screenName}`,
                ]),
                categories: top(categoryCounts, TAG_TOP_CATEGORIES)
                    .filter((c) => categoryTitles[c])
                    .map((c): [string, string] => [c, categoryTitles[c]!]),
                ...(newest ? { latestDateAr: formatDateAr(newest) } : {}),
                ...(sister.length ? { sister: sister.slice(0, 3) } : {}),
                total: cards.length,
                cards: cards.slice(0, LISTING_INITIAL),
                // Tags that show up alongside this one
                tiles: tagTiles(tag.articles, [tag.slug], LISTING_TILES),
            },
            cards
        );
        tagCount++;
    }

    // Personal-blog writers keep their prerendered pages.
    const personal = new Set(Object.values(personalBlogs).map((p) => p.slug as string));
    for (const author of buildAuthorIndex().values()) {
        if (personal.has(author.screen_name)) continue;
        const sorted = [...author.articles].sort(byNewest);
        const cards = sorted.map((a) => toFeedCard(a, a.category));

        const categoryCounts = new Map<string, number>();
        for (const a of author.articles) {
            const label = categoryTitles[a.category] || a.category;
            categoryCounts.set(label, (categoryCounts.get(label) || 0) + 1);
        }

        // External profile link: their Substack, else the source site, else X.
        let source: URL | undefined;
        try {
            const firstUrl = author.articles.find((a) => a.url)?.url;
            source = firstUrl ? new URL(firstUrl) : undefined;
        } catch {
            // Malformed URL: fall back to X.
        }
        const sourceHost = source?.hostname.replace(/^www\./, '');
        const isSubstack = !!sourceHost && sourceHost.endsWith('substack.com');

        const record: AuthorRecord = {
            kind: 'author',
            screen_name: author.screen_name,
            displayName: author.displayName,
            profileImage: author.profileImage,
            latestDateAr: sorted[0] ? formatDateAr(sorted[0].created_at) : undefined,
            profileUrl: isSubstack
                ? `https://${author.screen_name}.substack.com`
                : source?.origin ?? `https://x.com/${author.screen_name}`,
            profileLinkLabel: isSubstack ? 'Substack' : (sourceHost ?? 'عرض على X'),
            topCategories: [...categoryCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
            total: cards.length,
            cards: cards.slice(0, LISTING_INITIAL),
            tiles: categoryTiles(author.articles, LISTING_TILES),
        };
        add(record, cards);
        authorCount++;
    }

    return { listings, feeds, tagCount, authorCount, pagedCount };
}

/**
 * The listing shells' MasonryFeed island is rendered by the Worker per page:
 * swap its serialized props and server-rendered HTML for raw tokens.
 */
function tokenizeFeedIsland(html: string, name: string): string {
    const island = /(<astro-island\b[^>]*component-url="[^"]*\/MasonryFeed\.[^"]*"[^>]*>)([\s\S]*?)(<\/astro-island>)/g;
    let count = 0;
    const result = html.replace(island, (_, open: string, inner: string, end: string) => {
        count++;
        const withProps = open.replace(/\sprops="[^"]*"/, ' props="{{{feedProps}}}"');
        if (withProps === open) throw new Error(`${name}: MasonryFeed island has no props attribute`);
        // Islands with await-children hydrate once this marker has been parsed.
        const endMarker = inner.endsWith('<!--astro:end-->') ? '<!--astro:end-->' : '';
        return `${withProps}{{{feedHtml}}}${endMarker}${end}`;
    });
    if (count !== 1) throw new Error(`${name}: expected 1 MasonryFeed island, found ${count}`);
    return result;
}

function moveShells() {
    fs.mkdirSync(WORKER_BUILD, { recursive: true });
    for (const shell of SHELLS) {
        let html = fs.readFileSync(shell.src, 'utf-8');
        if (shell.section === 'articles') {
            // Island props are JSON inside an attribute, so the shell passes values
            // there as {{jt:x}}. React's server render echoes those props into plain
            // markup too (e.g. BookmarkButton's aria-label), where JSON escaping
            // would show as stray backslashes — downgrade those to {{x}}.
            html = html
                .split(/(\sprops="[^"]*")/)
                .map((part, i) => (i % 2 === 1 ? part : part.replace(/\{\{jt:/g, '{{')))
                .join('');
        } else {
            html = tokenizeFeedIsland(html, shell.out);
        }
        fs.writeFileSync(path.join(WORKER_BUILD, shell.out), html);
        fs.rmSync(path.dirname(shell.src), { recursive: true, force: true });
    }
}

async function main() {
    for (const shell of SHELLS) {
        if (!fs.existsSync(shell.src)) {
            throw new Error(`Shell not found at ${shell.src} — run \`astro build\` first.`);
        }
    }

    const categoryTitles: Record<string, string> = {};
    for (const cat of loadArticles().articles) {
        categoryTitles[cat.category] = cat.title || cat.category.charAt(0).toUpperCase() + cat.category.slice(1);
    }

    const sisters = loadSisterIndex();
    const articles = buildArticleShards(categoryTitles, sisters);
    const largestArticles = writeShards(path.join(DATA_DIR, 'articles'), articles.shards);

    const listings = buildListingShards(categoryTitles, sisters);
    const largestListings = writeShards(path.join(DATA_DIR, 'listings'), listings.listings);
    const largestFeeds = writeShards(path.join(DATA_DIR, 'feeds'), listings.feeds);

    moveShells();
    const buildId = Date.now().toString(36);
    /** Which version of dist/community-data/ the Worker reads, and readers' posts that have an article page. */
    const digest = buildPushDigest(articles.shards.flatMap((shard) => Object.values(shard)), categoryTitles);
    fs.writeFileSync(path.join(DATA_DIR, 'push-digest.json'), JSON.stringify(digest));
    stampServiceWorker(buildId);
    fs.writeFileSync(path.join(DIST, 'sister-links.json'), JSON.stringify({ v: 1, pages: articles.backlinks }));
    fs.writeFileSync(path.join(DATA_DIR, 'random.json'), JSON.stringify(buildRandomPool(articles.shards, buildId)));

    const page = (dir: string) => path.join(DIST, dir, 'index.html');
    const fresh = splitData(fs.readFileSync(page('tumblr'), 'utf8'));
    fs.writeFileSync(path.join(DIST, fresh.file), fresh.script);
    const main = mainHome(fresh.html, fs.readFileSync(page('/'), 'utf8'));
    fs.writeFileSync(page('/'), main);
    fs.rmSync(path.join(DIST, 'tumblr'), { recursive: true });
    const part = (name: string, html: string) => fs.writeFileSync(path.join(WORKER_BUILD, `community-${name}.html`), html);
    part('shell', communityShell(main));
    part('books', booksPage(fresh.data.books));
    part('people', peoplePage(fresh.data.people, fresh.data.voices));
    const { files, bytes, v } = await writeCommunityData(path.join(DIST, 'community-data'));
    const first = JSON.parse(fs.readFileSync(path.join(DIST, 'community-data', 'v', v, 'quotes', '0.json'), 'utf8')) as QuoteCard[];
    part('sayings', sayingsPage(facesOf(fresh.data.people, fresh.data.voices), first.slice(0, 9).map(([id, text, author, page, book, , at]) => `<article class="post sheet" ${sheet(author)}><div class="sheet quote">${quoteSaid({ text, author, page, book: book ? { title: book, at } : undefined }, true, `/post/q:${id}/`)}</div></article>`).join('')));
    const community = { v, pages: fresh.data.pages };
    console.log(`✅ Community data: ${files} files, ${(bytes / 1e6).toFixed(0)} MB`);
    fs.writeFileSync(path.join(WORKER_BUILD, 'meta.json'), JSON.stringify({ buildId, categoryTitles, community }));

    // Thin articles are noindex (isThinArticle), so they're left out too.
    const articlePaths = articles.shards
        .flatMap((shard) => Object.values(shard))
        .filter((r) => !isThinArticle(r))
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || a.slug.localeCompare(b.slug))
        .map((r) => ({ path: `/articles/${encodeURIComponent(r.slug)}/`, lastmod: r.created_at }));
    // lastmod: the newest article in the listing, i.e. when the page last changed.
    // Thin listings are noindex (isThinListing), so they're left out here too.
    const listingPaths = listings.listings
        .flatMap((shard) => Object.values(shard))
        .filter((r) => !isThinListing(r))
        .map((r) => ({
            path: `/${r.kind === 'tag' ? 'tags' : 'authors'}/${encodeURIComponent(listingName(r))}/`,
            lastmod: r.cards[0]?.date,
        }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const sitemapCount = writeSitemaps('articles', articlePaths) + writeSitemaps('listings', listingPaths);

    const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
    console.log(
        `✅ Worker data: ${articles.count} articles in ${SHARD_COUNT} shards (largest ${kb(largestArticles)})` +
        (articles.duplicates ? `, skipped ${articles.duplicates} duplicate slugs` : '')
    );
    console.log(
        `✅ Listings: ${listings.tagCount} tags + ${listings.authorCount} authors in ${LISTING_SHARDS} shards ` +
        `(largest ${kb(largestListings)}); ${listings.pagedCount} paged feeds in ${LISTING_FEED_SHARDS} shards ` +
        `(largest ${kb(largestFeeds)}); ${sitemapCount} sitemaps`
    );
    console.log(`✅ Push digest: ${digest.articles.length} articles; sw.js stamped ${buildId}`);
    console.log(`✅ Sister links: ${Object.keys(articles.backlinks).length} sibling pages named by articles`);
}

function stampServiceWorker(buildId: string) {
    const file = path.join(DIST, 'sw.js');
    const sw = fs.readFileSync(file, 'utf-8');
    if (!sw.includes('__BUILD_ID__')) throw new Error('dist/sw.js has no __BUILD_ID__ placeholder');
    fs.writeFileSync(file, sw.replace('__BUILD_ID__', buildId));
}

const SITE = 'https://elhellal.com';
/** The protocol allows 50k URLs per sitemap; stay well under it. */
const SITEMAP_CHUNK = 40_000;

function escapeXml(text: string): string {
    return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Worker-rendered pages aren't pages Astro knows about, so @astrojs/sitemap
 * doesn't list them. Writes dist/sitemap-<name>-N.xml and adds them to the
 * sitemap-index.xml that @astrojs/sitemap generated.
 */
function writeSitemaps(name: string, pages: Array<{ path: string; lastmod?: string | undefined }>): number {
    const prefix = `sitemap-${name}-`;
    for (const old of fs.readdirSync(DIST).filter((f) => f.startsWith(prefix))) {
        fs.rmSync(path.join(DIST, old));
    }

    const files: string[] = [];
    for (let i = 0; i < pages.length; i += SITEMAP_CHUNK) {
        const urls = pages.slice(i, i + SITEMAP_CHUNK).map((p) => {
            const lastmod = p.lastmod && /^\d{4}-\d{2}-\d{2}$/.test(p.lastmod) ? `<lastmod>${p.lastmod}</lastmod>` : '';
            return `<url><loc>${escapeXml(SITE + p.path)}</loc>${lastmod}</url>`;
        });
        const file = `${prefix}${files.length}.xml`;
        fs.writeFileSync(
            path.join(DIST, file),
            `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`
        );
        files.push(file);
    }

    const indexPath = path.join(DIST, 'sitemap-index.xml');
    if (!fs.existsSync(indexPath)) {
        throw new Error('dist/sitemap-index.xml not found — is @astrojs/sitemap still configured?');
    }
    const entries = files.map((f) => `<sitemap><loc>${SITE}/${f}</loc></sitemap>`).join('');
    // Drop entries from a previous run so re-running stays idempotent.
    const index = fs
        .readFileSync(indexPath, 'utf-8')
        .replace(new RegExp(`<sitemap><loc>[^<]*/${prefix}\\d+\\.xml</loc></sitemap>`, 'g'), '');
    if (!index.includes('</sitemapindex>')) throw new Error('Unexpected sitemap-index.xml format');
    fs.writeFileSync(indexPath, index.replace('</sitemapindex>', `${entries}</sitemapindex>`));
    return files.length;
}

// The dev server imports this file for its article records (scripts/lib/community-dev.mjs).
if (import.meta.main) await main();
