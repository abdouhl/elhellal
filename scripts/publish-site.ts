/**
 * Publishes elhellal.com, the steps you ask for in this order:
 *
 *   bun run scripts/publish-site.ts --build       build the site (dist/)
 *   bun run scripts/publish-site.ts --community   the new version's server: database migrations, then workers/community/
 *   bun run scripts/publish-site.ts --site        upload dist/, then tell the search engines (indexnow)
 *
 * The community server goes before the site, since the new page calls it. An
 * upload that breaks is tried again: wrangler skips the files that already
 * arrived. The admin's Publish tab runs this; its Stop button sends SIGINT.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncMain } from './lib/community-main';
import { missingNewVersion } from './lib/new-version';

const ROOT = path.resolve(import.meta.dir, '..');
const WRANGLER = path.join(ROOT, 'node_modules/.bin/wrangler');
const COMMUNITY = ['--config', 'workers/community/wrangler.jsonc'];
const TRIES = 5;
const RETRY_AFTER_MS = 10_000;

let child: ChildProcess | null = null;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
        // The step's whole process group, or a build would go on by itself.
        try {
            if (child?.pid) process.kill(-child.pid, signal);
        } catch {
            // already gone
        }
        console.log('Stopped.');
        process.exit(130);
    });
}

function run(cmd: string, args: string[], env: Record<string, string> = {}): Promise<number> {
    console.log(`\n━━ ${path.basename(cmd)} ${args.join(' ')}`);
    return new Promise((done) => {
        child = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'], detached: true, env: { ...process.env, ...env } });
        child.on('error', (e) => (console.error(e.message), done(1)));
        child.on('close', (code) => ((child = null), done(code ?? 1)));
    });
}

function fail(message: string): never {
    console.error(`\n❌ ${message}`);
    process.exit(1);
}

async function deploy(what: string, args: string[]) {
    for (let i = 1; i <= TRIES; i++) {
        // When the connection dies during an upload, wrangler can end with 0 and
        // nothing deployed. Only the record it writes after a deploy counts.
        const record = path.join(os.tmpdir(), `wrangler-deploy-${process.pid}-${i}.ndjson`);
        const code = await run(WRANGLER, ['deploy', ...args], { WRANGLER_OUTPUT_FILE_PATH: record });
        const deployed = fs.existsSync(record) && /"type":\s*"deploy"/.test(fs.readFileSync(record, 'utf8'));
        fs.rmSync(record, { force: true });
        if (code === 0 && deployed) return console.log(`✅ ${what} is live`);
        if (code === 0) console.log('The upload stopped before the end.');
        if (i < TRIES) {
            console.log(`Attempt ${i} of ${TRIES} failed, trying again in ${RETRY_AFTER_MS / 1000}s…`);
            await Bun.sleep(RETRY_AFTER_MS);
        }
    }
    fail(`${what} was not deployed after ${TRIES} attempts. What was live before still is.`);
}

const steps = new Set(process.argv.slice(2));
const unknown = [...steps].filter((s) => !['--build', '--community', '--site'].includes(s));
if (!steps.size || unknown.length) fail(`Say what to publish: --build, --community, --site${unknown.length ? ` (not ${unknown.join(' ')})` : ''}`);

if (steps.has('--build')) {
    // Readers' articles: a page for each approved one, and what was edited or deleted since.
    try {
        const { added, updated, removed } = await syncMain(ROOT, process.env.COMMUNITY_URL ?? '');
        for (const s of added) console.log(`New page for an approved article: /articles/${s}/`);
        for (const s of updated) console.log(`Updated from the community version: ${s}`);
        for (const s of removed) console.log(`No longer public in the community version, page removed: ${s}`);
    } catch (e) {
        console.log(`⚠️ Readers' articles were not refreshed: ${(e as Error).message}`);
    }
}
if (steps.has('--build') && (await run(process.execPath, ['run', 'build'])) !== 0) fail('The build failed. Nothing was deployed.');
if (steps.has('--site')) {
    const problem = missingNewVersion();
    if (problem) fail(`${problem} Nothing was deployed.`);
}
if (steps.has('--community')) {
    if ((await run(WRANGLER, ['d1', 'migrations', 'apply', 'elhellal-community', '--remote', ...COMMUNITY])) !== 0) fail('The database migration failed. Nothing was deployed.');
    await deploy('The community server', COMMUNITY);
}
if (steps.has('--site')) {
    await deploy('elhellal.com', []);
    // The site is live by now: search engines can hear about it next time.
    if ((await run(process.execPath, ['run', 'indexnow'])) !== 0) console.log('⚠️ The site is live, but IndexNow failed. The next deploy sends those pages.');
}
