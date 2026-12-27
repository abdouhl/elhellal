/**
 * The admin's Studio, minus the admin: what a book summary, a biography or a picture
 * card looks like as a draft file, what is wrong with one, what to ask Claude for, and
 * the post a draft becomes on the community server (workers/community/src/studio.ts).
 *
 * A draft is .drafts/studio/<writer>--<kind>--<slug>.md: flat frontmatter (FIELDS) and a
 * markdown body. Articles keep their own files in .drafts/house/ (see scripts/admin.ts),
 * and quotes need no draft: they are picked from ../elhellal-quotes, as they were said.
 */
import { createMarkdownProcessor } from '@astrojs/markdown-remark';
import type { PersonalBlogPerson } from '../../src/data/personal-blogs.ts';
import { foreignInPost } from '../../src/lib/arabic-only.ts';
import { cleanHtml } from '../../src/lib/community-html.ts';
import { frontmatter } from '../../src/lib/native-posts.ts';
import { matchKey } from '../../src/lib/sister-sites.ts';

export const KINDS = ['book', 'person', 'photo'] as const;
export type Kind = (typeof KINDS)[number];
export const IDEA_KINDS = ['article', ...KINDS, 'quote'] as const;
export const isKind = (v: unknown): v is Kind => KINDS.includes(v as Kind);

/** The frontmatter of each kind, in order. The Studio shows one box for each. */
export const FIELDS: Record<Kind, string[]> = {
    book: ['title', 'author', 'genre', 'year', 'tags'],
    person: ['name', 'tagline', 'nationality', 'years', 'tags'],
    photo: ['title', 'caption', 'source', 'url', 'tags'],
};
export const STUDIO_RE = /^([a-z][a-z0-9-]{1,30}?)--(book|person|photo)--([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;

export interface Draft { fields: Record<string, string>; body: string }
export const parseDraft = (text: string): Draft => ({ fields: frontmatter(text), body: text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim() });
export function writeDraft(d: Draft): string {
    const front = Object.entries(d.fields).filter(([k]) => /^[A-Za-z_][\w-]*$/.test(k)).map(([k, v]) => `${k}: ${JSON.stringify(String(v ?? '').replace(/\s+/g, ' ').trim())}`);
    return `---\n${front.join('\n')}\n---\n\n${d.body.replace(/\r\n?/g, '\n').trim()}\n`;
}

export const tagsOf = (v: string | undefined) => [...new Set((v ?? '').split(/[,،]/).map((t) => t.replace(/^\s*#/, '').replace(/_/g, ' ').trim()).filter(Boolean))].slice(0, 10);
export const pointsOf = (body: string) => body.split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/\*\*/g, '').trim()).filter(Boolean);
/** An address for a book or person the site doesn't have, as the page's own editor makes them. */
export const slugFor = (name: string) => name.normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}\s-]/gu, ' ').trim().replace(/[\s-]+/g, '-').slice(0, 120);

let markdown: ReturnType<typeof createMarkdownProcessor> | undefined;
/** The body as the server will keep it: only the tags a post may have. */
export async function htmlOf(md: string): Promise<string> {
    markdown ??= createMarkdownProcessor({ syntaxHighlight: false });
    return cleanHtml((await (await markdown).render(md)).code.replace(/<(\/?)h1\b/g, '<$1h2').replace(/<(\/?)h[4-6]\b/g, '<$1h3')).trim();
}

/** What the site already has, to tell a new book from another summary of one. */
export interface Shelf { books: Array<{ slug: string; title: string; author: string }>; people: Array<{ slug: string; name: string }> }
export function already(kind: Kind, f: Record<string, string>, shelf: Shelf): string | undefined {
    if (kind === 'person') return shelf.people.find((p) => matchKey(p.name) === matchKey(f.name ?? ''))?.slug;
    if (kind === 'book') return shelf.books.find((b) => matchKey(b.title) === matchKey(f.title ?? '') && matchKey(b.author) === matchKey(f.author ?? ''))?.slug;
    return undefined;
}

/** The post a draft becomes. A picture card's address is filled in once it is uploaded. */
export async function toPost(kind: Kind, d: Draft, shelf: Shelf, photo = ''): Promise<Record<string, unknown>> {
    const f = d.fields;
    const tags = tagsOf(f.tags);
    if (kind === 'photo') return { type: 'photo', photos: photo ? [photo] : [], text: f.caption ?? '', tags };
    const html = await htmlOf(d.body);
    const known = already(kind, f, shelf);
    if (known) return { type: kind, slug: known, html, tags };
    return kind === 'book'
        ? { type: kind, slug: slugFor(f.title ?? ''), html, tags, entry: { title: f.title ?? '', author: f.author ?? '', genre: f.genre ?? '', year: f.year ?? '' } }
        : { type: kind, slug: slugFor(f.name ?? ''), html, tags, entry: { name: f.name ?? '', tagline: f.tagline ?? '', nationality: f.nationality ?? '', years: f.years ?? '' } };
}

const linksIn = (body: string) => new Set([...body.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1])).size;
/** `stop`: it can't be published like this. `warn`: look at it first. */
export function lint(kind: Kind, d: Draft, shelf: Shelf): { stop: string[]; warn: string[]; words: number; links: number } {
    const f = d.fields;
    const stop: string[] = [];
    const warn: string[] = [];
    const words = d.body.split(/\s+/).filter(Boolean).length;
    const links = linksIn(d.body);
    for (const k of kind === 'book' ? ['title', 'author'] : kind === 'person' ? ['name'] : ['title', 'caption']) if (!f[k]) stop.push(`no ${k}`);
    if (!d.body) stop.push('no text');
    // Link addresses aren't words; their labels are.
    const said = { ...f, url: '', author: '', q: { author: f.author }, text: d.body.replace(/\]\([^)]*\)/g, ']'), tags: tagsOf(f.tags), entry: { name: f.name, tagline: f.tagline, nationality: f.nationality, years: f.years, author: f.author, genre: f.genre, year: f.year } };
    const foreign = foreignInPost(said) || foreignInPost({ text: `${f.caption ?? ''} ${kind === 'photo' ? (f.source ?? '') : ''}` });
    if (foreign) stop.push(`“${foreign}” is not in Arabic letters`);
    if (kind === 'photo') {
        const points = pointsOf(d.body);
        if (points.length > 6) stop.push(`${points.length} lines: 6 fit at most`);
        if (points.join('').length > 560) stop.push('too much text for one picture');
        if (!f.source || !f.url) warn.push('no source');
    } else {
        if (words < (kind === 'book' ? 350 : 300)) warn.push(`short (${words} words)`);
        if (links < 2) warn.push(`${links} source link${links === 1 ? '' : 's'}`);
        if (!/^## /m.test(d.body)) warn.push('no sections');
        const known = already(kind, f, shelf);
        if (known) warn.push(`the site already has this ${kind === 'book' ? 'book' : 'person'}: it will show there as another ${kind === 'book' ? 'summary' : 'biography'}`);
    }
    return { stop, warn, words, links };
}

// ---------- what Claude is asked ----------
export interface Trend { keyword: string; where: string; titles: string[] }
export interface Idea { id: string; kind: string; title: string; why: string; trend?: string }

const SAFE = 'Leave out war, politics, crime, disasters, celebrity news, sports results, gambling and anything not safe for ads or for young readers. A trend that is only news is not an idea.';
export function who(p: PersonalBlogPerson, me: boolean): string {
    return [
        me ? `The writer is ${p.nameAr}, a real person: the owner of elhellal.com, a medical student who likes writing and learning. This is a draft for them to rework. Never make up experiences, patients, exams, opinions or anything else about them.`
            : `The writer is ${p.nameAr} (${p.nameLatin}), an editorial voice of elhellal.com, not a real person: no first-person anecdotes presented as fact.`,
        `- Subject: ${p.tagline}`, `- About: ${p.bio}`, p.voice ? `- Voice: ${p.voice}` : '', p.topics?.length ? `- Topics: ${p.topics.join('، ')}` : '',
        ['health', 'mental-health'].includes(p.category) ? '- Health: explain, never advise. No doses, no diagnosis, no "stop/start taking". Rely on reviews, guidelines and textbooks, say what is uncertain, and point to a doctor where a reader might act on it.' : '',
    ].filter(Boolean).join('\n');
}
const ARABIC = 'Modern Standard Arabic, natural and plain. Every word in Arabic letters, names and terms too (transliterate them: «فيسبوك», «دي إن إيه»); Latin letters are allowed only inside link addresses. Digits 0-9.';

export function ideasPrompt(p: PersonalBlogPerson, me: boolean, o: { out: string; trends: Trend[]; done: string[]; count: number }): string {
    return [
        `Suggest ${o.count} things for a writer of elhellal.com to publish next.`, '', who(p, me), '',
        o.trends.length ? `Trending now (Google searches in Arab countries, and Arabic Substack):\n${o.trends.map((t) => `- ${t.keyword} (${t.where})${t.titles[0] ? `: ${t.titles.slice(0, 2).join(' / ')}` : ''}`).join('\n')}` : 'No trend fits this writer today: use their topics.',
        '', o.done.length ? `Already published or drafted (nothing close to these):\n${o.done.slice(0, 60).map((t) => `- ${t}`).join('\n')}\n` : '',
        'Kinds: article (an essay of 600-700 words), book (a summary of one real, well-known book), person (a short biography of one real person, dead or long established in public life), photo (a picture card: a title and 3-5 short sourced facts), quote (a word or a person to look quotes up by).',
        `Use at least four of the kinds. Start from a trend wherever one truly fits this writer, turned into the lasting question behind it; otherwise from their topics. ${SAFE}`, '',
        `Write only this file, ${o.out} (JSON, UTF-8), replacing it: an array of ${o.count} objects {"kind": one of article|book|person|photo|quote, "title": "in Arabic: the essay's angle, «book title» and author, the person's name, the card's title, or the word to look up", "why": "one short plain English sentence: why now, why this writer", "trend": "the trending keyword it comes from, copied exactly, or an empty string"}.`,
        'Titles in Arabic letters only, plain and short as a person would say them: no number at the start, no "hook: question?". No web search is needed. Touch nothing else.',
    ].join('\n');
}

export function makePrompt(p: PersonalBlogPerson, me: boolean, kind: Kind, o: { dir: string; topic: string; count: number; trends: Trend[]; have: string[]; done: string[]; idea?: string }): string {
    const n = o.count;
    const what = { book: n > 1 ? `summaries of ${n} different books` : 'the summary of one book', person: n > 1 ? `short biographies of ${n} different people` : 'the short biography of one person', photo: n > 1 ? `the texts of ${n} picture cards` : 'the text of one picture card' }[kind];
    const body = {
        book: [
            'The body: 500-800 words. What the book asks and answers, then its main ideas in `## ` sections, then who it suits and what it leaves out or gets criticised for. In your own words throughout: at most one quoted sentence, under 15 words, marked as a quote. Do not retell a novel\'s ending.',
            'Base it on what you can verify: the publisher\'s page, reviews, interviews with the author, academic articles. If the book does not exist or you cannot find enough about it, write nothing and say so.',
        ],
        person: [
            'The body: 450-700 words in `## ` sections: beginnings, the work that made them known, what remains of it. Every date and claim checked in at least two sources. Neutral: no praise that isn\'t sourced, nothing private, nothing disputed stated as fact.',
            'Only a real person who died, or who has long been known for their public work. If you cannot verify who they are, write nothing and say so.',
        ],
        photo: [
            'The body: 3-5 lines, each starting with "- ", each one complete fact of at most 95 characters. The title: at most 45 characters, plain, no colon. The caption: two sentences that add something the card does not say.',
            'Every fact comes from one named source you opened: its Arabic name in `source`, its address in `url`.',
        ],
    }[kind];
    const example = { title: 'العنوان', author: 'المؤلف', genre: 'علم نفس', year: '2011', name: 'الاسم', tagline: 'طبيب وكاتب', nationality: 'مصري', years: '1928 - 2021', caption: 'جملتان', source: 'اسم المصدر', url: 'https://…', tags: 'ثلاثة, أو, أربعة' } as Record<string, string>;
    return [
        `Write ${what} in Arabic for elhellal.com, to be reviewed before it is published.`, '', who(p, me), '',
        o.topic ? `${kind === 'photo' ? 'Subject' : kind === 'book' ? 'Book (or subject to pick one for)' : 'Person (or subject to pick one for)'}: ${o.topic}${o.idea ? `\nThe idea: ${o.idea}` : ''}`
            : `Choose ${n > 1 ? 'them' : 'it'} yourself, to fit this writer${o.trends.length ? `. Trending now, if one truly leads there:\n${o.trends.map((t) => `- ${t.keyword}`).join('\n')}` : '.'}`,
        SAFE,
        o.have.length && !o.topic ? `\nThe site already has these, choose others: ${o.have.join('، ')}` : '',
        o.done.length ? `\nThis writer already did: ${o.done.slice(0, 40).join('، ')}` : '',
        '', 'How:', `1. Research with WebSearch and WebFetch. Never invent a fact, a number, a quote or an address.`, ...body.map((b, i) => `${i + 2}. ${b}`),
        ...(kind === 'photo' ? [] : ['4. Link the sources in the text, 3-6 of them, as markdown links on Arabic words. Only pages you opened. No lists of links, no H1, no images, no HTML.']),
        `5. Language: ${ARABIC}`,
        `6. Save ${n > 1 ? 'each one' : 'it'} as ${o.dir}/${p.slug}--${kind}--<short-english-slug>.md, starting with exactly these lines:`,
        '---', ...FIELDS[kind].map((k) => `${k}: "${example[k]}"`), '---',
        `Write nothing else. End with one line per file: its path and ${kind === 'person' ? 'name' : 'title'}.`,
    ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
}

/** What Claude wrote as ideas, without what isn't one. */
export function readIdeas(json: string): Idea[] {
    let list: unknown;
    try { list = JSON.parse(json); } catch { return []; }
    return (Array.isArray(list) ? list : []).flatMap((x: any, i) => {
        const text = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
        const title = text(x?.title, 200);
        return title && IDEA_KINDS.includes(x.kind) ? [{ id: text(x.id, 40) || `i${i}`, kind: x.kind as string, title, why: text(x.why, 300), ...(text(x.trend, 80) ? { trend: text(x.trend, 80) } : {}) }] : [];
    }).slice(0, 30);
}

/** "46% of code: what does it mean?": the shapes that give a machine away. */
export const machineTitle = (t: string) => /^\s*(?:[\d٠-٩]|أكثر من [\d٠-٩]|أقل من [\d٠-٩]|من [\d٠-٩])/.test(t) || (/[:：]/.test(t) && /؟\s*$/.test(t)) || t.length > 75;

// ---------- quotes ----------
export interface SaidLine { id: string; text: string; who: string; source?: string; likes: number }
/** The most liked quotes with all the words of `q`, in the text or the name; those too long for a card last. */
export function findQuotes(all: Array<SaidLine & { key: string }>, q: string, max = 40): SaidLine[] {
    // "ال" is dropped, so «الذاكرة» also finds «ذاكرة».
    const words = matchKey(q).split(/\s+/).map((w) => w.replace(/^ال(?=.{2})/, '')).filter((w) => w.length > 1);
    if (!words.length) return [];
    // A short word has to be whole («طب» isn't «طبع»); a longer one may go on.
    const tests = words.map((w) => new RegExp(`(?:^| )[وف]?(?:[بلك]?ال|لل|[بلك])?${w}${w.length < 4 ? '(?: |$)' : ''}`));
    return all.filter((l) => tests.every((t) => t.test(l.key))).sort((a, b) => Number(a.text.length > 400) - Number(b.text.length > 400) || b.likes - a.likes).slice(0, max).map(({ key: _, ...l }) => l);
}
