// What the local /tumblr/ preview talks to, mounted on the Astro dev server only
// (astro:server:setup never runs in a build). All of it is the code that would
// run live, on local data:
//   /community-data/*         the catalog: files from scripts/lib/community-data.ts, kept in memory
//   /_data/articles/*         the site Worker's article records (scripts/build-worker-data.ts)
//   /api/community/*          accounts, posts, pictures, review: the Worker in workers/community/, on local D1 and R2
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const CATALOG = "/community-data/";
const ARTICLES = "/_data/articles/";
const COMMUNITY = "/api/community/";
const WORKER = path.join(process.cwd(), "workers/community");

/** The Worker's local bindings: D1 and R2 in workers/community/.wrangler/, secrets in its .dev.vars. */
async function openWorker() {
    const vars = path.join(WORKER, ".dev.vars");
    // Made up here and good for nothing but this machine; the admin panel reads the same file.
    if (!fs.existsSync(vars)) fs.writeFileSync(vars, `PREVIEW=1\nSALT=${randomBytes(24).toString("hex")}\nADMIN_KEY=${randomBytes(24).toString("hex")}\n`, { mode: 0o600 });
    const config = path.join(WORKER, "wrangler.jsonc");
    const state = path.join(WORKER, ".wrangler/state");
    // Without its update check and usage reports, which on a slow network keep it open for minutes.
    await promisify(execFile)("node_modules/.bin/wrangler", ["d1", "migrations", "apply", "elhellal-community", "--local", "--config", config, "--persist-to", state], { env: { ...process.env, CI: "1", WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false" } });
    const { getPlatformProxy } = await import("wrangler");
    return getPlatformProxy({ configPath: config, persist: { path: path.join(state, "v3") } });
}

export default function communityDev() {
    return {
        name: "community-dev",
        hooks: {
            "astro:config:setup": ({ command, updateConfig }) => {
                if (command !== "dev") return;
                // The importers rewrite this file with every article, and the catalog reads it:
                // each time, the page would reload under whoever is writing in it.
                const hotUpdate = { order: "pre", handler: ({ file }) => (file.endsWith("/src/data/author-names.json") ? [] : undefined) };
                updateConfig({ vite: { plugins: [{ name: "community-dev-quiet", hotUpdate }] } });
            },
            "astro:server:setup": ({ server }) => {
                let worker;
                const community = async (req, res) => {
                    worker ??= openWorker().catch((e) => {
                        worker = undefined;
                        throw e;
                    });
                    const { env } = await worker;
                    const { default: handler } = await server.ssrLoadModule("/workers/community/src/index.ts");
                    const headers = new Headers();
                    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, String(v));
                    headers.set("CF-Connecting-IP", req.socket.remoteAddress ?? "");
                    const body = req.method === "GET" || req.method === "HEAD" ? undefined : req;
                    const out = await handler.fetch(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body, duplex: "half" }), env);
                    const cookies = out.headers.getSetCookie();
                    res.writeHead(out.status, { ...Object.fromEntries(out.headers), ...(cookies.length ? { "set-cookie": cookies } : {}) });
                    res.end(Buffer.from(await out.arrayBuffer()));
                };
                server.httpServer?.once("close", () => worker?.then((w) => w.dispose(), () => {}));
                /** Built on first use and kept until the server restarts. */
                const once = (make) => {
                    let got;
                    return () => (got ??= make().catch((e) => {
                        got = undefined;
                        throw e;
                    }));
                };
                const catalog = once(async () => (await server.ssrLoadModule("/scripts/lib/community-data.ts")).buildCommunityData());
                const sisters = once(async () => (await server.ssrLoadModule("/scripts/lib/sisters.ts")).loadSisterIndex());
                /** One file of article records: all of them take half a minute. */
                const shards = new Map();
                async function articles(n) {
                    if (!shards.has(n)) {
                        const { buildArticleShards } = await server.ssrLoadModule("/scripts/build-worker-data.ts");
                        const { loadArticles } = await server.ssrLoadModule("/src/lib/articles-data.ts");
                        const titles = Object.fromEntries(loadArticles().articles.map((c) => [c.category, c.title]));
                        shards.set(n, JSON.stringify(buildArticleShards(titles, await sisters(), n).shards[n]));
                    }
                    return shards.get(n);
                }
                /** The file's content, or undefined for a path that has none. */
                async function file(at) {
                    if (at.startsWith(CATALOG)) return (await catalog()).get(at.slice(CATALOG.length));
                    const n = at.match(/\/(\d{1,4})\.json$/)?.[1];
                    return n && articles(Number(n));
                }

                server.middlewares.use(async (req, res, next) => {
                    let at = "";
                    try {
                        at = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
                    } catch {
                        return next();
                    }
                    // Live, the site Worker answers these with the same page, already drawn.
                    if (at === "/" || /^\/((book|person|post|u)\/[^/]+|person\/[^/]+\/quotes(\/[^/]+)?|books|people|sayings)\/?$/.test(at)) {
                        req.url = "/tumblr/";
                        return next();
                    }
                    // A reader's page: a name under /authors/ that no writer of the catalog or the house has.
                    const name = at.match(/^\/authors\/([^/]+)\/?$/)?.[1];
                    if (name) {
                        const { getAuthorSlugSet } = await server.ssrLoadModule("/src/utils/authors.ts");
                        const { personalBlogs } = await server.ssrLoadModule("/src/data/personal-blogs.ts");
                        if (!getAuthorSlugSet().has(name) && !personalBlogs[name]) req.url = "/tumblr/";
                        return next();
                    }
                    const api = at.startsWith(COMMUNITY);
                    if (!api && !at.startsWith(CATALOG) && !at.startsWith(ARTICLES)) return next();
                    const send = (status, text) => {
                        res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
                        res.end(text);
                    };
                    try {
                        if (api) return await community(req, res);
                        const text = await file(at);
                        send(text === undefined ? 404 : 200, text ?? '{"error":"not found"}');
                    } catch (e) {
                        console.error("[community-dev]", e);
                        send(500, '{"error":"server error"}');
                    }
                });
            },
        },
    };
}
