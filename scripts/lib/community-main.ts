/**
 * Readers' articles from the community version (workers/community/): every
 * approved one gets its own page on the main site, /articles/<slug>/, from
 * src/content/community/<slug>.md with a `communityId`. syncMain() writes the
 * files after each decision in the admin's Community tab and before each build,
 * and keeps them as the writer and the review left the article: an approved
 * edit rewrites it, and one that was deleted, taken down or whose writer was
 * blocked goes away with the next publish. The tab can keep one off the main
 * site (OFF) or file it under another category.
 *
 * Only the public API is read, so a page never holds more than readers can see.
 */
import fs from 'node:fs';
import path from 'node:path';
import { articleSlug } from './article-slug.ts';
import { hrefOf } from '../../src/lib/community-routes';
import { cleanHtml, IMAGE_URL } from '../../src/lib/community-html.ts';
import { frontmatter, readNativePosts } from '../../src/lib/native-posts.ts';

const SITE = 'https://elhellal.com';
/** The Worker answers 40 posts at a time. */
const BATCH = 40;

export interface LivePost {
    id: string;
    type: string;
    title?: string;
    html?: string;
    cover?: string;
    category?: string;
    date?: string;
    reblog?: string;
    /** Written with AI in the admin's Studio */
    ai?: boolean;
    author?: { handle: string; name?: string };
}
export interface MainPage { id: string; slug: string; category: string; pubDate: string; file: string }
/** The server keeps an answer to the same address for a minute: `now` in each asks for a fresh one. */
type Fetch = (url: string) => Promise<Response>;

export function mainPages(dir: string): MainPage[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).flatMap((f) => {
        const file = path.join(dir, f);
        const fm = frontmatter(fs.readFileSync(file, 'utf8'));
        return fm.communityId ? [{ id: fm.communityId, slug: f.slice(0, -3), category: fm.category ?? '', pubDate: (fm.pubDate ?? '').slice(0, 10), file }] : [];
    });
}

/** Articles the reviewer kept off the main site, and the categories picked for others: { off: [id], category: { id: key } }. */
const CHOICES = 'src/data/community-main.json';
interface Choices { off: string[]; category: Record<string, string> }
function choices(root: string): Choices {
    const file = path.join(root, CHOICES);
    return { off: [], category: {}, ...(fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Choices>) : {}) };
}
const choose = (root: string, c: Choices) => fs.writeFileSync(path.join(root, CHOICES), `${JSON.stringify(c, null, 2)}\n`);
export function keepOff(root: string, id: string, off: boolean) {
    const c = choices(root);
    choose(root, { ...c, off: [...c.off.filter((x) => x !== id), ...(off ? [id] : [])] });
}
export function setMainCategory(root: string, id: string, category: string) {
    const c = choices(root);
    choose(root, { ...c, category: { ...c.category, [id]: category } });
}

/** Every approved article, newest first. Throws rather than return less than the server has. */
export async function liveArticles(base: string, get: Fetch = fetch): Promise<LivePost[]> {
    if (!base.startsWith('https://')) throw new Error('The main site only takes articles from the live community server (COMMUNITY_URL)');
    const found: LivePost[] = [];
    for (let before: number | null = 0; before !== null; ) {
        const res: Response = await get(`${base}/posts?type=article&now=${Date.now()}${before ? `&before=${before}` : ''}`);
        const body = res.ok ? ((await res.json().catch(() => null)) as { posts?: LivePost[]; next?: number | null } | null) : null;
        if (!Array.isArray(body?.posts)) throw new Error(`The community server answered ${res.status}`);
        found.push(...body.posts);
        before = body.next ?? null;
    }
    return found;
}

/** The approved version of these posts. Throws rather than return less than the server has. */
export async function livePosts(base: string, ids: string[], get: Fetch = fetch): Promise<Map<string, LivePost>> {
    // A local server knows other posts: everything would look deleted.
    if (!base.startsWith('https://')) throw new Error('The main site only takes articles from the live community server (COMMUNITY_URL)');
    const found = new Map<string, LivePost>();
    for (let i = 0; i < ids.length; i += BATCH) {
        const res = await get(`${base}/posts?ids=${ids.slice(i, i + BATCH).join(',')}&now=${Date.now()}`);
        const body = res.ok ? ((await res.json().catch(() => null)) as { posts?: LivePost[] } | null) : null;
        if (!Array.isArray(body?.posts)) throw new Error(`The community server answered ${res.status}`);
        for (const p of body.posts) found.set(p.id, p);
    }
    return found;
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&nbsp;': ' ', '&#39;': "'" };
const words = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, (e) => ENTITIES[e]!).replace(/\s+/g, ' ').trim();
/** The first sentences, for search results and cards. */
function describe(html: string) {
    // Not the headings or captions: they don't read as a sentence.
    const text = words([...html.matchAll(/<p>(.*?)<\/p>/gs)].map((m) => m[1]).join(' ')) || words(html);
    return text.length > 160 ? `${text.slice(0, 160).replace(/\s+\S*$/, '')}…` : text;
}

/** The markdown file of an article. `sisters`: pages the books and biographies sites really have. */
export function pageOf(p: LivePost, { category, pubDate, sisters }: { category: string; pubDate: string; sisters: Set<string> }): string {
    const html = cleanHtml(p.html ?? '')
        // "#/book/x" only means something inside the community version.
        .replace(/href="#\/(book|person)\/([^"]+)"/g, (_, kind: string, slug: string) => {
            const page = `https://${kind === 'book' ? 'books' : 'biographies'}.elhellal.com/${encodeURIComponent(slug)}/`;
            return `href="${sisters.has(page) ? page : `${SITE}${hrefOf(`${kind}/${slug}`)}`}"`;
        })
        .replace(/<img /g, '<img loading="lazy" ')
        // One line: markdown leaves an HTML block alone until the first empty line.
        .replace(/\s*\n\s*/g, ' ');
    const line = (v: string) => JSON.stringify(v.replace(/\s+/g, ' ').trim());
    return [
        '---',
        `title: ${line(p.title ?? '')}`,
        `description: ${line(describe(html))}`,
        `pubDate: ${pubDate}`,
        `author: ${line(p.author?.name || 'كاتب من القرّاء')}`,
        ...(p.author ? [`authorUrl: ${line(`${SITE}${hrefOf(`u/${p.author.handle}`)}`)}`] : []),
        `category: ${line(category)}`,
        ...(p.cover && IMAGE_URL.test(p.cover) ? [`large: ${line(SITE + p.cover)}`] : []),
        `communityId: ${line(p.id)}`,
        ...(p.ai ? ['ai: true'] : []),
        '---',
        `<div>${html}</div>`,
        '',
    ].join('\n');
}

export function sisterPages(root: string): Set<string> {
    const all = JSON.parse(fs.readFileSync(path.join(root, 'src/data/sister-sites.json'), 'utf8')) as Record<string, Array<{ url: string }>>;
    return new Set([...(all.books ?? []), ...(all.biographies ?? [])].map((x) => x.url));
}

/** Brings the files in line with what is public now. If the server doesn't answer properly nothing changes. */
export async function syncMain(root: string, base: string, get: Fetch = fetch): Promise<{ added: string[]; updated: string[]; removed: string[] }> {
    const pages = mainPages(path.join(root, 'src/content/community'));
    const out = { added: [] as string[], updated: [] as string[], removed: [] as string[] };
    const { off, category } = choices(root);
    const articles = await liveArticles(base, get);
    const live = await livePosts(base, pages.map((p) => p.id), get);
    const sisters = sisterPages(root);
    for (const page of pages) {
        const post = live.get(page.id);
        if (!post || off.includes(page.id)) {
            fs.rmSync(page.file);
            out.removed.push(page.slug);
            continue;
        }
        const text = pageOf(post, { ...page, category: category[page.id] ?? page.category, sisters });
        if (text === fs.readFileSync(page.file, 'utf8')) continue;
        fs.writeFileSync(page.file, text);
        out.updated.push(page.slug);
    }
    // A house writer's article already has its file, in their own collection (the admin's Studio).
    const house = readNativePosts(root).filter((p) => p.communityId && p.collection !== 'community');
    const there = await livePosts(base, house.map((p) => p.communityId!), get);
    for (const p of house.filter((x) => !there.has(x.communityId!))) {
        // Taken down: back among the drafts, where it can be corrected or deleted.
        const file = path.join(root, 'src/content', p.collection, `${p.slug}.md`);
        const writer = p.persona ?? p.collection;
        const text = fs.readFileSync(file, 'utf8').replace(/^(communityId|persona):.*\n/gm, '').replace(/^---\n/, `---\npersona: ${writer}\n`);
        const drafts = path.join(root, '.drafts/house');
        fs.mkdirSync(drafts, { recursive: true });
        fs.writeFileSync(path.join(drafts, `${writer}--${p.slug}.md`), text);
        fs.rmSync(file);
        out.removed.push(p.slug);
    }
    const has = new Set([...pages.map((p) => p.id), ...house.map((p) => p.communityId!)]);
    for (const post of articles) {
        if (has.has(post.id) || off.includes(post.id) || post.type !== 'article' || post.reblog || !post.title) continue;
        const slug = articleSlug(root, post.title);
        const dir = path.join(root, 'src/content/community');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${slug}.md`), pageOf(post, { category: category[post.id] || post.category || 'general', pubDate: new Date().toISOString().slice(0, 10), sisters }));
        out.added.push(slug);
    }
    return out;
}
