#!/usr/bin/env bun
/**
 * Daily author discovery: Google Trends → Substack search → new authors, and their trending posts.
 *
 * 1. Runs scripts/discover-substack.ts (any flags given here are passed on: --geo, --pages, --days, --all).
 * 2. Merges the new publications into the Import tab's list (.substack-discovery/candidates.json),
 *    each with the posts that matched a trending keyword (up to 5, most liked first).
 * 3. Imports just those posts into the catalog (scripts/import-substack2.ts --posts), summarized
 *    and categorized by the local Ollama model like any import. The authors stay on the list, so
 *    their whole archive can be imported from the Import tab later.
 *
 * Posts that couldn't be tried (Ollama down, another import running) stay pending for the next run.
 * The admin runs this once a day while it is open; from cron:
 *   0 7 * * * cd /path/to/elhellal && bun run discover-daily
 *
 * Flags:
 *   --skip-discover   only import pending trending posts
 */

import fs from 'node:fs';
import path from 'node:path';
import { DISCOVERY_DIR, loadDaily, logTrendingAdded, mergeDiscovery, pendingTrendingPosts, recordTrendingReport, saveDaily } from './lib/substack-candidates.ts';

const DIR = import.meta.dirname;
const args = process.argv.slice(2);
const skipDiscover = args.includes('--skip-discover');
const discoverArgs = args.filter((a) => a !== '--skip-discover');

const now = () => new Date().toISOString();
const state = { ...loadDaily(), last_run: now() };
saveDaily(state);

/** Runs a bun script with its output streamed into ours. */
async function run(script: string, scriptArgs: string[]) {
    const proc = Bun.spawn([process.execPath, 'run', path.join(DIR, script), ...scriptArgs], { stdout: 'inherit', stderr: 'inherit', cwd: path.join(DIR, '..') });
    return proc.exited;
}

async function ollamaUp() {
    try {
        const res = await fetch('http://localhost:11434/api/tags', { signal: AbortSignal.timeout(3000) });
        return res.ok;
    } catch {
        return false;
    }
}

/** Another importer writing the catalog right now (ours would undo its work, or it ours). */
function otherImport(): string | null {
    const out = Bun.spawnSync(['pgrep', '-fl', 'scripts/import-(substack|external-blogs)']).stdout.toString().trim();
    return out || null;
}

let discovered = 0;
if (!skipDiscover) {
    console.log('━━ 1/2 Discover new authors ━━');
    const code = await run('discover-substack.ts', discoverArgs);
    if (code !== 0) {
        state.note = `discover-substack exited with ${code}`;
        saveDaily({ ...state, runs: [{ at: state.last_run, discovered: 0, imported: 0, note: state.note }, ...(state.runs ?? [])].slice(0, 60) });
        console.error(`❌ ${state.note}`);
        process.exit(code);
    }
    discovered = mergeDiscovery();
    console.log(`\n➕ ${discovered} new author(s) added to the import list`);
}

const pending = pendingTrendingPosts();
console.log(`\n━━ 2/2 Import trending posts (${pending.length} pending) ━━`);
let imported = 0;
let note = '';
if (!pending.length) {
    console.log('Nothing to import.');
} else if (!(await ollamaUp())) {
    note = 'Ollama is not running — trending posts left pending for the next run (authors are on the list)';
    console.log(`⚠️  ${note}`);
} else if (otherImport()) {
    note = 'Another import is running — trending posts left pending for the next run';
    console.log(`⚠️  ${note}:\n${otherImport()}`);
} else {
    fs.mkdirSync(DISCOVERY_DIR, { recursive: true });
    const reportPath = path.join(DISCOVERY_DIR, 'trending-report.json');
    fs.rmSync(reportPath, { force: true });
    const code = await run('import-substack2.ts', ['--posts', ...pending.map((p) => p.ref), '--report', reportPath]);
    let report: Record<string, string> = {};
    try {
        report = JSON.parse(fs.readFileSync(reportPath, 'utf-8'));
    } catch {}
    recordTrendingReport(report);
    const added = logTrendingAdded(report);
    imported = added.length;
    for (const a of added) console.log(`   ✅ @${a.author} — ${a.title}${a.keyword ? ` (📈 ${a.keyword})` : ''}`);
    if (code !== 0) note = `import-substack2 exited with ${code}`;
    console.log(`\n📌 ${imported} trending post(s) added to the catalog`);
    if (imported) console.log('💡 They go live with the next Publish (or run: bun run prepare-data)');
}

saveDaily({
    ...state,
    runs: [{ at: state.last_run, discovered, imported, ...(note ? { note } : {}) }, ...(state.runs ?? [])].slice(0, 60),
    ...(note ? {} : { last_ok: now() }),
    discovered,
    imported,
    pending: pendingTrendingPosts().length,
    note,
});
