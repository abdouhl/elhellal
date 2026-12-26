/** Everything elhellal has a page about besides articles, for matching articles to it (src/lib/sister-sites.ts). */
import fs from 'node:fs';
import path from 'node:path';
import { countQuotes } from '../../src/lib/community-pages';
import { buildSisterIndex, type SisterIndex, type SisterSnapshot, type Voice } from '../../src/lib/sister-sites';

export type Line = { id: string; text: string; likes?: number };
export type Speaker = { name: string; slug: string; image: string; quotes: Line[]; books: Array<{ slug: string; title: string; quotes: Line[] }> };
/** Quoted less than this, a name found in a title may well be somebody else's. */
const KNOWN = 5;

const at = (file: string) => path.join(process.cwd(), file);
export const linesOf = (who: Speaker) => [...who.quotes, ...who.books.flatMap((b) => b.quotes)];
/** Everyone on the quotes site; nobody where its repo isn't next to this one. */
export const readSpeakers = (): Speaker[] => {
    const file = at('../elhellal-quotes/src/data/quotes.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).authors : [];
};

export function loadSisterIndex(speakers = readSpeakers()): SisterIndex {
    const snapshot = JSON.parse(fs.readFileSync(at('src/data/sister-sites.json'), 'utf8')) as SisterSnapshot;
    const voices = speakers.map((who): Voice => {
        const n = linesOf(who).length;
        return { name: who.name, meta: countQuotes(n), image: who.image, url: `https://quotes.elhellal.com/${encodeURIComponent(who.slug)}/`, known: n >= KNOWN };
    });
    return buildSisterIndex(snapshot, voices);
}
