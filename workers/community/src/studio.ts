/**
 * What the admin panel's Studio publishes (ADMIN_KEY), already reviewed there, so it is
 * public at once: posts by the house writers (src/data/personas.json), and by the owner
 * of the site on their own account (OWN_HANDLES). Never by anybody else's account.
 *
 * A house writer's account is made on first use. Its id says what it is ("house-<slug>");
 * it has no email, so nobody can sign in to it.
 */
import { checkFiles, filesIn, saveImage, sweep } from './images';
import { ACCOUNT, HOUSE_ID, HttpError, line, profileOf, pub, type AccountRow, type Env, type Visitor } from './core';
import { arabicOnly, clean, findable } from './posts';
import { houseArticle } from '../../../src/lib/arabic-only';

type Body = Record<string, unknown>;
/** A house writer's pictures come with the site (scripts/lib/persona-art.ts). */
const HOUSE_PICTURE = /^\/personas\/[a-z0-9-]{1,60}\.webp$/;

const own = (env: Env, handle: string) => (env.OWN_HANDLES ?? '').split(',').map((s) => s.trim()).filter(Boolean).includes(handle);
const byHandle = (env: Env, handle: string) => env.DB.prepare(`SELECT ${ACCOUNT} FROM accounts a WHERE a.handle = ?`).bind(handle).first<AccountRow>();

/** The account the Studio may write as, or an error. */
async function writerAs(env: Env, handle: string): Promise<AccountRow> {
    const a = await byHandle(env, handle);
    if (!a) throw new HttpError(404, 'no such writer');
    if (a.id !== HOUSE_ID + handle && !own(env, handle)) throw new HttpError(403, 'not a writer of the house');
    if (a.blocked || !a.live) throw new HttpError(409, 'this writer has no public page');
    return a;
}

/** Makes or updates a house writer's page. Of the owner's own, only the bio and the header picture. */
export async function savePage(env: Env, body: Body) {
    const handle = String(body.handle ?? '');
    const now = Date.now();
    if (own(env, handle)) {
        const a = await writerAs(env, handle);
        const cover = String(body.cover ?? '');
        const changes = { ...(body.bio === undefined ? {} : { bio: line(body.bio, 160) }), ...(cover ? { cover } : {}) };
        arabicOnly(JSON.stringify({ text: changes.bio ?? '' }));
        if (cover) {
            if (!filesIn(cover).length) throw new HttpError(400, 'bad picture');
            await checkFiles(env, a.id, cover);
        }
        const merge = (json: string | null) => json && JSON.stringify({ ...profileOf(json), ...changes });
        await env.DB.batch([
            env.DB.prepare('UPDATE accounts SET live = ?, draft = ?, rev = rev + 1, changed = ? WHERE id = ?').bind(merge(a.live), merge(a.draft), now, a.id),
            env.DB.prepare('UPDATE images SET public = 1 WHERE file IN (SELECT value FROM json_each(?))').bind(JSON.stringify(filesIn(cover))),
        ]);
        await sweep(env, a.live);
        return { author: pub((await byHandle(env, handle))!) };
    }
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(handle)) throw new HttpError(400, 'bad handle');
    const name = line(body.name, 60);
    if (name.length < 2) throw new HttpError(400, 'bad name');
    for (const k of ['image', 'cover']) if (body[k] && !HOUSE_PICTURE.test(String(body[k]))) throw new HttpError(400, 'bad picture');
    const id = HOUSE_ID + handle;
    const taken = await env.DB.prepare('SELECT 1 FROM accounts WHERE id != ?1 AND (handle = ?2 OR next_handle = ?2)').bind(id, handle).first();
    if (taken) throw new HttpError(409, 'a reader has this handle');
    const live = JSON.stringify({ ...profileOf(null), name, bio: line(body.bio, 400), image: String(body.image ?? ''), cover: String(body.cover ?? '') });
    await env.DB.prepare("INSERT INTO accounts (id, handle, live, state, created, changed) VALUES (?1, ?2, ?3, 'live', ?4, ?4) ON CONFLICT (id) DO UPDATE SET live = ?3, changed = ?4").bind(id, handle, live, now).run();
    return { author: pub((await byHandle(env, handle))!) };
}

export async function upload(env: Env, handle: string, bytes: ArrayBuffer) {
    return saveImage(env, { account: await writerAs(env, handle) } as Visitor, bytes);
}

export async function publish(env: Env, body: Body) {
    const a = await writerAs(env, String(body.handle ?? ''));
    const post = (body.post && typeof body.post === 'object' ? body.post : {}) as Body;
    const id = String(post.id ?? '');
    if (!/^n\d{10,25}$/.test(id) || post.reblog !== undefined) throw new HttpError(400, 'bad post');
    const cleaned = clean(post);
    if (a.id !== HOUSE_ID + a.handle || !houseArticle(JSON.parse(cleaned))) arabicOnly(cleaned);
    await checkFiles(env, a.id, cleaned);
    const live = JSON.stringify({ ...JSON.parse(cleaned), ...(body.ai === false ? {} : { ai: true }) });
    const find = findable(live);
    const now = Date.now();
    // A house article from before it could be a post keeps its own date, so it doesn't come out as new.
    const date = Number(body.date);
    const created = a.id === HOUSE_ID + a.handle && Number.isInteger(date) && date > 0 && date < now ? date : now;
    const [done] = await env.DB.batch([
        env.DB.prepare("INSERT INTO posts (id, account, type, live, state, words, topic, created, changed) VALUES (?, ?, ?, ?, 'live', ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING").bind(id, a.id, String(post.type), live, find.words, find.topic, created, now),
        env.DB.prepare('UPDATE images SET public = 1 WHERE file IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM posts WHERE id = ? AND account = ?)').bind(JSON.stringify(filesIn(live)), id, a.id),
    ]);
    if (!done!.meta.changes) throw new HttpError(409, 'already published');
    return { ok: true, id };
}

/** A better title for something the writer already has online. Its address stays (the id). */
export async function retitle(env: Env, body: Body) {
    const a = await writerAs(env, String(body.handle ?? ''));
    const title = line(body.title, 200);
    if (title.length < 3) throw new HttpError(400, 'bad title');
    const post = await env.DB.prepare("SELECT id, live, draft FROM posts WHERE id = ? AND account = ? AND state = 'live'").bind(String(body.id ?? ''), a.id).first<{ id: string; live: string; draft: string | null }>();
    if (!post?.live) throw new HttpError(404, 'gone');
    const old = JSON.parse(post.live) as Body;
    if (typeof old.title !== 'string') throw new HttpError(400, 'this post has no title');
    if (a.id !== HOUSE_ID + a.handle || !houseArticle({ ...old, type: 'article', title })) arabicOnly(JSON.stringify({ title }));
    const live = JSON.stringify({ ...old, title });
    const find = findable(live);
    await env.DB.prepare('UPDATE posts SET live = ?, words = ?, topic = ?, rev = rev + 1, changed = ? WHERE id = ?').bind(live, find.words, find.topic, Date.now(), post.id).run();
    return { ok: true, id: post.id, title };
}
