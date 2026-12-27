/** What the Worker's parts share: bindings, errors, hashing, and who is asking. */
import { COMMUNITY_API } from '../../../src/lib/community-html';

export interface Env {
    DB: D1Database;
    IMAGES: R2Bucket;
    /** Cloudflare Email Service, for sign-in codes. */
    EMAIL?: SendEmail;
    MAIL_FROM?: string;
    /** Most codes emailed in 24 hours, whoever asks. */
    MAILS_PER_DAY?: string;
    /** Secret: what the admin panel signs its requests with. */
    ADMIN_KEY?: string;
    /** Secret: mixed into IP hashes. */
    SALT?: string;
    /** Secret: Cloudflare Turnstile's. Required live, see `human`. */
    TURNSTILE_SECRET?: string;
    /** Its public half, handed to the page. */
    TURNSTILE_SITEKEY?: string;
    /** The site owner's own usernames, comma-separated: the only readers' accounts the admin's Studio may post on (studio.ts). */
    OWN_HANDLES?: string;
    /** "1" in .dev.vars only: shows the sign-in code instead of emailing it. Ignored off localhost. */
    PREVIEW?: string;
}

export class HttpError extends Error {
    constructor(public status: number, message: string) {
        super(message);
    }
}

export interface AccountRow {
    id: string;
    handle: string;
    next_handle: string | null;
    live: string | null;
    draft: string | null;
    state: string;
    rev: number;
    note: string;
    lists: string;
    blocked: number;
    created: number;
    changed: number;
    followers: number;
}
/** Every query that needs an account takes it whole, with its follower count. */
export const ACCOUNT = 'a.*, (SELECT COUNT(*) FROM follows f WHERE f.target = a.id) AS followers';

export interface Visitor {
    account: AccountRow | null;
    /** Hash of the session cookie, when signed in, and when it runs out. */
    session: string;
    token: string;
    expires: number;
    /** Hash of the guest cookie, or "". */
    guest: string;
    ip: string;
    local: boolean;
    cookies: string[];
}

export const DAY = 86_400_000;
export const HOUR = 3_600_000;

export async function sha(value: string | ArrayBuffer): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', typeof value === 'string' ? new TextEncoder().encode(value) : value);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** 192 random bits, safe in a URL. */
export const secret = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_');
/** Compares hashes, so timing says nothing about the secret. */
export const same = async (a: string, b: string) => (await sha(a)) === (await sha(b));
export const line = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function cookie(v: Visitor, name: string, value: string, days: number) {
    v.cookies.push(`${name}=${value}; Path=${COMMUNITY_API}; HttpOnly; SameSite=Lax; Max-Age=${days * 86_400}${v.local ? '' : '; Secure'}`);
}

export async function visitor(request: Request, env: Env): Promise<Visitor> {
    const { hostname } = new URL(request.url);
    const jar = new Map((request.headers.get('cookie') ?? '').split(/;\s*/).map((c) => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)] as const));
    const token = jar.get('eh_session') ?? '';
    const guest = jar.get('eh_guest') ?? '';
    const session = token ? await sha(token) : '';
    const row = session
        ? await env.DB.prepare(`SELECT ${ACCOUNT}, s.expires FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.hash = ? AND s.expires > ? AND a.blocked = 0`)
              .bind(session, Date.now())
              .first<AccountRow & { expires: number }>()
        : null;
    return {
        account: row,
        session: row ? session : '',
        token,
        expires: row?.expires ?? 0,
        guest: guest ? await sha(guest) : '',
        ip: (await sha(`${env.SALT ?? ''}:${request.headers.get('CF-Connecting-IP') ?? ''}`)).slice(0, 24),
        local: hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname.endsWith('.localhost'),
        cookies: [],
    };
}
export function signedIn(v: Visitor): AccountRow {
    if (!v.account) throw new HttpError(401, 'sign in');
    return v.account;
}

/** The bot check on what can be done without an account. Live, a missing key refuses rather than lets through. */
export async function human(env: Env, v: Visitor, token: unknown) {
    // Locally there is none to pass, unless a (test) key is set to try it.
    if (v.local && !env.TURNSTILE_SECRET) return;
    if (!env.TURNSTILE_SECRET) throw new HttpError(503, 'not ready');
    if (typeof token === 'string' && token && token.length <= 2048) {
        const form = new FormData();
        form.append('secret', env.TURNSTILE_SECRET);
        form.append('response', token);
        const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form, signal: AbortSignal.timeout(15_000) }).catch(() => {
            throw new HttpError(503, 'captcha failed');
        });
        const data = (await res.json().catch(() => ({}))) as { success?: boolean };
        if (data.success === true) return;
    }
    throw new HttpError(403, 'captcha failed');
}

export interface Profile {
    name: string;
    bio: string;
    link: string;
    image: string;
    cover: string;
    /** Network (src/lib/socials.ts) → the account's address. */
    social: Record<string, string>;
}
const NO_PROFILE: Profile = { name: '', bio: '', link: '', image: '', cover: '', social: {} };
export const profileOf = (json: string | null): Profile => ({ ...NO_PROFILE, ...(json ? JSON.parse(json) : {}) });
/** What the id of a house writer's account starts with (studio.ts). Readers' ids start with "a". */
export const HOUSE_ID = 'house-';
const month = (t: number) => new Date(t).toISOString().slice(0, 7);
/** What everyone may see: approved details only, and nothing before there are any. */
export const pub = (a: AccountRow) => (a.live && !a.blocked ? { id: a.id, handle: a.handle, ...profileOf(a.live), joined: month(a.created), followers: a.followers, ...(a.id.startsWith(HOUSE_ID) ? { house: true } : {}) } : null);
/** The same as its owner sees it, waiting changes included. */
export const mineView = (a: AccountRow) => ({ id: a.id, handle: a.next_handle ?? a.handle, ...profileOf(a.draft ?? a.live), joined: month(a.created), followers: a.followers });
