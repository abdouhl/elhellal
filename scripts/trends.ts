// Saves today's trending keywords (Google daily searches for Arab countries + keywords rising
// on Arabic Substack) into .trends/<date>.json, merging with earlier runs of the day.
// New keywords are then categorized (books, biographies, quiz…) by a headless Claude (Haiku).
// The admin panel does this itself while it runs; this is for cron / launchd:
//   bun run trends
import { readArticles } from '../src/lib/articles-store.ts';
import { categorize, snapshot } from './lib/trend-history.ts';

const day = await snapshot(readArticles().articles);
console.log(`📈 ${day.date}: ${day.google.length} Google trends, ${day.catalog.length} rising catalog keywords (run ${day.runs})`);
for (const e of day.errors) console.warn('   ⚠️ ' + e);
const filed = await categorize().catch((e) => (console.warn('   ⚠️ categorize: ' + (e?.message ?? e)), 0));
if (filed) console.log(`   🏷️ categorized ${filed} new keyword(s)`);
