/**
 * Accounts. One belongs to its verified emails, never to a device or a
 * password: a 6-digit code proves the address, and any verified address opens
 * the same account. Profile changes wait for review like posts do; the handle
 * is held for them meanwhile.
 */
import { foreignWord } from '../../../src/lib/arabic-only';
import { isAvatar } from '../../../src/lib/avatars';
import { NETWORKS, socialUrl } from '../../../src/lib/socials';
import { checkFiles, fileOf, sweep } from './images';
import { mailCode } from './mail';
import { ACCOUNT, cookie, DAY, HOUR, HttpError, human, line, mineView, profileOf, same, secret, sha, signedIn, type AccountRow, type Env, type Profile, type Visitor } from './core';

type Body = Record<string, unknown>;
const SESSION_DAYS = 180;
const CODE_MINUTES = 10;
const CODE_TRIES = 5;
const CODES_PER_HOUR = 5;
const CODES_PER_HOUR_IP = 20;
const MAX_EMAILS = 3;
const MAILS_PER_DAY = 95;
const LISTS = ['saved', 'liked', 'following'] as const;
const MAX_LIST = 1500;
const RESERVED = new Set(['me', 'hilal', 'elhellal', 'admin', 'anon', 'support', 'help']);

/** An account as only its owner sees it. */
async function own(env: Env, id: string) {
    const [a, emails] = await Promise.all([
        env.DB.prepare(`SELECT ${ACCOUNT} FROM accounts a WHERE a.id = ?`).bind(id).first<AccountRow>(),
        env.DB.prepare('SELECT email FROM emails WHERE account = ? ORDER BY rowid').bind(id).all<{ email: string }>(),
    ]);
    if (!a) throw new HttpError(401, 'sign in');
    const view = mineView(a);
    return { ...view, named: !!view.name, emails: emails.results.map((e) => e.email), lists: JSON.parse(a.lists), review: a.state === 'pending' || a.state === 'rejected' ? a.state : '', note: a.note };
}
async function loose(env: Env, v: Visitor): Promise<number> {
    if (!v.guest) return 0;
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM post_guests g JOIN posts p ON p.id = g.post WHERE g.guest = ? AND p.account IS NULL').bind(v.guest).first<{ n: number }>();
    return row!.n;
}

export async function whoami(env: Env, v: Visitor) {
    // Using the site keeps the session alive.
    if (v.account && v.expires - Date.now() < (SESSION_DAYS - 7) * DAY) {
        await env.DB.prepare('UPDATE sessions SET expires = ? WHERE hash = ?').bind(Date.now() + SESSION_DAYS * DAY, v.session).run();
        cookie(v, 'eh_session', v.token, SESSION_DAYS);
    }
    return { account: v.account ? await own(env, v.account.id) : null, loose: await loose(env, v), sitekey: env.TURNSTILE_SITEKEY ?? '' };
}

export async function startCode(env: Env, v: Visitor, body: Body) {
    const email = line(body.email, 200).toLowerCase();
    if (!/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;.]{2,}$/.test(email)) throw new HttpError(400, 'bad email');
    if (body.add) {
        const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM emails WHERE account = ?').bind(signedIn(v).id).first<{ n: number }>();
        if (row!.n >= MAX_EMAILS) throw new HttpError(400, 'too many emails');
    } else await human(env, v, body.turnstile);
    const since = Date.now() - HOUR;
    const sent = await env.DB.prepare('SELECT COALESCE(SUM(email = ?1), 0) AS email, COALESCE(SUM(ip = ?2), 0) AS ip FROM codes WHERE created > ?3 AND (email = ?1 OR ip = ?2)').bind(email, v.ip, since).first<{ email: number; ip: number }>();
    if (sent!.email >= CODES_PER_HOUR || sent!.ip >= CODES_PER_HOUR_IP) throw new HttpError(429, 'too many codes');
    const preview = v.local && env.PREVIEW === '1';
    if (!preview) {
        // The bill's ceiling: nobody can run up more than this, from however many addresses.
        const today = await env.DB.prepare('SELECT COUNT(*) AS n FROM codes WHERE created > ?').bind(Date.now() - DAY).first<{ n: number }>();
        if (today!.n >= (Number(env.MAILS_PER_DAY) || MAILS_PER_DAY)) throw new HttpError(429, 'mail limit');
    }
    // 2^32 is not a multiple of a million, but the bias (1 in 4000 codes) is worth nothing to a guesser with 5 tries.
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, '0');
    const challenge = secret();
    await env.DB.prepare('INSERT INTO codes (challenge, email, account, hash, ip, created) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(challenge, email, body.add ? v.account!.id : '', await sha(challenge + code), v.ip, Date.now())
        .run();
    if (preview) return { challenge, email, previewCode: code };
    await mailCode(env, email, code, !!body.add);
    return { challenge, email };
}

/** The email a correct code proves. A try is counted before it is checked, so parallel guesses can't exceed the limit. */
async function prove(env: Env, body: Body) {
    const challenge = String(body.challenge ?? '');
    const c = await env.DB.prepare('UPDATE codes SET tries = tries + 1 WHERE challenge = ? AND tries < ? AND created > ? RETURNING email, account, hash, tries')
        .bind(challenge, CODE_TRIES, Date.now() - CODE_MINUTES * 60_000)
        .first<{ email: string; account: string; hash: string; tries: number }>();
    if (!c) throw new HttpError(400, 'code expired');
    if (!(await same(c.hash, await sha(challenge + String(body.code ?? '').trim())))) throw new HttpError(400, c.tries >= CODE_TRIES ? 'code expired' : 'wrong code');
    // Spent. The row stays a day for the rate limits; of two requests with the right code only one gets here.
    const used = await env.DB.prepare('UPDATE codes SET tries = ? WHERE challenge = ? AND tries < ?').bind(CODE_TRIES + 1, challenge, CODE_TRIES + 1).run();
    if (!used.meta.changes) throw new HttpError(400, 'code expired');
    return c;
}

export async function verify(env: Env, v: Visitor, body: Body) {
    const c = await prove(env, body);
    const holder = await env.DB.prepare('SELECT a.id, a.blocked FROM emails e JOIN accounts a ON a.id = e.account WHERE e.email = ?').bind(c.email).first<{ id: string; blocked: number }>();
    if (c.account) {
        const me = signedIn(v);
        if (me.id !== c.account) throw new HttpError(403, 'forbidden');
        if (holder && holder.id !== me.id) throw new HttpError(409, 'email taken');
        if (!holder) await env.DB.prepare('INSERT INTO emails (email, account) VALUES (?, ?)').bind(c.email, me.id).run();
        return { account: await own(env, me.id) };
    }
    if (holder?.blocked) throw new HttpError(403, 'blocked');
    const now = Date.now();
    const id = holder?.id ?? `a${secret().replace(/[^a-zA-Z0-9]/g, '').slice(0, 16)}`;
    if (!holder) {
        // The name comes next; it is never guessed from the address, which would leak it.
        const handle = `reader${crypto.getRandomValues(new Uint32Array(1))[0]}`;
        await env.DB.batch([
            env.DB.prepare('INSERT INTO emails (email, account) VALUES (?, ?)').bind(c.email, id),
            env.DB.prepare('INSERT INTO accounts (id, handle, created, changed) VALUES (?, ?, ?, ?)').bind(id, handle, now, now),
        ]);
    }
    const token = secret();
    await env.DB.prepare('INSERT INTO sessions (hash, account, expires) VALUES (?, ?, ?)').bind(await sha(token), id, now + SESSION_DAYS * DAY).run();
    cookie(v, 'eh_session', token, SESSION_DAYS);
    return { account: await own(env, id), loose: await loose(env, v) };
}

/** "example.com" is enough; anything but a web address is refused. */
function webLink(value: unknown): string {
    const s = line(value, 200);
    if (!s) return '';
    try {
        const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
        if (/^https?:$/.test(url.protocol) && url.hostname.includes('.') && !url.username) return url.href;
    } catch {
        // fall through
    }
    throw new HttpError(400, 'bad url');
}
function socials(value: unknown): Record<string, string> {
    if (!value || typeof value !== 'object') throw new HttpError(400, 'bad social');
    const out: Record<string, string> = {};
    // In our order, so the same accounts always make the same JSON.
    for (const k of Object.keys(NETWORKS)) {
        const url = socialUrl(k, (value as Body)[k] ?? '');
        if (url === null) throw new HttpError(400, `bad social: ${k}`);
        if (url) out[k] = url;
    }
    return out;
}
/** Name and handle always; the rest only when sent, so naming an account can't wipe it. */
export async function updateProfile(env: Env, v: Visitor, body: Body) {
    const me = signedIn(v);
    const was = profileOf(me.draft ?? me.live);
    const name = line(body.name, 60);
    const handle = line(body.handle, 30).replace(/^@/, '').toLowerCase();
    if (name.length < 2) throw new HttpError(400, 'bad name');
    // The handle is the one thing in English.
    if (foreignWord(`${name} ${line(body.bio, 160)}`)) throw new HttpError(400, 'arabic only');
    if (!/^[a-z0-9_]{3,20}$/.test(handle)) throw new HttpError(400, 'bad handle');
    const taken = await env.DB.prepare('SELECT 1 FROM accounts WHERE id != ?1 AND (handle = ?2 OR next_handle = ?2)').bind(me.id, handle).first();
    if (taken || RESERVED.has(handle)) throw new HttpError(409, 'handle taken');
    const picture = (k: 'image' | 'cover') => {
        const x = body[k];
        if (x === undefined) return was[k];
        if (x && !fileOf(String(x)) && !(k === 'image' && isAvatar(String(x)))) throw new HttpError(400, 'bad picture');
        return String(x || '');
    };
    const next: Profile = { name, bio: body.bio === undefined ? was.bio : line(body.bio, 160), link: body.link === undefined ? was.link : webLink(body.link), image: picture('image'), cover: picture('cover'), social: body.social === undefined ? was.social : socials(body.social) };
    const json = JSON.stringify(next);
    if (json === JSON.stringify(was) && handle === (me.next_handle ?? me.handle)) return { account: await own(env, me.id) };
    await checkFiles(env, me.id, json);
    // Changed back to what is already public: nothing to review.
    const settled = !!me.live && json === JSON.stringify(profileOf(me.live)) && handle === me.handle;
    await env.DB.prepare("UPDATE accounts SET draft = ?, next_handle = ?, state = ?, note = '', rev = rev + 1, changed = ? WHERE id = ?")
        .bind(settled ? null : json, handle === me.handle ? null : handle, settled ? 'live' : 'pending', Date.now(), me.id)
        .run();
    await sweep(env, me.draft);
    return { account: await own(env, me.id) };
}

export async function deleteAccount(env: Env, v: Visitor) {
    const me = signedIn(v);
    const { results } = await env.DB.prepare('SELECT file FROM images WHERE account = ?').bind(me.id).all<{ file: string }>();
    await env.DB.batch([
        // Reports by them, about them, and about their posts.
        env.DB.prepare("DELETE FROM reports WHERE reporter = ?1 OR (kind = 'profile' AND target = ?1) OR (kind = 'post' AND target IN (SELECT id FROM posts WHERE account = ?1))").bind(me.id),
        ...['posts', 'images', 'emails', 'sessions', 'follows'].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE account = ?`).bind(me.id)),
        env.DB.prepare('DELETE FROM follows WHERE target = ?').bind(me.id),
        env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(me.id),
    ]);
    for (let i = 0; i < results.length; i += 1000) await env.IMAGES.delete(results.slice(i, i + 1000).map((r) => r.file));
    cookie(v, 'eh_session', '', 0);
    return { ok: true };
}

export async function logout(env: Env, v: Visitor, everywhere: boolean) {
    if (v.account) await env.DB.prepare(everywhere ? 'DELETE FROM sessions WHERE account = ?' : 'DELETE FROM sessions WHERE hash = ?').bind(everywhere ? v.account.id : v.session).run();
    cookie(v, 'eh_session', '', 0);
    return { ok: true };
}

export async function dropEmail(env: Env, v: Visitor, email: string) {
    const me = signedIn(v);
    // One statement, so two removals at once can't leave an account no address opens.
    const { meta } = await env.DB.prepare('DELETE FROM emails WHERE email = ?1 AND account = ?2 AND (SELECT COUNT(*) FROM emails WHERE account = ?2) > 1').bind(email, me.id).run();
    if (!meta.changes) throw new HttpError(400, 'last email');
    return { account: await own(env, me.id) };
}

export async function saveLists(env: Env, v: Visitor, body: Body) {
    const me = signedIn(v);
    const lists = JSON.parse(me.lists) as Record<string, string[]>;
    const before = new Set(lists.following ?? []);
    for (const k of LISTS) if (Array.isArray(body[k])) lists[k] = [...new Set((body[k] as unknown[]).filter((x): x is string => typeof x === 'string' && x.length < 300))].slice(-MAX_LIST);
    const after = new Set(lists.following ?? []);
    // Accounts have rows, for follower counts; followed Substack writers ("@name") only live in the list.
    const isAccount = (id: string) => /^a[a-zA-Z0-9]{8,20}$/.test(id) && id !== me.id;
    const added = [...after].filter((id) => !before.has(id) && isAccount(id));
    const gone = [...before].filter((id) => !after.has(id) && isAccount(id));
    await env.DB.batch([
        env.DB.prepare('UPDATE accounts SET lists = ? WHERE id = ?').bind(JSON.stringify(lists), me.id),
        env.DB.prepare('INSERT OR IGNORE INTO follows (account, target) SELECT ?, a.id FROM accounts a WHERE a.id IN (SELECT value FROM json_each(?))').bind(me.id, JSON.stringify(added)),
        env.DB.prepare('DELETE FROM follows WHERE account = ? AND target IN (SELECT value FROM json_each(?))').bind(me.id, JSON.stringify(gone)),
    ]);
    return { ok: true };
}

export async function cleanUp(env: Env) {
    await env.DB.batch([
        env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(Date.now()),
        // Kept a day: they count towards the daily limit on emails.
        env.DB.prepare('DELETE FROM codes WHERE created < ?').bind(Date.now() - DAY),
        // The IP hash is only for the daily limit.
        env.DB.prepare('UPDATE posts SET ip = NULL WHERE ip IS NOT NULL AND created < ?').bind(Date.now() - DAY),
        env.DB.prepare("UPDATE reports SET reporter = 'past:' || rowid WHERE reporter LIKE 'ip:%' AND created < ?").bind(Date.now() - DAY),
    ]);
}
