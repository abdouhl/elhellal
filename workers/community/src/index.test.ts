// @vitest-environment node
// Runs the Worker on real (local, in-memory) D1 and R2.
import fs from 'node:fs';
import path from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanHtml } from '../../../src/lib/community-html';
import worker from './index';
import type { Env } from './core';
import { codeMail } from './mail';

const DIR = path.join(process.cwd(), 'workers/community');
const KEY = 'test-key-that-is-long-enough';
let env: Env;
let stop: () => Promise<void>;

beforeAll(async () => {
    const proxy = await getPlatformProxy<Env>({ configPath: path.join(DIR, 'wrangler.jsonc'), persist: false });
    stop = proxy.dispose;
    env = { DB: proxy.env.DB, IMAGES: proxy.env.IMAGES, PREVIEW: '1', SALT: 'salt', ADMIN_KEY: KEY };
    const sql = fs.readdirSync(path.join(DIR, 'migrations')).sort().map((f) => fs.readFileSync(path.join(DIR, 'migrations', f), 'utf8').replace(/--.*$/gm, '')).join('\n');
    await env.DB.batch(sql.split(';').filter((s) => s.trim()).map((s) => env.DB.prepare(s)));
}, 30_000);
afterAll(() => stop?.());

type Got = { status: number; headers: Headers; [k: string]: any };
let ips = 0;
class Browser {
    jar = new Map<string, string>();
    ip = `10.0.0.${++ips}`;
    host = 'http://localhost';
    async q(method: string, at: string, body?: unknown, headers: Record<string, string> = {}): Promise<Got> {
        const raw = body instanceof Uint8Array ? body : body === undefined ? undefined : JSON.stringify(body);
        const res = await worker.fetch(
            new Request(`${this.host}/api/community/${at}`, {
                method,
                headers: { 'x-elhellal': '1', 'CF-Connecting-IP': this.ip, cookie: [...this.jar].map((c) => c.join('=')).join('; '), ...headers },
                body: raw as BodyInit,
            }),
            env
        );
        for (const c of res.headers.getSetCookie()) {
            const [name, value] = c.split(';')[0]!.split(/=(.*)/) as [string, string];
            if (value) this.jar.set(name, value);
            else this.jar.delete(name);
        }
        const isJson = res.headers.get('content-type')?.startsWith('application/json');
        return { status: res.status, headers: res.headers, ...(isJson ? ((await res.json()) as object) : {}) };
    }
    async login(email: string, extra = {}) {
        const c = await this.q('POST', 'code', { email, ...extra });
        return this.q('POST', 'verify', { challenge: c.challenge, code: c.previewCode });
    }
    async named(email: string, handle: string) {
        await this.login(email);
        return (await this.q('PUT', 'me', { name: 'كاتب', handle })).account;
    }
    post = async (id: string) => (await this.q('GET', 'posts')).posts.find((p: any) => p.id === id);
}
const boss = new Browser();
const admin = (method: string, at: string, body?: unknown) => boss.q(method, `admin/${at}`, body, { authorization: `Bearer ${KEY}` });
const waiting = async (id: string, state = 'pending') => (await admin('GET', `queue?state=${state}`)).items.find((x: any) => x.id === id);
const decide = async (kind: string, id: string, action: string, more = {}) => {
    const item = (await waiting(id)) ?? (await waiting(id, 'live')) ?? (await waiting(id, 'rejected'));
    return admin('POST', 'decide', { kind, id, rev: item?.rev, action, ...more });
};
let n = Date.now();
const newId = () => `n${n++}000`;
const png = (seed: string) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, ...new TextEncoder().encode(seed.padEnd(12))]);

describe('signing in', () => {
    it('opens the same account from any browser and any verified address', async () => {
        const a = new Browser();
        const b = new Browser();
        const first = await a.login(' Aa@Example.com ');
        expect(first.account).toMatchObject({ named: false, emails: ['aa@example.com'] });
        expect(first.account.handle).not.toContain('aa');
        expect(first.headers.getSetCookie()[0]).toMatch(/HttpOnly; SameSite=Lax/);
        expect((await b.login('aa@example.com')).account.id).toBe(first.account.id);
        await a.login('aa2@example.com', { add: true });
        expect((await new Browser().login('aa2@example.com')).account.id).toBe(first.account.id);
        expect((await a.q('DELETE', 'email/aa%40example.com')).account.emails).toEqual(['aa2@example.com']);
        expect((await a.q('DELETE', 'email/aa2%40example.com')).error).toBe('last email');
        await a.q('POST', 'logout', { everywhere: true });
        expect((await b.q('GET', 'me')).account).toBeNull();
    });
    it('allows five tries per code and one use, even at once', async () => {
        const a = new Browser();
        const c = await a.q('POST', 'code', { email: 'tries@example.com' });
        const wrong = await Promise.all(Array.from({ length: 9 }, () => a.q('POST', 'verify', { challenge: c.challenge, code: 'x' })));
        expect(wrong.filter((r) => r.error === 'wrong code')).toHaveLength(4);
        expect((await a.q('POST', 'verify', { challenge: c.challenge, code: c.previewCode })).error).toBe('code expired');
        const d = await a.q('POST', 'code', { email: 'tries@example.com' });
        const both = await Promise.all([0, 1].map(() => a.q('POST', 'verify', { challenge: d.challenge, code: d.previewCode })));
        expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    });
    it('limits codes, and cannot take an address someone else has', async () => {
        const a = new Browser();
        await a.login('mine@example.com');
        await new Browser().login('theirs@example.com');
        expect((await a.login('theirs@example.com', { add: true })).error).toBe('email taken');
        for (let i = 0; i < 5; i++) await a.q('POST', 'code', { email: 'many@example.com' });
        expect((await a.q('POST', 'code', { email: 'many@example.com' })).status).toBe(429);
    });
    it('never shows a code, or lets bots by, off localhost', async () => {
        const a = new Browser();
        a.host = 'https://elhellal.com';
        const r = await a.q('POST', 'code', { email: 'live@example.com' });
        expect(r.status).toBe(503);
        expect(JSON.stringify(r)).not.toMatch(/previewCode/);
        expect((await a.q('POST', 'posts', { id: newId(), type: 'text', text: 'نص' })).status).toBe(503);
    });
    describe('by email', () => {
        type Mail = { to: string; from: { email: string }; subject: string; text: string; html: string };
        /** The live setup, with a mailbox in place of Cloudflare's service and a bot check that passes "ok". */
        const live = async (fn: (b: Browser, inbox: Mail[]) => Promise<void>, fail = '', max = '1000') => {
            const inbox: Mail[] = [];
            const kept = { ...env };
            Object.assign(env, {
                TURNSTILE_SECRET: 's', MAIL_FROM: 'login@mail.elhellal.com', MAILS_PER_DAY: max,
                EMAIL: { send: async (m: Mail) => { if (fail) throw Object.assign(new Error('no'), { code: fail }); inbox.push(m); return { messageId: '1' }; } },
            });
            vi.stubGlobal('fetch', async (_: string, o: { body: FormData }) => Response.json({ success: o.body.get('response') === 'ok' }));
            const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
            const b = new Browser();
            b.host = 'https://elhellal.com';
            try {
                await fn(b, inbox);
                return quiet.mock.calls.flat().join(' ');
            } finally {
                quiet.mockRestore();
                vi.unstubAllGlobals();
                env = kept;
            }
        };
        it('sends the code to the address only, and it opens the account', async () => {
            await live(async (b, inbox) => {
                const c = await b.q('POST', 'code', { email: 'real@example.com', turnstile: 'ok' });
                expect(Object.keys(c).sort()).toEqual(['challenge', 'email', 'headers', 'status']);
                expect(inbox).toHaveLength(1);
                expect(inbox[0]).toMatchObject({ to: 'real@example.com', from: { email: 'login@mail.elhellal.com' } });
                const code = inbox[0]!.subject.match(/^\d{6}/)![0];
                expect(inbox[0]!.text).toContain(code);
                expect(inbox[0]!.html).toContain(code);
                const r = await b.q('POST', 'verify', { challenge: c.challenge, code });
                expect(r.account.emails).toEqual(['real@example.com']);
                expect(r.headers.getSetCookie()[0]).toMatch(/; Secure/);
            });
        });
        it('sends nothing to bots', async () => {
            await live(async (b, inbox) => {
                for (const turnstile of [undefined, '', 'bad']) expect((await b.q('POST', 'code', { email: 'bot@example.com', turnstile })).status).toBe(403);
                expect(inbox).toHaveLength(0);
            });
        });
        it('stops at the daily limit, whoever asks', async () => {
            const { n } = (await env.DB.prepare('SELECT COUNT(*) AS n FROM codes').first<{ n: number }>())!;
            await live(async (b, inbox) => {
                expect((await b.q('POST', 'code', { email: 'last@example.com', turnstile: 'ok' })).status).toBe(200);
                expect((await b.q('POST', 'code', { email: 'over@example.com', turnstile: 'ok' })).error).toBe('mail limit');
                expect(inbox).toHaveLength(1);
            }, '', String(n + 1));
        });
        it('says what went wrong, and logs no address', async () => {
            for (const [code, error] of [['E_RECIPIENT_SUPPRESSED', 'mail refused'], ['E_DAILY_LIMIT_EXCEEDED', 'mail limit'], ['E_INTERNAL_SERVER_ERROR', 'mail failed']] as const) {
                const logged = await live(async (b) => {
                    const r = await b.q('POST', 'code', { email: 'fails@example.com', turnstile: 'ok' });
                    expect(r.error).toBe(error);
                    expect(r.challenge).toBeUndefined();
                }, code);
                expect(logged).toContain(code);
                expect(logged).not.toMatch(/fails@|\d{6}/);
            }
        });
    });
    it('refuses other websites', async () => {
        const a = new Browser();
        expect((await a.q('POST', 'logout', {}, { 'x-elhellal': '' })).status).toBe(403);
        expect((await a.q('POST', 'logout', {}, { origin: 'https://evil.example' })).status).toBe(403);
    });
});

describe('review', () => {
    it('shows nothing to others until approved, then only the approved version', async () => {
        const a = new Browser();
        const reader = new Browser();
        const me = await a.named('w1@example.com', 'writer1');
        const id = newId();
        const sent = await a.q('POST', 'posts', { id, type: 'text', text: 'الأولى' });
        expect(sent.post).toMatchObject({ mine: true, review: 'pending', public: false, text: 'الأولى' });
        expect(await reader.post(id)).toBeUndefined();

        await decide('post', id, 'approve');
        // The writer's name isn't approved yet, so nobody's name shows.
        expect(await reader.post(id)).toMatchObject({ text: 'الأولى', by: 'anon' });
        expect((await reader.post(id)).author).toBeUndefined();
        await decide('profile', me.id, 'approve');
        expect((await reader.post(id)).author).toMatchObject({ handle: 'writer1' });

        await a.q('PUT', `posts/${id}`, { type: 'text', text: 'الثانية' });
        expect((await reader.post(id)).text).toBe('الأولى');
        expect(await a.post(id)).toMatchObject({ text: 'الثانية', review: 'pending', public: true });
        await decide('post', id, 'reject', { note: 'السبب' });
        expect((await reader.post(id)).text).toBe('الأولى');
        expect(await a.post(id)).toMatchObject({ review: 'rejected', note: 'السبب' });
        expect(JSON.stringify(await reader.post(id))).not.toMatch(/السبب|الثانية|review|"rev"/);

        await decide('post', id, 'takedown', { note: 'x' });
        expect(await reader.post(id)).toBeUndefined();
        await decide('post', id, 'remove');
        expect(await a.post(id)).toBeUndefined();
    });
    it('approves only the version that was looked at', async () => {
        const a = new Browser();
        await a.named('w2@example.com', 'writer2');
        const id = newId();
        await a.q('POST', 'posts', { id, type: 'text', text: 'لطيف' });
        const seen = await waiting(id);
        await a.q('PUT', `posts/${id}`, { type: 'text', text: 'غير لطيف' });
        expect((await admin('POST', 'decide', { kind: 'post', id, rev: seen.rev, action: 'approve' })).status).toBe(409);
        expect(await new Browser().post(id)).toBeUndefined();
    });
    it('hides a name at once, without another review, and leaks nothing about it', async () => {
        const a = new Browser();
        const me = await a.named('w3@example.com', 'writer3');
        await decide('profile', me.id, 'approve');
        const id = newId();
        await a.q('POST', 'posts', { id, type: 'text', text: 'سر', account: 'evil', live: '{}' });
        await decide('post', id, 'approve');
        const r = await a.q('PUT', `posts/${id}`, { type: 'text', text: 'سر', hidden: true });
        expect(r.post).toMatchObject({ review: '', hidden: true });
        const seen = JSON.stringify(await new Browser().post(id));
        expect(seen).toMatch(/anon/);
        expect(seen).not.toMatch(new RegExp(`writer3|${me.id}|evil|account|"ip"|"key"`));
    });
    it('keeps the approved profile up while a change waits, and holds the new handle', async () => {
        const a = new Browser();
        const b = new Browser();
        const me = await a.named('w4@example.com', 'writer4');
        await decide('profile', me.id, 'approve');
        const id = newId();
        await a.q('POST', 'posts', { id, type: 'text', text: 'نص' });
        await decide('post', id, 'approve');
        const r = await a.q('PUT', 'me', { name: 'اسم جديد', handle: 'writer4b', link: 'example.com' });
        expect(r.account).toMatchObject({ handle: 'writer4b', review: 'pending', link: 'https://example.com/' });
        expect((await b.post(id)).author).toMatchObject({ handle: 'writer4', name: 'كاتب', link: '' });
        await b.login('w4c@example.com');
        for (const handle of ['writer4', 'writer4b', 'admin']) expect((await b.q('PUT', 'me', { name: 'آخر', handle })).status).toBe(409);
        await decide('profile', me.id, 'approve');
        expect((await b.post(id)).author).toMatchObject({ handle: 'writer4b', name: 'اسم جديد' });
        expect((await b.q('PUT', 'me', { name: 'آخر', handle: 'writer4' })).status).toBe(200);
        for (const link of ['javascript:alert(1)', 'nodots', 'https://u:p@x.com']) expect((await a.q('PUT', 'me', { name: 'اسم جديد', handle: 'writer4b', link })).error).toBe('bad url');
    });
    it('blocks a person: signed out, hidden, unable to return; unblocking undoes it', async () => {
        const a = new Browser();
        const me = await a.named('w5@example.com', 'writer5');
        const id = newId();
        await a.q('POST', 'posts', { id, type: 'text', text: 'مزعج' });
        await decide('post', id, 'approve');
        await admin('POST', 'block', { account: me.id, blocked: true });
        expect((await a.q('GET', 'me')).account).toBeNull();
        expect(await new Browser().post(id)).toBeUndefined();
        expect((await a.login('w5@example.com')).error).toBe('blocked');
        expect(await waiting(me.id, 'blocked')).toBeTruthy();
        await admin('POST', 'block', { account: me.id, blocked: false });
        expect(await new Browser().post(id)).toBeTruthy();
    });
    it('needs the admin key', async () => {
        for (const authorization of ['', 'Bearer ', 'Bearer nope']) expect((await boss.q('GET', 'admin/queue', undefined, { authorization })).status).toBe(403);
        const { ADMIN_KEY, ...bare } = env;
        const res = await worker.fetch(new Request('http://localhost/api/community/admin/queue', { headers: { authorization: 'Bearer undefined' } }), bare);
        expect(res.status).toBe(403);
        expect(ADMIN_KEY).toBeTruthy();
    });
});

describe('ready-made pictures and social accounts', () => {
    it('are saved, reviewed and shown; anything else is refused', async () => {
        const a = new Browser();
        const me = await a.named('social@example.com', 'social_1');
        const put = (more: object) => a.q('PUT', 'me', { name: 'كاتب', handle: 'social_1', ...more });
        const saved = await put({ image: '/avatars/oud.svg', social: { instagram: '@omar.k', x: 'https://twitter.com/omar', tiktok: '' } });
        expect(saved.account).toMatchObject({ image: '/avatars/oud.svg', social: { x: 'https://x.com/omar', instagram: 'https://www.instagram.com/omar.k' } });
        await decide('profile', me.id, 'approve');
        expect((await new Browser().q('GET', 'writer/social_1')).author).toMatchObject({ image: '/avatars/oud.svg', social: { x: 'https://x.com/omar' } });
        // The same again, in another order, is no change; and saving a name keeps them.
        expect((await put({ social: { x: 'omar', instagram: 'omar.k' } })).account.review).toBe('');
        expect((await put({})).account.social.x).toBe('https://x.com/omar');
        expect((await put({ image: '/avatars/nope.svg' })).error).toBe('bad picture');
        expect((await put({ cover: '/avatars/oud.svg' })).error).toBe('bad picture');
        expect((await put({ social: { x: 'https://evil.example/omar' } })).error).toBe('bad social: x');
        expect((await put({ social: 'x' })).error).toBe('bad social');
        expect((await put({ social: {} })).account.social).toEqual({});
    });
});

describe('pictures', () => {
    it('are private until approved, and gone when nothing shows them', async () => {
        const a = new Browser();
        const reader = new Browser();
        await a.named('p1@example.com', 'photo1');
        const { url } = await a.q('POST', 'image', png('one'));
        const at = url.replace('/api/community/', '');
        const id = newId();
        await a.q('POST', 'posts', { id, type: 'photo', photos: [url], text: '' });
        expect((await reader.q('GET', at)).status).toBe(404);
        expect((await a.q('GET', at)).headers.get('cache-control')).toMatch(/private/);
        expect((await admin('GET', at)).status).toBe(200);
        await decide('post', id, 'approve');
        const open = await reader.q('GET', at);
        expect([open.status, open.headers.get('content-type'), open.headers.get('x-content-type-options')]).toEqual([200, 'image/png', 'nosniff']);
        await decide('post', id, 'takedown');
        expect((await reader.q('GET', at)).status).toBe(404);
        await a.q('DELETE', `posts/${id}`);
        expect(await env.IMAGES.head(at.split('/')[1]!)).toBeNull();
    });
    it('keep the approved one while its replacement waits', async () => {
        const a = new Browser();
        await a.named('p2@example.com', 'photo2');
        const [one, two] = [(await a.q('POST', 'image', png('p2a'))).url, (await a.q('POST', 'image', png('p2b'))).url];
        const id = newId();
        await a.q('POST', 'posts', { id, type: 'photo', photos: [one], text: '' });
        await decide('post', id, 'approve');
        await a.q('PUT', `posts/${id}`, { type: 'photo', photos: [two], text: '' });
        const status = async (u: string) => (await new Browser().q('GET', u.replace('/api/community/', ''))).status;
        expect([await status(one), await status(two)]).toEqual([200, 404]);
        await decide('post', id, 'approve');
        expect([await status(one), await status(two)]).toEqual([404, 200]);
    });
    it('must be real, uploaded, and the writer’s own', async () => {
        const a = new Browser();
        const b = new Browser();
        await a.named('p3@example.com', 'photo3');
        await b.named('p4@example.com', 'photo4');
        const { url } = await a.q('POST', 'image', png('p3'));
        expect((await a.q('POST', 'image', new TextEncoder().encode('<svg onload=alert(1)>'))).status).toBe(415);
        expect((await new Browser().q('POST', 'image', png('x'))).status).toBe(401);
        for (const photos of [[url], ['https://evil.example/x.png'], ['/api/community/image/../a.png'], [`/api/community/image/${'0'.repeat(24)}.png`]])
            expect((await b.q('POST', 'posts', { id: newId(), type: 'photo', photos, text: '' })).error).toBe('bad picture');
        for (const u of ['http://example.com/x.png', 'https://localhost/x', 'https://127.0.0.1/x', 'file:///etc/passwd']) expect((await a.q('POST', 'image-url', { url: u })).error).toBe('bad url');
    });
});

describe('without an account', () => {
    it('publishes words only, three a day, held by a private link', async () => {
        const g = new Browser();
        const other = new Browser();
        const id = newId();
        const r = await g.q('POST', 'posts', { id, type: 'text', text: 'ضيف' });
        expect(r.post).toMatchObject({ mine: true, guest: true, review: 'pending' });
        for (const body of [{ type: 'article', title: 'x', html: '<p>x</p>' }, { type: 'photo', photos: [] }, { type: 'text', text: 'x', reblog: 's:x' }]) expect((await g.q('POST', 'posts', { id: newId(), ...body })).status).toBe(401);
        expect((await other.q('DELETE', `posts/${id}`)).status).toBe(403);
        expect((await other.q('POST', 'manage', { id, key: 'no' })).status).toBe(404);
        await other.q('POST', 'manage', { id, key: r.key });
        expect((await other.post(id)).mine).toBe(true);
        for (let i = 0; i < 2; i++) await g.q('POST', 'posts', { id: newId(), type: 'text', text: 'نص' });
        g.jar.clear();
        expect((await g.q('POST', 'posts', { id: newId(), type: 'text', text: 'نص' })).status).toBe(429);
        // Signing in and claiming moves it into the account, still unnamed.
        expect((await other.login('g1@example.com')).loose).toBe(1);
        await other.q('POST', 'claim', {});
        expect(await other.post(id)).toMatchObject({ mine: true, guest: false, hidden: true });
        expect((await new Browser().q('POST', 'manage', { id, key: r.key })).status).toBe(404);
    });
});

describe('what is stored', () => {
    it('follows count once, and deleting an account takes everything with it', async () => {
        const a = new Browser();
        const b = new Browser();
        const me = await a.named('d1@example.com', 'gone1');
        await b.named('d2@example.com', 'stay1');
        for (let i = 0; i < 2; i++) await b.q('PUT', 'lists', { following: [me.id, '@zluck'], saved: ['s:x'] });
        expect((await a.q('GET', 'me')).account.followers).toBe(1);
        expect((await b.q('GET', 'me')).account.lists).toMatchObject({ following: [me.id, '@zluck'], saved: ['s:x'] });
        const { url } = await a.q('POST', 'image', png('d1'));
        await a.q('POST', 'posts', { id: newId(), type: 'photo', photos: [url], text: '' });
        await a.q('DELETE', 'me');
        for (const t of ['posts', 'images', 'emails', 'sessions']) expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE account = ?`).bind(me.id).first<{ n: number }>())!.n).toBe(0);
        expect(await env.IMAGES.head(url.split('/').pop()!)).toBeNull();
    });
    it('checks every type', async () => {
        const a = new Browser();
        await a.named('t1@example.com', 'types1');
        const send = async (body: object) => (await a.q('POST', 'posts', { id: newId(), ...body })).status;
        expect(await send({ type: 'quote', q: { text: 'قول', author: 'قائل، كتاب', who: 'قائل', source: 'كتاب' } })).toBe(200);
        expect(await send({ type: 'chat', speakers: ['أ', 'ب'], lines: [{ s: 0, t: 'نعم' }] })).toBe(200);
        expect(await send({ type: 'link', url: 'https://example.com', title: 'رابط' })).toBe(200);
        expect(await send({ type: 'article', title: 'عنوان', html: '<p>نص</p>', cover: '', category: 'books', tags: ['أ'] })).toBe(200);
        expect(await send({ type: 'book', html: '<p>نص</p>', slug: 'كتاب', entry: { title: 'كتاب', author: 'مؤلف', cover: '' } })).toBe(200);
        expect(await send({ type: 'text', reblog: 's:مقال' })).toBe(200);
        for (const bad of [{ type: 'text', text: ' ' }, { type: 'chat', speakers: ['أ'], lines: [{ s: 3, t: 'x' }] }, { type: 'link', url: 'javascript:alert(1)', title: 'x' }, { type: 'article', title: 'x', html: '<p> </p>' }, { type: 'book', html: '<p>x</p>', slug: '../x' }, { type: 'nope' }]) expect(await send(bad)).toBe(400);
    });
    it('takes Arabic only, except in the username and addresses', async () => {
        const a = new Browser();
        const { handle } = await a.named('ar1@example.com', 'arabic_1');
        expect(handle).toBe('arabic_1');
        const send = async (body: object) => (await a.q('POST', 'posts', { id: newId(), ...body })).error;
        const ok = { type: 'article', title: 'عنوان ١ (2026) 🇩🇿', html: '<p>نصٌّ مُشكَّل، ڤيديو &amp; «كلام»&nbsp;ℹ️ <a href="https://example.com">الرابط</a></p>', tags: ['وسم_1'] };
        expect(await send(ok)).toBeUndefined();
        for (const bad of [
            { ...ok, title: 'عنوان Hello' }, { ...ok, tags: ['news'] }, { ...ok, html: '<p>نص <b>h</b></p>' }, { ...ok, html: '<p>&#72;&#x69;</p>' }, { ...ok, html: '<p>caf&eacute;</p>' },
            { type: 'text', text: 'Привет' }, { type: 'text', text: '你好' }, { type: 'text', text: 'été' }, { type: 'text', text: 'نص', title: 'x' }, { type: 'text', text: 'wow', reblog: 's:x' },
            { type: 'link', url: 'https://example.com', title: 'Example' },
            { type: 'quote', q: { text: 'قول', author: 'Plato', who: 'أفلاطون', source: 'كتاب' } },
            { type: 'chat', speakers: ['أ', 'Bob'], lines: [{ s: 0, t: 'نعم' }] }, { type: 'chat', speakers: ['أ'], lines: [{ s: 0, t: 'yes' }] },
            { type: 'book', html: '<p>نص</p>', slug: 'كتاب', entry: { title: 'كتاب', author: 'Orwell', cover: '' } },
        ]) expect(await send(bad), JSON.stringify(bad)).toBe('arabic only');
        for (const bad of [{ name: 'Sam' }, { name: 'سامي', bio: 'writer' }]) expect((await a.q('PUT', 'me', { handle: 'arabic_1', ...bad })).error).toBe('arabic only');
        // A post from before the rule: its name can still be hidden, its words only changed to Arabic.
        const id = newId();
        await a.q('POST', 'posts', { id, type: 'text', text: 'نص' });
        await env.DB.prepare('UPDATE posts SET draft = ? WHERE id = ?').bind(JSON.stringify({ type: 'text', text: 'old', tags: [], title: '' }), id).run();
        expect((await a.q('PUT', `posts/${id}`, { type: 'text', text: 'old', hidden: true })).status).toBe(200);
        expect((await a.q('PUT', `posts/${id}`, { type: 'text', text: 'older' })).error).toBe('arabic only');
    });
    it('cleans up what was never published, and nothing else', async () => {
        const a = new Browser();
        await a.named('c1@example.com', 'clean1');
        const [used, unused] = [(await a.q('POST', 'image', png('used'))).url, (await a.q('POST', 'image', png('unused'))).url];
        await a.q('POST', 'posts', { id: newId(), type: 'photo', photos: [used], text: '' });
        await env.DB.prepare('UPDATE images SET created = 1').run();
        await worker.scheduled({} as ScheduledController, env);
        expect(await env.IMAGES.head(used.split('/').pop()!)).not.toBeNull();
        expect(await env.IMAGES.head(unused.split('/').pop()!)).toBeNull();
    });
});

describe('cleanHtml', () => {
    it('keeps what the editor makes', () => {
        const img = `/api/community/image/${'a'.repeat(24)}.png`;
        const html = `<h2>عنوان</h2><p>نص <strong>مهم</strong> &amp; <a href="#/book/x">كتاب</a><br></p><figure><img src="${img}" alt="وصف"></figure>`;
        expect(cleanHtml(html)).toBe(html);
        expect(cleanHtml('<a href="https://x.com/?a=1&amp;b=2">x</a>')).toBe('<a href="https://x.com/?a=1&amp;b=2" target="_blank" rel="noopener nofollow ugc">x</a>');
    });
    it('lets nothing else through as markup', () => {
        const cases: [string, string][] = [
            ['<script>alert(1)</script>ok', 'ok'],
            ['<p onclick="x()" style="a">x</p>', '<p>x</p>'],
            ['<a href="javascript:alert(1)">x</a>', '<a>x</a>'],
            ['<img src=x onerror=alert(1)>', ''],
            ['<img src="https://t.example/pixel.gif">', ''],
            ['<div><p>x</div>', '<p>x</p>'],
            ['<scr<script>ipt>x', '&lt;scr<script>ipt&gt;x'.replace('<script>', '')],
            ['a < b & c', 'a &lt; b &amp; c'],
            ['<p', '&lt;p'],
            ['</p></p><b>x', '<b>x</b>'],
        ];
        for (const [from, to] of cases) {
            const out = cleanHtml(from);
            expect(out).not.toMatch(/<(script|scr)|onclick|onerror|javascript:/i);
            if (!from.startsWith('<scr<')) expect(out).toBe(to);
        }
    });
    it('is quick on hostile input', () => {
        const t = performance.now();
        for (const s of ['<', '<a ', '<!--', '<svg>', '<b>', '</b>', '&']) cleanHtml(s.repeat(300_000 / s.length));
        expect(performance.now() - t).toBeLessThan(2000);
    });
});

describe('finding posts', () => {
    const publish = async (b: Browser, post: object) => {
        const id = newId();
        expect((await b.q('POST', 'posts', { id, ...post })).status).toBe(200);
        expect((await decide('post', id, 'approve')).ok).toBe(true);
        return id;
    };
    const ids = async (b: Browser, q: string) => (await b.q('GET', `posts?${q}`)).posts.map((p: any) => p.id);
    it('by words, category, type, writer and id: approved ones only, never tying a hidden post to its writer', async () => {
        const a = new Browser();
        const me = await a.named('finder@example.com', 'finder');
        expect((await decide('profile', me.id, 'approve')).ok).toBe(true);
        const art = await publish(a, { type: 'article', title: 'مَدرسة الإسكندرية', html: '<p>عن <b>المكتبة</b> القديمة</p>', category: 'history' });
        const hid = await publish(a, { type: 'text', text: 'سرّ في المدرسة', hidden: true });
        const waits = newId();
        await a.q('POST', 'posts', { id: waits, type: 'text', text: 'مدرسة تنتظر' });
        const r = new Browser();
        expect(await ids(r, `q=${encodeURIComponent('مدرسه')}`)).toEqual([hid, art]);
        expect(await ids(r, `q=${encodeURIComponent('المكتبه اسكندريه')}`)).toEqual([art]);
        expect(await ids(r, `q=${encodeURIComponent('<b>')}`)).toEqual([]);
        expect(await ids(r, 'topic=history&type=article')).toEqual([art]);
        expect(await ids(r, `by=${me.id}`)).toEqual([art]);
        expect(await ids(r, 'by=')).toEqual([]);
        expect((await ids(r, `ids=${art},${hid},${waits}`)).sort()).toEqual([art, hid].sort());
        const page = await r.q('GET', 'writer/finder');
        expect(page).toMatchObject({ total: 1, next: null, author: { handle: 'finder' } });
        expect(page.posts.map((p: any) => p.id)).toEqual([art]);
        expect((await r.q('GET', 'writer/nobody')).status).toBe(404);
        // An edit waiting for review changes nothing about how the approved version is found.
        await a.q('PUT', `posts/${art}`, { type: 'article', title: 'عنوان آخر', html: '<p>جديد</p>', category: 'science' });
        expect(await ids(r, 'topic=history')).toEqual([art]);
        expect(await ids(r, 'topic=science')).toEqual([]);
        await admin('POST', 'block', { account: me.id, blocked: true });
        expect(await ids(r, 'topic=history')).toEqual([]);
        expect((await r.q('GET', 'writer/finder')).status).toBe(404);
    });
    it('page by page, each once', async () => {
        const live = JSON.stringify({ type: 'link', text: '', tags: [], url: 'https://example.com', title: 'x' });
        await env.DB.batch(Array.from({ length: 90 }, (_, i) => env.DB.prepare("INSERT INTO posts (id, type, live, state, created, changed) VALUES (?, 'link', ?, 'live', ?, 0)").bind(`n1${String(i).padStart(12, '0')}`, live, 1000 + i)));
        const got: string[] = [];
        let before: number | null = 0;
        let pages = 0;
        while (before !== null) {
            const r: Got = await new Browser().q('GET', `posts?type=link&before=${before}`);
            got.push(...r.posts.map((p: any) => p.id));
            before = r.next;
            pages++;
        }
        expect(pages).toBe(3);
        expect(new Set(got).size).toBe(got.length);
        expect(got.filter((id) => id.startsWith('n1000')).length).toBe(90);
    });
});

describe('reports', () => {
    it('reach the admin without hiding anything, and are settled by a decision', async () => {
        const a = new Browser();
        const me = await a.named('reported@example.com', 'reported');
        await decide('profile', me.id, 'approve');
        const id = newId();
        await a.q('POST', 'posts', { id, type: 'text', text: 'النسخة المنشورة' });
        const say = (b: Browser, body: object) => b.q('POST', 'report', { kind: 'post', id, reason: 'spam', ...body });
        const r = new Browser();
        expect((await say(r, {})).status).toBe(404); // not public yet
        await decide('post', id, 'approve');
        expect((await say(r, { reason: 'because' })).status).toBe(400);
        expect((await say(r, { note: '<b>إعلان</b>' })).ok).toBe(true);
        expect((await say(r, { reason: 'copied' })).ok).toBe(true);
        expect((await say(new Browser(), {})).ok).toBe(true);
        expect((await say(r, { kind: 'profile', id: me.id })).ok).toBe(true);
        await a.q('PUT', `posts/${id}`, { type: 'text', text: 'تعديل ينتظر' });
        const q = await admin('GET', 'queue?state=reported');
        expect(q.counts.reported).toBe(2);
        const x = q.items.find((i: any) => i.id === id);
        expect(x.content.text).toBe('النسخة المنشورة');
        expect(x.reports.map((y: any) => y.reason).sort()).toEqual(['copied', 'spam']);
        expect(JSON.stringify(q)).not.toContain('ip:');
        expect(await r.post(id)).toBeTruthy();
        expect((await admin('POST', 'decide', { kind: 'profile', id: me.id, action: 'dismiss' })).ok).toBe(true);
        expect((await admin('POST', 'decide', { kind: 'post', id, rev: x.rev, action: 'takedown', note: 'منقول' })).ok).toBe(true);
        expect((await admin('GET', 'queue?state=reported')).items).toEqual([]);
        expect(await r.post(id)).toBeUndefined();
    });
    it('are limited, and forget the address after a day', async () => {
        const live = JSON.stringify({ type: 'text', text: 'x', tags: [] });
        const ids = Array.from({ length: 11 }, () => newId());
        await env.DB.batch(ids.map((id) => env.DB.prepare("INSERT INTO posts (id, type, live, state, created, changed) VALUES (?, 'text', ?, 'live', 5, 5)").bind(id, live)));
        const r = new Browser();
        const got = [];
        for (const id of ids) got.push((await r.q('POST', 'report', { kind: 'post', id, reason: 'other' })).status);
        expect(got).toEqual([...Array(10).fill(200), 429]);
        await env.DB.prepare('UPDATE reports SET created = 1').run();
        await worker.scheduled({} as ScheduledController, env);
        expect((await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(reporter LIKE 'ip:%'), 0) AS ips FROM reports").first<any>())).toEqual({ n: 10, ips: 0 });
    });
});

describe('the Studio', () => {
    const post = (extra = {}) => ({ id: newId(), type: 'quote', q: { text: 'العلم في الصغر', author: 'مثل عربي' }, tags: ['علم'], ...extra });
    const omar = { handle: 'omar', name: 'عمر الحربي', bio: 'كاتب', image: '/personas/omar-face.webp', cover: '/personas/omar.webp' };

    it('needs the admin key', async () => {
        for (const at of ['page', 'publish', 'retitle', 'upload/omar']) expect((await boss.q('POST', `admin/${at}`, {})).status).toBe(403);
    });

    it('publishes as a house writer, at once and labelled', async () => {
        expect((await admin('POST', 'publish', { handle: 'omar', post: post() })).status).toBe(404);
        expect((await admin('POST', 'page', omar)).author).toMatchObject({ id: 'house-omar', handle: 'omar', house: true });
        const p = post();
        expect((await admin('POST', 'publish', { handle: 'omar', post: p })).id).toBe(p.id);
        expect((await admin('POST', 'publish', { handle: 'omar', post: p })).status).toBe(409);
        const seen = await new Browser().q('GET', 'writer/omar');
        expect(seen).toMatchObject({ total: 1, author: { name: 'عمر الحربي', house: true } });
        expect(seen.posts[0]).toMatchObject({ id: p.id, ai: true, type: 'quote' });
        // Saving the page again changes it and makes no second account.
        await admin('POST', 'page', { ...omar, name: 'عمر' });
        expect((await new Browser().q('GET', 'writer/omar'))).toMatchObject({ total: 1, author: { name: 'عمر' } });
        expect((await admin('POST', 'page', { ...omar, cover: 'https://evil.example/x.webp' })).status).toBe(400);
        expect((await admin('POST', 'publish', { handle: 'omar', post: post({ q: { text: 'English words', author: 'مثل' } }) })).status).toBe(400);
    });

    it('shows its pictures, books and lives to everyone', async () => {
        await admin('POST', 'page', omar);
        const { url } = await admin('POST', 'upload/omar', png('studio'));
        const file = url.split('/').pop();
        const reader = new Browser();
        expect((await reader.q('GET', `image/${file}`)).status).toBe(404);
        expect((await admin('POST', 'publish', { handle: 'omar', post: { id: newId(), type: 'photo', photos: [url], text: 'صورة' } })).status).toBe(200);
        expect((await reader.q('GET', `image/${file}`)).status).toBe(200);
        const book = { id: newId(), type: 'book', slug: 'كتاب-جديد', html: '<p>ملخص</p>', entry: { title: 'كتاب جديد', author: 'مؤلف' } };
        await admin('POST', 'publish', { handle: 'omar', post: book });
        expect((await reader.q('GET', `posts?type=book&topic=${encodeURIComponent('كتاب-جديد')}`)).posts[0]).toMatchObject({ id: book.id, entry: { title: 'كتاب جديد' } });
    });

    it('writes on the owner\'s account and on no other reader\'s', async () => {
        const a = new Browser();
        const { id } = await a.named('owner@example.com', 'the_owner');
        await decide('profile', id, 'approve');
        expect((await admin('POST', 'publish', { handle: 'the_owner', post: post() })).status).toBe(403);
        expect((await admin('POST', 'page', { ...omar, handle: 'the_owner' })).status).toBe(400);
        env.OWN_HANDLES = 'the_owner';
        const p = post();
        await admin('POST', 'publish', { handle: 'the_owner', post: p });
        expect(await a.post(p.id)).toMatchObject({ mine: true, public: true, ai: true });
        // Their own edit waits for review like any other, and keeps the label.
        await a.q('PUT', `posts/${p.id}`, { ...p, q: { text: 'العلم في الصغر كالنقش', author: 'مثل عربي' } });
        await decide('post', p.id, 'approve');
        expect((await new Browser().q('GET', `posts?ids=${p.id}`)).posts[0]).toMatchObject({ ai: true, q: { text: 'العلم في الصغر كالنقش' } });
        const own = post();
        await admin('POST', 'publish', { handle: 'the_owner', ai: false, post: own });
        expect((await new Browser().q('GET', `posts?ids=${own.id}`)).posts[0].ai).toBeUndefined();
        // Their page: the header picture and bio, and nothing else of it.
        const { url } = await admin('POST', 'upload/the_owner', png('cover'));
        expect((await admin('POST', 'page', { handle: 'the_owner', name: 'غيره', bio: 'طالب طب', cover: url })).author).toMatchObject({ name: 'كاتب', bio: 'طالب طب', cover: url });
        expect((await new Browser().q('GET', `image/${url.split('/').pop()}`)).status).toBe(200);
        env.OWN_HANDLES = '';
    });

    it('gives an article a better title, and nobody else\'s', async () => {
        await admin('POST', 'page', omar);
        const a = { id: newId(), type: 'article', title: '97% من الناس: ماذا يعني هذا؟', html: '<p>نص المقال</p>' };
        await admin('POST', 'publish', { handle: 'omar', post: a });
        expect((await admin('POST', 'retitle', { handle: 'omar', id: a.id, title: 'English title' })).status).toBe(400);
        expect((await admin('POST', 'retitle', { handle: 'omar', id: newId(), title: 'عنوان جديد' })).status).toBe(404);
        expect((await admin('POST', 'retitle', { handle: 'omar', id: a.id, title: 'عنوان بسيط' })).status).toBe(200);
        expect((await new Browser().q('GET', `posts?ids=${a.id}`)).posts[0]).toMatchObject({ title: 'عنوان بسيط', html: '<p>نص المقال</p>', ai: true });
        const b = new Browser();
        const { id } = await b.named('other@example.com', 'other_one');
        await decide('profile', id, 'approve');
        expect((await admin('POST', 'retitle', { handle: 'other_one', id: a.id, title: 'عنوان بسيط' })).status).toBe(403);
    });

    it('lets a house article name things in Latin letters, and nothing else', async () => {
        await admin('POST', 'page', omar);
        const html = '<p>حزم خبيثة كثيرة ظهرت هذا العام على npm وغيرها من المستودعات</p>';
        const ok = (p: object) => admin('POST', 'publish', { handle: 'omar', post: { id: newId(), ...p } });
        expect((await ok({ type: 'article', title: 'حزم npm الخبيثة', html })).status).toBe(200);
        expect((await ok({ type: 'article', title: 'Bad packages', html })).status).toBe(400);
        expect((await ok({ type: 'article', title: 'حزم', html: '<p>An English article with كلمة</p>' })).status).toBe(400);
        expect((await ok({ type: 'text', text: 'حزم npm' })).status).toBe(400);
    });

    it('keeps the date of an older house article, never a later one', async () => {
        await admin('POST', 'page', omar);
        const at = async (date: unknown) => {
            const p = post();
            await admin('POST', 'publish', { handle: 'omar', date, post: p });
            return Date.parse((await new Browser().q('GET', `posts?ids=${p.id}`)).posts[0].date);
        };
        const old = Date.UTC(2026, 4, 10, 8);
        expect(await at(old)).toBe(old);
        for (const bad of [Date.now() + 1e9, -5, 'x', undefined]) expect(Math.abs((await at(bad)) - Date.now())).toBeLessThan(60_000);
    });

    it('leaves a reader their handle', async () => {
        await new Browser().named('layla@example.com', 'layla_x');
        expect((await admin('POST', 'page', { ...omar, handle: 'layla-x' })).status).toBe(200);
        const b = new Browser();
        const { id } = await b.named('sami@example.com', 'samiwriter');
        await decide('profile', id, 'approve');
        expect((await admin('POST', 'page', { ...omar, handle: 'samiwriter' })).status).toBe(409);
    });
});
