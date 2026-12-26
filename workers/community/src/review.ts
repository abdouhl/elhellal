/** The review queue: what the admin panel (Community tab) reads and decides. Every request carries ADMIN_KEY. */
import { filesIn, sweep } from './images';
import { ACCOUNT, DAY, HttpError, line, mineView, profileOf, same, type AccountRow, type Env, type Visitor } from './core';
import { findable, removePost, type PostRow } from './posts';

export async function isAdmin(request: Request, env: Env): Promise<boolean> {
    // A short key is a mistake in the setup, not a key.
    if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 24) return false;
    return same(request.headers.get('authorization') ?? '', `Bearer ${env.ADMIN_KEY}`);
}

const STATES = ['pending', 'live', 'rejected'];
const REASONS = new Set(['spam', 'abuse', 'copied', 'adult', 'false', 'privacy', 'other']);
const REPORTS_PER_DAY = 10;

/** A reader says something public shouldn't be. Nothing is hidden until the admin has looked: a crowd can't silence a writer. */
export async function report(env: Env, v: Visitor, body: Record<string, unknown>) {
    const kind = body.kind === 'profile' ? 'profile' : 'post';
    const reason = String(body.reason ?? '');
    if (!REASONS.has(reason)) throw new HttpError(400, 'pick a reason');
    const reporter = v.account?.id ?? `ip:${v.ip}`;
    const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM reports WHERE reporter = ? AND created > ?').bind(reporter, Date.now() - DAY).first<{ n: number }>();
    if (recent!.n >= REPORTS_PER_DAY) throw new HttpError(429, 'too many reports');
    const { meta } = await env.DB.prepare(
        `INSERT INTO reports (kind, target, reporter, reason, note, created) SELECT ?1, id, ?3, ?4, ?5, ?6 FROM ${kind === 'post' ? 'posts' : 'accounts'} WHERE id = ?2 AND live IS NOT NULL
         ON CONFLICT (kind, target, reporter) DO UPDATE SET reason = excluded.reason, note = excluded.note, created = excluded.created`
    ).bind(kind, String(body.id ?? ''), reporter, reason, line(body.note, 500), Date.now()).run();
    if (!meta.changes) throw new HttpError(404, 'no such post');
    return { ok: true };
}
const REPORTED = {
    post: "p.live IS NOT NULL AND COALESCE(a.blocked, 0) = 0 AND p.id IN (SELECT target FROM reports WHERE kind = 'post')",
    profile: "a.live IS NOT NULL AND a.blocked = 0 AND a.id IN (SELECT target FROM reports WHERE kind = 'profile')",
};
const LIMIT = 50;

export async function queue(env: Env, state: string) {
    const counts = await env.DB.prepare(
        `SELECT 'post' AS kind, state, COUNT(*) AS n FROM posts GROUP BY state UNION ALL SELECT 'profile', state, COUNT(*) FROM accounts GROUP BY state UNION ALL SELECT 'blocked', 'blocked', COUNT(*) FROM accounts WHERE blocked = 1
         UNION ALL SELECT 'post', 'reported', COUNT(*) FROM posts p LEFT JOIN accounts a ON a.id = p.account WHERE ${REPORTED.post} UNION ALL SELECT 'profile', 'reported', COUNT(*) FROM accounts a WHERE ${REPORTED.profile}`
    ).all<{ kind: string; state: string; n: number }>();
    const total: Record<string, number> = {};
    for (const r of counts.results) if (r.state !== 'new') total[r.state] = (total[r.state] ?? 0) + r.n;
    const accounts = (where: string, ...args: unknown[]) => env.DB.prepare(`SELECT ${ACCOUNT}, (SELECT COUNT(*) FROM posts p WHERE p.account = a.id AND p.live IS NOT NULL) AS approved, (SELECT COUNT(*) FROM posts p WHERE p.account = a.id AND p.state = 'rejected') AS rejected FROM accounts a WHERE ${where} LIMIT ${LIMIT}`).bind(...args).all<AccountRow & { approved: number; rejected: number }>();
    type Author = Awaited<ReturnType<typeof accounts>>['results'][number];
    const about = (a: Author) => ({ id: a.id, handle: a.next_handle ?? a.handle, name: mineView(a).name, profile: a.state, approved: a.approved, rejected: a.rejected, blocked: !!a.blocked });
    const profile = (a: Author) => ({
        kind: 'profile', id: a.id, rev: a.rev, state: a.state, note: a.note, sent: a.changed, author: about(a),
        content: { handle: a.next_handle ?? a.handle, ...profileOf(a.draft ?? a.live) },
        ...(a.draft && a.live ? { live: { handle: a.handle, ...profileOf(a.live) } } : {}),
    });
    if (state === 'blocked') return { counts: total, items: (await accounts('a.blocked = 1 ORDER BY a.changed DESC')).results.map(profile) };
    if (state === 'reported') {
        const [posts, profiles, all] = await Promise.all([
            env.DB.prepare(`SELECT p.* FROM posts p LEFT JOIN accounts a ON a.id = p.account WHERE ${REPORTED.post} LIMIT ${LIMIT}`).all<PostRow>(),
            accounts(REPORTED.profile),
            env.DB.prepare('SELECT kind, target, reason, note, created FROM reports ORDER BY created DESC LIMIT 1000').all<{ kind: string; target: string; reason: string; note: string; created: number }>(),
        ]);
        const authors = new Map((await accounts('a.id IN (SELECT value FROM json_each(?))', JSON.stringify([...new Set(posts.results.flatMap((p) => p.account ?? []))]))).results.map((a) => [a.id, a]));
        // Judged on what readers see, not on an edit that waits.
        const items = [
            ...posts.results.map((p) => ({ kind: 'post', id: p.id, rev: p.rev, state: 'reported', note: '', sent: p.created, hidden: !!p.hidden, content: JSON.parse(p.live!), author: p.account && authors.has(p.account) ? about(authors.get(p.account)!) : null })),
            ...profiles.results.map((a) => ({ kind: 'profile', id: a.id, rev: a.rev, state: 'reported', note: '', sent: a.changed, author: about(a), content: { handle: a.handle, ...profileOf(a.live) } })),
        ].map((x) => ({ ...x, reports: all.results.filter((r) => r.kind === x.kind && r.target === x.id).map(({ reason, note, created }) => ({ reason, note, created })) }));
        return { counts: total, items: items.sort((a, b) => b.reports.length - a.reports.length) };
    }
    if (!STATES.includes(state)) throw new HttpError(400, 'bad state');
    // What waits is answered oldest first; the rest reads as a log.
    const order = state === 'pending' ? 'ASC' : 'DESC';
    const [posts, profiles] = await Promise.all([
        env.DB.prepare(`SELECT * FROM posts WHERE state = ? ORDER BY changed ${order} LIMIT ${LIMIT}`).bind(state).all<PostRow>(),
        accounts(`a.state = ? AND a.blocked = 0 ORDER BY a.changed ${order}`, state),
    ]);
    const ids = JSON.stringify([...new Set(posts.results.flatMap((p) => p.account ?? []))]);
    const authors = new Map((await accounts('a.id IN (SELECT value FROM json_each(?))', ids)).results.map((a) => [a.id, a]));
    const items = [
        ...posts.results.map((p) => ({
            kind: 'post', id: p.id, rev: p.rev, state: p.state, note: p.note, sent: p.changed, hidden: !!p.hidden, content: JSON.parse((p.draft ?? p.live)!),
            ...(p.draft && p.live ? { live: JSON.parse(p.live) } : {}),
            author: p.account && authors.has(p.account) ? about(authors.get(p.account)!) : null,
        })),
        ...profiles.results.map(profile),
    ].sort((a, b) => (order === 'ASC' ? a.sent - b.sent : b.sent - a.sent));
    return { counts: total, items };
}

/**
 * approve   the version `rev`, and its pictures, become public
 * reject    the waiting version goes back to its writer with a note; an approved one stays up
 * takedown  the approved version goes back too: readers see nothing
 * remove    a post is deleted for good
 * dismiss   what readers reported about it is fine: the reports are deleted
 */
export async function decide(env: Env, body: Record<string, unknown>) {
    const id = String(body.id ?? '');
    const rev = Number(body.rev);
    const note = line(body.note, 300);
    const table = body.kind === 'post' ? 'posts' : body.kind === 'profile' ? 'accounts' : '';
    if (!table) throw new HttpError(400, 'bad kind');
    const row = await env.DB.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(id).first<PostRow & AccountRow>();
    if (!row) throw new HttpError(404, 'gone');
    const settle = env.DB.prepare('DELETE FROM reports WHERE kind = ? AND target = ?').bind(String(body.kind), id);
    if (body.action === 'dismiss') {
        await settle.run();
        return { ok: true };
    }
    if (row.rev !== rev) throw new HttpError(409, 'changed since you opened it');
    const handle = table === 'accounts' ? ', handle = COALESCE(next_handle, handle), next_handle = NULL' : '';
    if (body.action === 'approve') {
        if (!row.draft) throw new HttpError(409, 'nothing to approve');
        const find = table === 'posts' ? findable(row.draft) : null;
        const [done] = await env.DB.batch([
            env.DB.prepare(`UPDATE ${table} SET live = draft, draft = NULL, state = 'live', note = ''${handle}${find ? ', words = ?, topic = ?' : ''} WHERE id = ? AND rev = ? AND draft IS NOT NULL`).bind(...(find ? [find.words, find.topic] : []), id, rev),
            // Only if that went through: the writer may have edited it this very moment.
            env.DB.prepare(`UPDATE images SET public = 1 WHERE file IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND rev = ? AND state = 'live')`).bind(JSON.stringify(filesIn(row.draft)), id, rev),
        ]);
        if (!done!.meta.changes) throw new HttpError(409, 'changed since you opened it');
        await sweep(env, row.live);
        return { ok: true };
    }
    if (body.action === 'reject') {
        const { meta } = await env.DB.prepare(`UPDATE ${table} SET state = 'rejected', note = ? WHERE id = ? AND rev = ? AND draft IS NOT NULL`).bind(note, id, rev).run();
        if (!meta.changes) throw new HttpError(409, 'nothing to reject');
        return { ok: true };
    }
    if (body.action === 'takedown') {
        if (!row.live) throw new HttpError(409, 'not public');
        const files = filesIn(row.live);
        const [done] = await env.DB.batch([
            env.DB.prepare(`UPDATE ${table} SET draft = COALESCE(draft, live), live = NULL, state = 'rejected', note = ? WHERE id = ? AND rev = ? AND live IS NOT NULL`).bind(note, id, rev),
            ...files.map((f) => env.DB.prepare('UPDATE images SET public = 0 WHERE file = ?1 AND NOT EXISTS (SELECT 1 FROM posts WHERE instr(live, ?1)) AND NOT EXISTS (SELECT 1 FROM accounts WHERE instr(live, ?1))').bind(f)),
        ]);
        if (!done!.meta.changes) throw new HttpError(409, 'changed since you opened it');
        await settle.run();
        // An edit was waiting: the approved version it replaced is no longer kept anywhere.
        if (row.draft) await sweep(env, row.live);
        return { ok: true };
    }
    if (body.action === 'remove' && table === 'posts') return removePost(env, row);
    throw new HttpError(400, 'bad action');
}

/** Blocking signs the person out everywhere and hides all they published; unblocking brings it back. */
export async function block(env: Env, body: Record<string, unknown>) {
    const id = String(body.account ?? '');
    const on = body.blocked === true;
    const [done] = await env.DB.batch([
        env.DB.prepare('UPDATE accounts SET blocked = ? WHERE id = ?').bind(Number(on), id),
        ...(on ? [env.DB.prepare('DELETE FROM sessions WHERE account = ?').bind(id)] : []),
    ]);
    if (!done!.meta.changes) throw new HttpError(404, 'no such account');
    return { ok: true };
}
