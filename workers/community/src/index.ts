/**
 * The community version's backend: accounts, posts, pictures, review queue.
 * Live it would answer elhellal.com/api/community/*; for now `astro dev` runs
 * this same code on local D1 and R2 (scripts/lib/community-dev.mjs).
 *
 *   GET    me                    who is asking; PUT changes the profile, DELETE the whole account
 *   POST   code, verify, logout  signing in with an emailed code
 *   DELETE email/<address>       forget one of the account's addresses
 *   PUT    lists                 saved, liked, following
 *   GET    posts                 own posts + a page of approved ones; POST adds, PUT / DELETE posts/<id>
 *          ?before= ?type= ?topic= ?q= ?by=<ids> ?ids=   only approved ones, narrowed down
 *   GET    writer/<handle>       a writer's page: profile and approved posts; ?before=
 *   POST   claim, manage         posts published without an account
 *   POST   image, image-url      a picture's bytes, or its address → { url }; GET image/<file>
 *   POST   report                a reader reports a post or a profile
 *   GET    admin/queue?state=    pending | reported | live | rejected | blocked      (ADMIN_KEY)
 *   POST   admin/decide, admin/block; GET admin/image/<file>              (ADMIN_KEY)
 *   POST   admin/page, admin/publish, admin/retitle, admin/upload/<handle>   the Studio: house writers, and the owner's own account (ADMIN_KEY)
 *
 * Nothing a reader sends is shown to others before it is approved (review.ts).
 */
import { COMMUNITY_API } from '../../../src/lib/community-html';
import { cleanUp, deleteAccount, dropEmail, logout, saveLists, startCode, updateProfile, verify, whoami } from './accounts';
import { HttpError, visitor, type Env } from './core';
import { dropUnused, importImage, MAX_IMAGE, readUpTo, saveImage, serveImage } from './images';
import { claim, createPost, deletePost, editPost, listPosts, manage, writer, type Find } from './posts';
import { block, decide, isAdmin, queue, report } from './review';
import { publish, retitle, savePage, upload } from './studio';

const MAX_BODY = 1_000_000;

async function json(request: Request): Promise<Record<string, unknown>> {
    const raw = new TextDecoder().decode(await readUpTo(request, MAX_BODY));
    if (!raw) return {};
    try {
        const body = JSON.parse(raw);
        if (body && typeof body === 'object' && !Array.isArray(body)) return body;
    } catch {
        // fall through
    }
    throw new HttpError(400, 'bad json');
}

function find(p: URLSearchParams): Find {
    const list = (k: string) => (p.has(k) ? p.get(k)!.split(',').filter(Boolean) : undefined);
    return { before: Number(p.get('before')) || 0, type: p.get('type') ?? '', topic: p.get('topic') ?? '', q: (p.get('q') ?? '').slice(0, 200), by: list('by'), ids: list('ids') };
}

async function admin(request: Request, env: Env, at: string, arg: string, url: URL): Promise<Response | object> {
    if (!(await isAdmin(request, env))) throw new HttpError(403, 'forbidden');
    if (at === 'GET queue') return queue(env, url.searchParams.get('state') ?? 'pending');
    if (at === 'GET image') return serveImage(env, arg, 'admin');
    if (at === 'POST decide') return decide(env, await json(request));
    if (at === 'POST block') return block(env, await json(request));
    if (at === 'POST page') return savePage(env, await json(request));
    if (at === 'POST retitle') return retitle(env, await json(request));
    if (at === 'POST publish') return publish(env, await json(request));
    if (at === 'POST upload') return upload(env, arg, await readUpTo(request, MAX_IMAGE));
    throw new HttpError(404, 'not found');
}

async function handle(request: Request, env: Env, cookies: (list: string[]) => void): Promise<Response | object> {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(COMMUNITY_API)) throw new HttpError(404, 'not found');
    const [name = '', arg = '', extra = ''] = url.pathname.slice(COMMUNITY_API.length).split('/').map((s) => decodeURIComponent(s));
    if (name === 'admin') return admin(request, env, `${request.method} ${arg}`, extra, url);
    if (request.method !== 'GET') {
        // Another website open in the browser can't send this header, nor our origin.
        const origin = request.headers.get('origin');
        if (request.headers.get('x-elhellal') !== '1' || (origin && URL.parse(origin)?.host !== url.host)) throw new HttpError(403, 'forbidden');
    }
    const v = await visitor(request, env);
    cookies(v.cookies);
    switch (`${request.method} ${name}`) {
        case 'GET me': return whoami(env, v);
        case 'PUT me': return updateProfile(env, v, await json(request));
        case 'DELETE me': return deleteAccount(env, v);
        case 'POST code': return startCode(env, v, await json(request));
        case 'POST verify': return verify(env, v, await json(request));
        case 'POST logout': return logout(env, v, !!(await json(request)).everywhere);
        case 'DELETE email': return dropEmail(env, v, arg);
        case 'PUT lists': return saveLists(env, v, await json(request));
        case 'GET posts': return listPosts(env, v, find(url.searchParams));
        case 'GET writer': return writer(env, v, arg, find(url.searchParams).before ?? 0);
        case 'POST posts': return createPost(env, v, await json(request));
        case 'PUT posts': return editPost(env, v, arg, await json(request));
        case 'DELETE posts': return deletePost(env, v, arg);
        case 'POST claim': return claim(env, v);
        case 'POST report': return report(env, v, await json(request));
        case 'POST manage': return manage(env, v, await json(request));
        case 'GET image': return serveImage(env, arg, v);
        case 'POST image':
            if (!v.account) throw new HttpError(401, 'sign in for this type');
            return saveImage(env, v, await readUpTo(request, MAX_IMAGE));
        case 'POST image-url': return importImage(env, v, (await json(request)).url);
    }
    throw new HttpError(404, 'not found');
}

/** DOM's CacheStorage type hides workerd's `default` cache. */
const edge = () => (caches as unknown as { default: Cache }).default;
const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
/** How late a signed-out reader may see a post approved, edited or taken down. */
const SHARED_SECONDS = 60;
/**
 * Everyone without an account or a post of their own gets the same answers, so
 * these are kept at the edge for a minute: most visits never reach the database.
 * Null for a request that must be answered afresh.
 */
export function sharedKey(request: Request): Request | null {
    // Not in tests and `astro dev`, which run outside workerd.
    if (typeof caches === 'undefined' || !('default' in caches)) return null;
    const url = new URL(request.url);
    if (request.method !== 'GET' || !/^(me|posts|writer\/[^/]+)$/.test(url.pathname.slice(COMMUNITY_API.length))) return null;
    if (/(?:^|;\s*)eh_(?:session|guest)=/.test(request.headers.get('cookie') ?? '')) return null;
    return new Request(`https://cache.elhellal.internal${url.pathname}${url.search}`);
}

export default {
    async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
        const shared = sharedKey(request);
        const kept = shared && (await edge().match(shared));
        if (kept) return new Response(kept.body, { headers: HEADERS });
        let cookies: string[] = [];
        let out: Response | object;
        let status = 200;
        try {
            out = await handle(request, env, (list) => (cookies = list));
        } catch (e) {
            if (!(e instanceof HttpError) && !(e instanceof URIError)) console.error(e);
            status = e instanceof HttpError ? e.status : e instanceof URIError ? 400 : 500;
            out = { error: e instanceof HttpError ? e.message : status === 400 ? 'bad address' : 'server error' };
        }
        if (out instanceof Response) return out;
        const headers = new Headers(HEADERS);
        for (const c of cookies) headers.append('set-cookie', c);
        const text = JSON.stringify(out);
        if (shared && status === 200 && !cookies.length) ctx?.waitUntil(edge().put(shared, new Response(text, { headers: { 'cache-control': `max-age=${SHARED_SECONDS}` } })));
        return new Response(text, { status, headers });
    },
    async scheduled(_event: ScheduledController, env: Env) {
        await cleanUp(env);
        await dropUnused(env);
    },
};
