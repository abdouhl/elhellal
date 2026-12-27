/**
 * What readers publish on the community version is written in Arabic script:
 * titles, texts, names, tags. Digits, punctuation and emoji are fine, and so are
 * web addresses in their own fields; the username is the one thing in English.
 * Shared by the page (src/pages/tumblr.astro) and the Worker (workers/community/).
 */
/** A letter of any other script. ℹ is a letter to Unicode and an emoji to everyone else. */
const OTHER = /[^\P{L}\p{Script_Extensions=Arabic}ℹ]/u;
const OTHER_WORD = /[^\P{L}\p{Script_Extensions=Arabic}ℹ][^\s\p{Script=Arabic}]*/u;

/** The first word that isn't in Arabic script, or "". */
export const foreignWord = (text: string): string => (OTHER.test(text) ? OTHER_WORD.exec(text)![0].slice(0, 24) : '');

const NAMED: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** The words of cleaned HTML, with entities as the letters they show: "&#72;" is an H. */
export const htmlWords = (html: string): string =>
    html.replace(/<[^>]*>/g, '').replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z][a-z\d]*));/gi, (all, dec, hex, name) => {
        if (name) return NAMED[name.toLowerCase()] ?? all;
        const code = dec ? Number(dec) : parseInt(hex, 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });

type Any = Record<string, any>;
/** The house's own articles name things as their sources do (npm, MCP): Arabic with some Latin in it, as on /articles/. */
export function houseArticle(p: Any): boolean {
    const count = (s: string, script: RegExp) => s.match(script)?.length ?? 0;
    const arabic = (s: string) => count(s, /\p{Script=Arabic}/gu) > 2 * count(s, /\p{Script=Latin}/gu);
    return p.type === 'article' && /\p{Script=Arabic}{2}/u.test(p.title ?? '') && arabic(htmlWords(p.html ?? ''));
}
/** Everything in a post that readers see as its writer's words. Addresses and slugs are not. */
export function foreignInPost(p: Any): string {
    const e = p.entry ?? {};
    const said = [p.title, p.text, ...(p.tags ?? []), p.q?.text, p.q?.author, p.q?.who, p.q?.source, ...(p.speakers ?? []), ...(p.lines ?? []).map((l: Any) => l.t), e.title, e.author, e.genre, e.year, e.name, e.tagline, e.nationality, e.years, htmlWords(p.html ?? '')];
    for (const s of said) {
        const word = foreignWord(String(s ?? ''));
        if (word) return word;
    }
    return '';
}
