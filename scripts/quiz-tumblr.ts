#!/usr/bin/env bun
/**
 * Tumblr scheduler for the quiz blogs (one blog per language)
 * -----------------------------------------------------------
 * Queues a daily mix on a language's blog. The posts are made to be voted on, answered or reblogged
 * on Tumblr itself, with one quiet link to quiz.elhellal.com:
 *
 *   poll     a bank question as a real Tumblr poll, the answer behind the link
 *   picture  a flag or landmark photo + a poll of what it is (photos carry their credit)
 *   year     "guess the year": people answer in the replies
 *   fact     a complete fact from lib/quiz-tumblr-facts.ts
 *   daily    the day's ten-question challenge, teased with one of its questions
 *
 *   bun run quiz-tumblr --lang en --day                 the next day with free slots
 *   bun run quiz-tumblr --lang en --next 7              the next 7 days with free slots
 *   bun run quiz-tumblr --lang en --pick b12,fact:venus-day   only these posts, in this order, on as many days as they need
 *   bun run quiz-tumblr --lang en --list                everything that can still be posted, as JSON (for the admin)
 *   bun run quiz-tumblr --lang en --date 2026-12-20 --next 3
 * Options: --polls 2 --pictures 1 --years 1 --facts 1 --dailies 1 (per day), --from 12:00 --to 23:00
 *   (in the language's own time zone), --dry-run (print the plan), --json (the plan with post contents, for the admin)
 *
 * The order is fixed per blog, so a preview shows exactly what will be queued. What was posted is kept in
 * .tumblr/quiz-<lang>.json. Uses the Tumblr login of the admin panel (Social → Tumblr): a login can post to
 * every blog of its account. Polls are not in Tumblr's API docs; the block below was checked against the live API.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dayNumber, type Category, type Question } from '../../elhellal-quiz/src/game/engine.ts';
import { engines } from '../../elhellal-quiz/src/game/engines.ts';
import { SITE, answerText, hubUrl, qPath } from '../../elhellal-quiz/src/game/seo.ts';
import { TUMBLR_DIR, TumblrError, createPost, imageUrlBlock, linkText, text } from './lib/tumblr.ts';
import { NICHE, QUIZ_BLOGS } from './lib/quiz-tumblr-blogs.ts';
import { FACTS } from './lib/quiz-tumblr-facts.ts';

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string) => (flag(n) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);
const fail = (msg: string): never => {
    console.error(msg);
    process.exit(1);
};

const lang = (opt('lang') ?? 'en') as keyof typeof engines;
const cfg = QUIZ_BLOGS[lang] ?? fail(`No Tumblr blog for "${lang}" yet: add it to scripts/lib/quiz-tumblr-blogs.ts`);
const engine = engines[lang];

const KINDS = ['poll', 'picture', 'year', 'fact', 'daily'] as const;
type Kind = (typeof KINDS)[number];
const OPTION: Record<Kind, string> = { poll: 'polls', picture: 'pictures', year: 'years', fact: 'facts', daily: 'dailies' };
const perDay = Object.fromEntries(
    KINDS.map((k) => {
        const v = opt(OPTION[k]);
        if (v !== undefined && !/^([0-9]|1[0-2])$/.test(v)) fail(`--${OPTION[k]} must be 0-12`);
        return [k, v === undefined ? cfg.perDay[k] : Number(v)];
    }),
) as Record<Kind, number>;
if (perDay.daily > 1) fail('--dailies is 0 or 1: there is one challenge a day');

// ── slots, in the blog's time zone ─────────────────────────────────────
const from = opt('from') ?? cfg.from;
const to = opt('to') ?? cfg.to;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
if (!TIME.test(from) || !TIME.test(to) || from >= to) fail('--from / --to must be HH:MM with from < to');
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const pad = (n: number) => String(n).padStart(2, '0');

/** Wall-clock time in the blog's zone → a Date. */
function zoned(day: string, time: string): Date {
    const wanted = Date.parse(`${day}T${time}:00Z`);
    const offset = (ms: number) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: cfg!.timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(ms).map((x) => [x.type, x.value]));
        return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - ms;
    };
    const guess = wanted - offset(wanted);
    return new Date(wanted - offset(guess)); // second pass settles days when the clocks change
}
const zoneDay = (ms: number) => new Intl.DateTimeFormat('en-CA', { timeZone: cfg.timeZone }).format(ms);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// The challenge leads the day; the rest is spread so the same kind never runs back to back.
const order: Kind[] = [];
const left = { ...perDay };
if (left.daily) { order.push('daily'); left.daily--; }
while (KINDS.some((k) => left[k] > 0)) {
    const next = KINDS.filter((k) => left[k] > 0).sort((a, b) => left[b] - left[a]);
    const pick = next.find((k) => k !== order.at(-1)) ?? next[0]!;
    order.push(pick);
    left[pick]--;
}
if (!order.length) fail('Nothing to post: every count is 0');
const times = order.map((_, i) => {
    const m = order.length === 1 ? Math.round((mins(from) + mins(to)) / 2) : Math.round(mins(from) + ((mins(to) - mins(from)) * i) / (order.length - 1));
    return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
});

interface State { items: Record<string, { at: string; post: string; kind: Kind }>; slots: Record<string, string> }
const STATE_FILE = join(TUMBLR_DIR, `quiz-${lang}.json`);
const state: State = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : { items: {}, slots: {} };
function save() {
    mkdirSync(TUMBLR_DIR, { recursive: true });
    writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state, null, 2));
    renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
}

const soon = Date.now() + 10 * 60_000;
/** A day's open slots: future, and only as many of each kind as the day still lacks (it may have been filled with other settings). */
function slotsOf(day: string) {
    const queued: Partial<Record<Kind, number>> = {};
    for (const [key, item] of Object.entries(state.slots)) {
        const kind = key.startsWith(`${day}T`) ? state.items[item]?.kind : undefined;
        if (kind) queued[kind] = (queued[kind] ?? 0) + 1;
    }
    return order
        .map((kind, i) => ({ key: `${day}T${times[i]}`, day, kind, at: zoned(day, times[i]!) }))
        .filter((s) => {
            if (queued[s.kind]) return queued[s.kind]!--, false;
            return s.at.getTime() > soon && !state.slots[s.key];
        });
}
const date = opt('date');
if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('--date must be YYYY-MM-DD');
const n = flag('next') ? Number(opt('next')) : 1;
if (!Number.isInteger(n) || n < 1 || n > 60) fail('--next must be 1-60');
const first = date ?? zoneDay(Date.now());
const picks = flag('pick') ? [...new Set((opt('pick') ?? '').split(',').filter(Boolean))] : null;
if (picks && !picks.length) fail('--pick needs at least one post');

// ── posts ──────────────────────────────────────────────────────────────
/** Same order on every run, so the preview is what gets queued. */
function shuffled<T>(list: T[], seed: string): T[] {
    return list.map((v) => [Bun.hash(seed + JSON.stringify(v)), v] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, v]) => v);
}
const link = (path: string, kind: Kind) => `${SITE}${path}?utm_source=tumblr&utm_medium=social&utm_campaign=quiz-${lang}&utm_content=${kind}`;
const tags = (list: string[]) => [...new Set(list.map((t) => t.replace(/[,#]/g, ' ').trim().toLowerCase()).filter(Boolean))].slice(0, 12);

function poll(question: string, options: string[]) {
    return {
        type: 'poll',
        client_id: crypto.randomUUID(),
        question,
        answers: options.map((answer_text) => ({ client_id: crypto.randomUUID(), answer_text })),
        settings: { multiple_choice: false, close_status: 'closed-after', expire_after: 7 * 86_400, source: 'tumblr' },
    };
}

interface Post { key: string; kind: Kind; cat?: string; label: string; answer?: string; content: any[]; tags: string[]; source_url?: string; /** tried first; the site's own small picture stands in */ bigImage?: string }

const byCat = new Map<Category, string[]>();
for (const [id, c] of engine.allQuestionIds()) byCat.set(c, [...(byCat.get(c) ?? []), id]);
/** Ids are shared by every language, so one English pattern screens them all. */
function isGlobal(id: string) {
    const q = engines.en.questionById(id);
    return !!q && !NICHE.test(`${q.text} ${answerText('en', q)}`);
}
const fresh = (c: Category) => shuffled((byCat.get(c) ?? []).filter((id) => !state.items[id]), lang).map((id) => engine.questionById(id)!).filter((q) => cfg.regional || isGlobal(q.id)).map((q) => ({ ...q, text: cfg.quotes(q.text) }));
/** One from each list in turn, so subjects alternate. */
const interleave = <T>(lists: T[][]) => Array.from({ length: Math.max(0, ...lists.map((l) => l.length)) }, (_, i) => lists.flatMap((l) => (i < l.length ? [l[i]!] : []))).flat();

const pickCta = (q: Question, list: string[]) => list[Number(Bun.hash(q.id) % BigInt(list.length))]!;

const polls = (): Post[] =>
    interleave((['sci', 'geo', 'hist', 'lit', 'gen'] as Category[]).map(fresh))
        .filter((q) => q.options.length === 4 && !q.image && q.text.length <= 140 && q.options.every((o) => o.length <= 80))
        .map((q) => ({
            key: q.id, kind: 'poll', cat: q.category, label: q.text, answer: answerText(lang, q),
            content: [poll(q.text, q.options), linkText(pickCta(q, cfg.text.answer), link(qPath(lang, q.id), 'poll'))],
            tags: tags([...cfg.tags.poll, ...(cfg.tags[q.category] ?? [])]),
        }));

const pictures = (): Post[] =>
    interleave([fresh('flag'), fresh('place')]).map((q) => {
        const file = q.creditUrl ? /\/wiki\/File:(.+)$/.exec(q.creditUrl)?.[1] : undefined;
        const bigImage = q.category === 'flag' ? `https://flagcdn.com/w1280/${q.image!.split('/').pop()}` : file && `https://commons.wikimedia.org/wiki/Special:FilePath/${file}?width=1280`;
        return {
            key: q.id, kind: 'picture', cat: q.category, label: q.text, answer: answerText(lang, q), bigImage,
            content: [
                imageUrlBlock(`${SITE}${q.image}`, q.category === 'flag' ? cfg.text.altFlag : cfg.text.altPlace),
                poll(q.text, q.options),
                linkText(pickCta(q, cfg.text.answer), link(qPath(lang, q.id), 'picture')),
                ...(q.credit ? [linkText(`${cfg.text.photo}: ${q.credit}`, q.creditUrl!, false)] : []),
            ],
            // A photo's source is the photographer's page, not ours.
            source_url: q.creditUrl || undefined,
            tags: tags([...cfg.tags.picture, ...(cfg.tags[q.category] ?? [])]),
        };
    });

const years = (): Post[] =>
    fresh('year').map((q) => ({
        key: q.id, kind: 'year', label: q.text, answer: answerText(lang, q),
        content: [text(cfg.text.yearTitle, 'heading1'), text(q.text, 'quirky'), text(cfg.text.yearAsk), linkText(cfg.text.yearLink, link(qPath(lang, q.id), 'year'))],
        tags: tags([...cfg.tags.year, ...(cfg.tags.hist ?? [])]),
    }));

const facts = (): Post[] =>
    (FACTS[lang] ?? []).filter(([id]) => !state.items[`fact:${id}`]).map(([id, cat, headline, body, extra]) => ({
        key: `fact:${id}`, kind: 'fact', cat, label: headline,
        content: [text(headline, 'heading1'), text(body), linkText(cfg.text.factLink[cat], link(hubUrl(lang, cat), 'fact'), false)],
        tags: tags([...extra, ...cfg.tags.fact, ...(cfg.tags[cat] ?? [])]),
    }));

/** Hellal's daily cards (elhellal-quiz/public/tumblr/, in rotation). Tumblr fetches them from the live site, so they must be deployed first. */
const dailyCard = (day: string) => `${SITE}/tumblr/${lang}-daily-${(dayNumber(day) % 4) + 1}.jpg`;
if (perDay.daily > 0 && !flag('list')) {
    const live = await fetch(dailyCard(first), { method: 'HEAD' }).then((r) => r.ok && !!r.headers.get('content-type')?.startsWith('image/')).catch(() => false);
    // The site's plain share image used to stand in here: it is the old style and has no Hangul or Cyrillic glyphs.
    if (!live) fail(`${dailyCard(first)} is not on the site yet: render the cards (scripts/assets/quiz-tumblr/art.swift), Build & deploy the quiz, then queue again (or use --dailies 0).`);
}

function daily(day: string): Post | undefined {
    if (state.items[`daily:${day}`]) return undefined;
    const q = engine.dailyIds(day).map((id) => engine.questionById(id)!).find((x) => !x.image && !x.claim && x.options.length === 4 && (cfg!.regional || isGlobal(x.id)));
    return {
        key: `daily:${day}`, kind: 'daily', label: `${cfg!.text.dailyTitle} #${dayNumber(day)}`,
        content: [
            imageUrlBlock(dailyCard(day), cfg!.text.dailyTitle),
            text(`${cfg!.text.dailyTitle} #${dayNumber(day)}`, 'heading1'),
            text(cfg!.text.dailyBody),
            ...(q ? [text(`${cfg!.text.dailyTeaser} ${cfg!.quotes(q.text)}`)] : []),
            linkText(cfg!.text.dailyLink, link(`${lang === 'ar' ? '' : `/${lang}`}/daily/`, 'daily')),
        ],
        tags: tags([...cfg!.tags.daily]),
    };
}

const pools: Record<Exclude<Kind, 'daily'>, Post[]> = { poll: polls(), picture: pictures(), year: years(), fact: facts() };
/** Far enough to get past everything already queued. */
const HORIZON = 366;

if (flag('list')) {
    const days = Array.from({ length: 60 }, (_, i) => addDays(first, i)).filter((d) => slotsOf(d).some((s) => s.kind === 'daily'));
    const all = [...Object.values(pools).flat(), ...days.flatMap((d) => { const p = daily(d); return p ? [{ ...p, label: `${p.label} · ${d}` }] : []; })];
    const slim = all.map(({ key, kind, cat, label, answer, content }) => ({
        key, kind, cat, label, answer,
        options: content.find((b) => b.type === 'poll')?.answers.map((a: any) => a.answer_text),
        image: kind === 'picture' ? content.find((b) => b.type === 'image')?.media[0].url : undefined,
        body: kind === 'fact' ? content[1].text : undefined,
    }));
    await Bun.write(Bun.stdout, JSON.stringify({ posts: slim }));
    process.exit(0);
}

type Slot = ReturnType<typeof slotsOf>[number];
const plan: { slot: Slot; post: Post }[] = [];
let short = 0;
if (picks) {
    // Only what was picked, each in the next free slot of its kind. A challenge belongs to its own day.
    const byKey = new Map(Object.values(pools).flat().map((p) => [p.key, p]));
    const wanted: Record<Kind, Post[]> = { poll: [], picture: [], year: [], fact: [], daily: [] };
    for (const key of picks) {
        const day = /^daily:(\d{4}-\d{2}-\d{2})$/.exec(key)?.[1];
        const post = day ? daily(day) : byKey.get(key);
        if (!post) fail(`${key} can't be posted: it is already queued, or it doesn't exist`);
        else wanted[post.kind].push(post);
    }
    for (const k of KINDS) if (wanted[k].length && !perDay[k]) fail(`You picked ${wanted[k].length} "${k}" but its number per day is 0`);
    for (let i = 0; i < HORIZON && KINDS.some((k) => wanted[k].length); i++) {
        for (const slot of slotsOf(addDays(first, i))) {
            const at = slot.kind === 'daily' ? wanted.daily.findIndex((p) => p.key === `daily:${slot.day}`) : 0;
            const post = at < 0 ? undefined : wanted[slot.kind].splice(at, 1)[0];
            if (post) plan.push({ slot, post });
        }
    }
    const lost = KINDS.flatMap((k) => wanted[k]);
    if (lost.length) fail(`No free slot for: ${lost.map((p) => p.label).join(', ')}`);
} else {
    // The next n days with room. A slot whose pool has run out doesn't make a day count as free.
    for (let i = 0, days = 0; i < HORIZON && days < n; i++) {
        const open = slotsOf(addDays(first, i));
        const before = plan.length;
        for (const slot of open) {
            const post = slot.kind === 'daily' ? daily(slot.day) : pools[slot.kind].shift();
            if (post) plan.push({ slot, post });
        }
        if (plan.length === before) continue;
        short += open.length - (plan.length - before);
        days++;
    }
    if (!plan.length) fail('Nothing left to post, or no free slots');
}
const queuedKeys = new Set(plan.map(({ post }) => post.key));

if (flag('json')) {
    console.log(JSON.stringify({ blog: cfg.blog, timeZone: cfg.timeZone, empty: short, left: Object.fromEntries(Object.entries(pools).map(([k, v]) => [k, v.filter((p) => !queuedKeys.has(p.key)).length])), posts: plan.map(({ slot, post }) => ({ at: slot.at.getTime(), local: slot.key.replace('T', ' '), ...post })) }));
    process.exit(0);
}
for (const { slot, post } of plan) console.log(`${slot.key.replace('T', ' ')}  ${post.kind.padEnd(8)} ${post.label.slice(0, 90)}`);
console.log(`\n${plan.length} posts for ${cfg.blog}.tumblr.com (times in ${cfg.timeZone})${short ? ` — ${short} slot(s) left empty, that pool ran out` : ''}`);
if (flag('dry-run')) {
    console.log('--dry-run: nothing posted.');
    process.exit(0);
}

// ── queue ──────────────────────────────────────────────────────────────
let done = 0;
let failed = 0;
for (const { slot, post } of plan) {
    const send = (content: any[]) => createPost(cfg.blog, { content, tags: post.tags, state: 'queue', publish_on: slot.at.toISOString(), source_url: post.source_url });
    try {
        let id: string;
        if (post.bigImage) {
            const big = post.content.map((b) => (b.type === 'image' ? { ...b, media: [{ url: post.bigImage }] } : b));
            id = await send(big).catch((e) => {
                if (e instanceof TumblrError && (e.isRateLimit || e.status === 401 || e.status >= 500)) throw e;
                console.warn(`  large picture refused (${(e as Error).message}), using the site's`);
                return send(post.content);
            });
        } else id = await send(post.content);
        state.items[post.key] = { at: slot.at.toISOString(), post: id, kind: post.kind };
        state.slots[slot.key] = post.key;
        save();
        console.log(`✓ ${slot.key.replace('T', ' ')} ${post.kind} (${++done}/${plan.length})`);
    } catch (e) {
        if (e instanceof TumblrError && (e.isRateLimit || e.status === 401)) fail(`\n✗ Stopped after ${done} posts: ${e.message}\nRun the same command again later: it picks up where it stopped.`);
        failed++;
        console.error(`✗ ${slot.key.replace('T', ' ')} ${post.kind}: ${(e as Error).message}`);
    }
    await Bun.sleep(1200);
}
console.log(`\ndone: ${done} of ${plan.length} queued on https://www.tumblr.com/blog/${cfg.blog}/queue`);
if (failed) process.exit(1);
