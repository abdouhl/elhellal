/** Posts: what one may contain, who owns it, and what each visitor sees of it. */
import { foreignInPost } from '../../../src/lib/arabic-only';
import { cleanHtml, HREF_WEB } from '../../../src/lib/community-html';
import { normalizeArabic } from '../../../src/lib/feed';
import { plainText } from '../../../src/lib/seo-text';
import { checkFiles, fileOf, sweep } from './images';
import { ACCOUNT, cookie, DAY, HttpError, human, line, mineView, pub, same, secret, sha, signedIn, type AccountRow, type Env, type Visitor } from './core';

type Body = Record<string, unknown>;
export interface PostRow {
    id: string;
    account: string | null;
    type: string;
    live: string | null;
    draft: string | null;
    hidden: number;
    state: string;
    rev: number;
    note: string;
    key: string | null;
    ip: string | null;
    created: number;
    changed: number;
    edited: number | null;
}

const TYPES = new Set(['text', 'article', 'photo', 'quote', 'link', 'chat', 'book', 'person']);
const GUEST_TYPES = new Set(['text', 'quote']);
const GUEST_MAX = 5000;
const GUEST_POSTS_PER_DAY = 3;
const POSTS_PER_DAY = 30;
const PAGE = 40;

const obj = (v: unknown): Body => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Body) : {});
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const text = (v: unknown, max: number) => {
    const s = typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim() : '';
    if (s.length > max) throw new HttpError(413, 'too long');
    return s;
};
const picture = (v: unknown) => {
    if (v && !fileOf(String(v))) throw new HttpError(400, 'bad picture');
    return String(v || '');
};
const SLUG = /^[\p{L}\p{M}\p{N}_-]{1,200}$/u;
const slugOf = (v: unknown) => {
    if (typeof v !== 'string' || !SLUG.test(v)) throw new HttpError(400, 'bad post');
    return v;
};

/** Rebuilds a post from the fields its type has; anything else sent is dropped. */
export function clean(body: Body): string {
    const type = String(body.type);
    if (!TYPES.has(type)) throw new HttpError(400, 'bad post');
    const need = <T extends string | unknown[]>(v: T): T => {
        if (!v.length) throw new HttpError(400, 'empty');
        return v;
    };
    const base = { type, text: text(body.text, 20_000), tags: [...new Set(list(body.tags, 10).map((t) => line(t, 40).replace(/^#/, '')).filter(Boolean))] };
    if (body.reblog !== undefined) {
        if (typeof body.reblog !== 'string' || !/^([sqbp]:.{1,250}|n\d{10,25})$/u.test(body.reblog)) throw new HttpError(400, 'bad post');
        return JSON.stringify({ ...base, reblog: body.reblog });
    }
    const title = line(body.title, 150);
    if (type === 'text') return JSON.stringify({ ...base, text: need(base.text), title });
    if (type === 'photo') return JSON.stringify({ ...base, photos: need(list(body.photos, 10).map((p) => need(picture(p)))) });
    if (type === 'quote') {
        const q = obj(body.q);
        const said = need(text(q.text, 2000));
        return JSON.stringify({ ...base, text: said, q: { text: said, author: need(line(q.author, 250)), who: line(q.who, 120), source: line(q.source, 120) } });
    }
    if (type === 'link') {
        const url = line(body.url, 1000);
        if (!HREF_WEB.test(url) || !URL.canParse(url)) throw new HttpError(400, 'bad url');
        return JSON.stringify({ ...base, url, title: need(title) });
    }
    if (type === 'chat') {
        const speakers = list(body.speakers, 4).map((s) => line(s, 30));
        const lines = list(body.lines, 300).map((l) => ({ s: Number(obj(l).s), t: text(obj(l).t, 2000) })).filter((l) => l.t);
        if (lines.some((l) => !Number.isInteger(l.s) || l.s < 0 || l.s >= speakers.length)) throw new HttpError(400, 'bad post');
        return JSON.stringify({ ...base, title, speakers, lines: need(lines) });
    }
    if (typeof body.html !== 'string' || body.html.length > 300_000) throw new HttpError(413, 'too long');
    const html = cleanHtml(body.html);
    if (!html.replace(/<(?!img)[^>]*>|\s|&nbsp;/g, '')) throw new HttpError(400, 'empty');
    if (type === 'article') {
        const category = typeof body.category === 'string' && /^[a-z0-9-]{1,40}$/.test(body.category) ? body.category : '';
        return JSON.stringify({ ...base, title: need(title), html, cover: picture(body.cover), category });
    }
    // A book or person: about one the site has (slug), or one this post adds (entry).
    const slug = slugOf(body.slug);
    if (body.entry === undefined) return JSON.stringify({ ...base, html, slug });
    const e = obj(body.entry);
    const entry =
        type === 'book'
            ? { slug, title: need(line(e.title, 150)), author: line(e.author, 120), ...(e.authorSlug ? { authorSlug: slugOf(e.authorSlug) } : {}), genre: line(e.genre, 60), year: line(String(e.year ?? ''), 10), cover: picture(e.cover) }
            : { slug, name: need(line(e.name, 150)), tagline: line(e.tagline, 200), nationality: line(e.nationality, 60), years: line(e.years, 30), image: picture(e.image) };
    return JSON.stringify({ ...base, html, slug, entry });
}

export function arabicOnly(json: string) {
    if (foreignInPost(JSON.parse(json))) throw new HttpError(400, 'arabic only');
}

/** A post as this visitor may see it. A hidden or unapproved writer is never sent, not even as an id. */
function show(p: PostRow, mine: boolean, author: AccountRow | null) {
    const who = author && !p.hidden ? (mine ? mineView(author) : pub(author)) : null;
    return {
        ...JSON.parse((mine ? (p.draft ?? p.live) : p.live)!),
        id: p.id,
        date: new Date(p.created).toISOString(),
        ...(p.edited ? { edited: new Date(p.edited).toISOString() } : {}),
        community: true,
        hidden: !!p.hidden || !p.account,
        mine,
        guest: mine && !p.account,
        by: who?.id ?? 'anon',
        ...(who ? { author: who } : {}),
        // The owner is told where it stands, and whether readers see some version of it.
        ...(mine ? { public: !!p.live, review: p.state === 'live' ? '' : p.state, note: p.note } : {}),
    };
}

const OWN = '(p.account = ?1 OR (p.account IS NULL AND p.id IN (SELECT post FROM post_guests WHERE guest = ?2)))';
export interface Find {
    /** Older than this time: the `next` of the page before. */
    before?: number;
    type?: string;
    /** An article's category, or the slug of a book or person. */
    topic?: string;
    q?: string;
    /** Account ids. */
    by?: string[] | undefined;
    ids?: string[] | undefined;
}
/** What an approved post is found by. */
export function findable(json: string) {
    const p = JSON.parse(json) as Record<string, any>;
    const said = [p.title, p.text, String(p.html ?? '').replace(/<[^>]*>/g, ' '), p.q?.author, p.entry?.title, p.entry?.name, p.entry?.author, ...(p.tags ?? []), ...(p.lines ?? []).map((l: { t: string }) => l.t)];
    return { words: normalizeArabic(plainText(said.filter(Boolean).join(' '))).replace(/\s+/g, ' ').slice(0, 50_000), topic: String(p.category || p.slug || '') };
}
/** A page of approved posts, newest first. The first page of everything also has the visitor's own, whatever their state. */
export async function listPosts(env: Env, v: Visitor, o: Find) {
    const where = ['p.live IS NOT NULL', 'COALESCE(a.blocked, 0) = 0'];
    const args: unknown[] = [];
    const and = (sql: string, arg: unknown) => {
        where.push(sql);
        args.push(arg);
    };
    if (o.before) and('p.created < ?', o.before);
    if (o.type) and('p.type = ?', o.type);
    if (o.topic) and('p.topic = ?', o.topic);
    // Never by a writer who chose not to be named on it.
    if (o.by) and('p.hidden = 0 AND p.account IN (SELECT value FROM json_each(?))', JSON.stringify(o.by.slice(0, 500)));
    if (o.ids) and('p.id IN (SELECT value FROM json_each(?))', JSON.stringify(o.ids.slice(0, 50)));
    for (const w of normalizeArabic(o.q ?? '').split(/\s+/).filter(Boolean).slice(0, 8)) and('instr(p.words, ?) > 0', w);
    const first = !args.length;
    const [mine, all] = await Promise.all([
        first ? env.DB.prepare(`SELECT p.* FROM posts p WHERE ${OWN} ORDER BY p.created DESC LIMIT 500`).bind(v.account?.id ?? '', v.guest).all<PostRow>() : null,
        env.DB.prepare(`SELECT p.*, (p.account IS NOT NULL AND p.account = ? OR p.account IS NULL AND p.id IN (SELECT post FROM post_guests WHERE guest = ?)) AS own FROM posts p LEFT JOIN accounts a ON a.id = p.account WHERE ${where.join(' AND ')} ORDER BY p.created DESC LIMIT ${PAGE}`).bind(v.account?.id ?? '', v.guest, ...args).all<PostRow & { own: number }>(),
    ]);
    // The visitor's own come only with the first page of everything: there they show as sent, not as approved.
    const others = all.results.filter((p) => !p.own);
    const ids = [...new Set(others.flatMap((p) => (p.account && !p.hidden ? [p.account] : [])))];
    const { results } = await env.DB.prepare(`SELECT ${ACCOUNT} FROM accounts a WHERE a.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all<AccountRow>();
    const authors = new Map(results.map((a) => [a.id, a]));
    return {
        posts: [...(mine?.results ?? []).map((p) => show(p, true, p.account ? v.account : null)), ...others.map((p) => show(p, false, authors.get(p.account ?? '') ?? null))].sort((a, b) => b.date.localeCompare(a.date)),
        next: all.results.length === PAGE ? all.results.at(-1)!.created : null,
    };
}
/** A writer's public page. */
export async function writer(env: Env, v: Visitor, handle: string, before: number) {
    const a = await env.DB.prepare(`SELECT ${ACCOUNT} FROM accounts a WHERE a.handle = ? AND a.live IS NOT NULL AND a.blocked = 0`).bind(handle).first<AccountRow>();
    if (!a) throw new HttpError(404, 'no such writer');
    const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM posts WHERE account = ? AND hidden = 0 AND live IS NOT NULL').bind(a.id).first<{ n: number }>();
    return { author: pub(a), total: total!.n, ...(await listPosts(env, v, { by: [a.id], before })) };
}

export async function createPost(env: Env, v: Visitor, body: Body) {
    const id = String(body.id ?? '');
    if (!/^n\d{10,25}$/.test(id)) throw new HttpError(400, 'bad post');
    const me = v.account;
    if (!me && !GUEST_TYPES.has(String(body.type))) throw new HttpError(401, 'sign in for this type');
    const draft = clean(body);
    if (!me) guestOnly(draft);
    arabicOnly(draft);
    const now = Date.now();
    const recent = await env.DB.prepare(`SELECT COUNT(*) AS n FROM posts WHERE ${me ? 'account = ?' : 'account IS NULL AND ip = ?'} AND created > ?`).bind(me?.id ?? v.ip, now - DAY).first<{ n: number }>();
    if (recent!.n >= (me ? POSTS_PER_DAY : GUEST_POSTS_PER_DAY)) throw new HttpError(429, me ? 'too many posts' : 'guest limit');
    if (me) await checkFiles(env, me.id, draft);
    else await human(env, v, body.turnstile);
    const hidden = !me || !!body.hidden;
    const key = me ? '' : secret();
    const insert = env.DB.prepare('INSERT INTO posts (id, account, type, draft, hidden, key, ip, created, changed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING *').bind(
        id, me?.id ?? null, String(body.type), draft, Number(hidden), key ? await sha(key) : null, me ? null : v.ip, now, now
    );
    const row = await insert.first<PostRow>();
    if (!row) throw new HttpError(409, 'already published');
    if (!me) await hold(env, v, id);
    return { post: show(row, true, me), ...(key ? { key } : {}) };
}
/** Without an account: words only, and not a book of them. */
function guestOnly(json: string) {
    if (json.includes('"reblog":')) throw new HttpError(401, 'sign in for this type');
    if (json.length > GUEST_MAX) throw new HttpError(413, 'too long');
}
/** Gives this browser an account-less post. */
async function hold(env: Env, v: Visitor, post: string) {
    if (!v.guest) {
        const token = secret();
        v.guest = await sha(token);
        cookie(v, 'eh_guest', token, 365);
    }
    await env.DB.prepare('INSERT OR IGNORE INTO post_guests (guest, post) VALUES (?, ?)').bind(v.guest, post).run();
}

async function ownPost(env: Env, v: Visitor, id: string): Promise<PostRow> {
    const p = await env.DB.prepare(`SELECT p.*, ${OWN} AS own FROM posts p WHERE p.id = ?3`).bind(v.account?.id ?? '', v.guest, id).first<PostRow & { own: number }>();
    if (!p) throw new HttpError(404, 'no such post');
    if (!p.own) throw new HttpError(403, 'not yours');
    return p;
}
export async function editPost(env: Env, v: Visitor, id: string, body: Body) {
    const p = await ownPost(env, v, id);
    if (body.type !== p.type) throw new HttpError(400, 'bad post');
    let draft = clean(body);
    // Written with AI in the Studio: an edit doesn't take the label off.
    if (JSON.parse((p.draft ?? p.live)!).ai) draft = JSON.stringify({ ...JSON.parse(draft), ai: true });
    if (!p.account) guestOnly(draft);
    else await checkFiles(env, p.account, draft);
    const hidden = p.account ? !!body.hidden : true;
    const now = Date.now();
    let row: PostRow | null;
    if (draft === (p.draft ?? p.live)) {
        // Only the name shown changed: nothing new to review.
        row = await env.DB.prepare('UPDATE posts SET hidden = ? WHERE id = ? RETURNING *').bind(Number(hidden), id).first<PostRow>();
    } else {
        arabicOnly(draft);
        row = await env.DB.prepare("UPDATE posts SET draft = ?, hidden = ?, state = 'pending', note = '', rev = rev + 1, changed = ?, edited = ? WHERE id = ? RETURNING *").bind(draft, Number(hidden), now, now, id).first<PostRow>();
        await sweep(env, p.draft);
    }
    if (!row) throw new HttpError(404, 'no such post');
    return { post: show(row, true, p.account ? v.account : null) };
}
export async function removePost(env: Env, p: PostRow) {
    await env.DB.batch([env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(p.id), env.DB.prepare('DELETE FROM post_guests WHERE post = ?').bind(p.id), env.DB.prepare("DELETE FROM reports WHERE kind = 'post' AND target = ?").bind(p.id)]);
    await sweep(env, p.live, p.draft);
    return { ok: true };
}
export const deletePost = async (env: Env, v: Visitor, id: string) => removePost(env, await ownPost(env, v, id));

/** Moves this browser's account-less posts into the account. They were published without a name and stay that way. */
export async function claim(env: Env, v: Visitor) {
    const me = signedIn(v);
    if (!v.guest) return { ok: true };
    await env.DB.batch([
        env.DB.prepare('UPDATE posts SET account = ?, hidden = 1, key = NULL, ip = NULL WHERE account IS NULL AND id IN (SELECT post FROM post_guests WHERE guest = ?)').bind(me.id, v.guest),
        env.DB.prepare('DELETE FROM post_guests WHERE post IN (SELECT id FROM posts WHERE account IS NOT NULL)'),
    ]);
    return { ok: true };
}
/** A private link: gives the post to the browser that opens it. */
export async function manage(env: Env, v: Visitor, body: Body) {
    const p = await env.DB.prepare('SELECT key FROM posts WHERE id = ? AND account IS NULL').bind(String(body.id ?? '')).first<{ key: string | null }>();
    if (!p?.key || !(await same(p.key, await sha(String(body.key ?? ''))))) throw new HttpError(404, 'bad link');
    await hold(env, v, String(body.id));
    return { ok: true };
}
