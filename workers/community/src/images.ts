/**
 * Pictures: bytes in R2, ownership and approval in D1. A picture is private to
 * its owner until something showing it is approved.
 */
import { COMMUNITY_API, IMAGE_URL } from '../../../src/lib/community-html';
import { DAY, HttpError, sha, signedIn, type Env, type Visitor } from './core';

export const MAX_IMAGE = 10_000_000;
const IMAGES_PER_DAY = 100;
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const FILE = /^[a-f0-9]{24}\.(png|jpg|webp|gif)$/;

/** The picture's real type from its first bytes, whatever it claims to be. */
function sniff(buf: ArrayBuffer): string | null {
    const s = String.fromCharCode(...new Uint8Array(buf.slice(0, 12)));
    if (s.startsWith('\x89PNG')) return 'png';
    if (s.startsWith('\xff\xd8\xff')) return 'jpg';
    if (s.startsWith('GIF8')) return 'gif';
    if (s.startsWith('RIFF') && s.slice(8) === 'WEBP') return 'webp';
    return null;
}

/** Reads a body up to `max` bytes without trusting its Content-Length. */
export async function readUpTo(source: Request | Response, max: number): Promise<ArrayBuffer> {
    if (Number(source.headers.get('content-length')) > max) throw new HttpError(413, 'too large');
    const reader = source.body?.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > max) {
            await reader.cancel();
            throw new HttpError(413, 'too large');
        }
        parts.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
        all.set(p, at);
        at += p.length;
    }
    return all.buffer;
}

export async function saveImage(env: Env, v: Visitor, bytes: ArrayBuffer) {
    const me = signedIn(v);
    const ext = sniff(bytes);
    if (!ext) throw new HttpError(415, 'not a png, jpg, webp or gif');
    const today = await env.DB.prepare('SELECT COUNT(*) AS n FROM images WHERE account = ? AND created > ?').bind(me.id, Date.now() - DAY).first<{ n: number }>();
    if (today!.n >= IMAGES_PER_DAY) throw new HttpError(429, 'too many pictures');
    // The owner is part of the name: the same picture from two people is two files, deleted separately.
    const file = `${(await sha(me.id + (await sha(bytes)))).slice(0, 24)}.${ext}`;
    await env.IMAGES.put(file, bytes);
    await env.DB.prepare('INSERT INTO images (file, account, size, created) VALUES (?, ?, ?, ?) ON CONFLICT (file) DO UPDATE SET created = excluded.created').bind(file, me.id, bytes.byteLength, Date.now()).run();
    return { url: `${COMMUNITY_API}image/${file}` };
}
/** Copies a picture from the web, so what was reviewed can't be swapped at its source later. */
export async function importImage(env: Env, v: Visitor, address: unknown) {
    signedIn(v);
    let url: URL;
    try {
        url = new URL(String(address));
    } catch {
        throw new HttpError(400, 'bad url');
    }
    if (url.protocol !== 'https:' || url.username || url.port || !/\.[a-z]{2,}$/i.test(url.hostname)) throw new HttpError(400, 'bad url');
    const res = await fetch(url, { headers: { accept: 'image/*' }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res?.ok) throw new HttpError(400, 'picture unreachable');
    return saveImage(env, v, await readUpTo(res, MAX_IMAGE));
}

export async function serveImage(env: Env, file: string, v: Visitor | 'admin'): Promise<Response> {
    const row = FILE.test(file)
        ? await env.DB.prepare('SELECT i.account, i.public, a.blocked FROM images i JOIN accounts a ON a.id = i.account WHERE i.file = ?').bind(file).first<{ account: string; public: number; blocked: number }>()
        : null;
    const open = !!row?.public && !row.blocked;
    const object = row && (open || v === 'admin' || v.account?.id === row.account) ? await env.IMAGES.get(file) : null;
    if (!object) throw new HttpError(404, 'no such picture');
    return new Response(await object.arrayBuffer(), {
        headers: {
            'content-type': MIME[file.split('.')[1]!]!,
            'x-content-type-options': 'nosniff',
            'content-security-policy': "default-src 'none'",
            // A day, not forever: a picture taken down has to disappear.
            'cache-control': open && v !== 'admin' ? 'public, max-age=86400' : 'private, no-store',
        },
    });
}

/** The files a stored post or profile shows. */
export function filesIn(...json: (string | null)[]): string[] {
    const found = json.flatMap((j) => [...(j ?? '').matchAll(/\/api\/community\/image\/([a-f0-9]{24}\.(?:png|jpg|webp|gif))/g)].map((m) => m[1]!));
    return [...new Set(found)];
}
export const fileOf = (url: string) => url.match(IMAGE_URL)?.[1] ?? '';

/** Refuses pictures that are neither the account's own nor already approved. */
export async function checkFiles(env: Env, account: string, json: string) {
    const files = filesIn(json);
    if (!files.length) return;
    const { results } = await env.DB.prepare('SELECT file FROM images WHERE file IN (SELECT value FROM json_each(?)) AND (account = ? OR public = 1)').bind(JSON.stringify(files), account).all();
    if (results.length !== files.length) throw new HttpError(400, 'bad picture');
}

/**
 * Deletes the pictures in `gone` that nothing shows any more.
 * ponytail: scans every post per file; add a picture↔post table if posts reach the hundreds of thousands.
 */
export async function sweep(env: Env, ...gone: (string | null)[]) {
    for (const file of filesIn(...gone)) {
        const used = await env.DB.prepare(
            `SELECT 1 FROM posts WHERE instr(live, ?1) OR instr(draft, ?1) UNION ALL SELECT 1 FROM accounts WHERE instr(live, ?1) OR instr(draft, ?1) LIMIT 1`
        ).bind(file).first();
        if (used) continue;
        await env.IMAGES.delete(file);
        await env.DB.prepare('DELETE FROM images WHERE file = ?').bind(file).run();
    }
}

/** Uploaded but never published (a closed window, a failed post): gone after a day. */
export async function dropUnused(env: Env) {
    const { results } = await env.DB.prepare('SELECT file FROM images WHERE public = 0 AND created < ? ORDER BY random() LIMIT 200').bind(Date.now() - DAY).all<{ file: string }>();
    await sweep(env, results.map((r) => `${COMMUNITY_API}image/${r.file}`).join(' '));
}
