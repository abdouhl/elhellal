/**
 * What a reader's rich text may contain, shared by the editor
 * (src/lib/popup-editor.ts) and the Worker that stores it (workers/community/).
 * Pure code: browser, workerd and node.
 */
export const COMMUNITY_API = '/api/community/';
export const HTML_ALLOWED = new Set(['P', 'H2', 'H3', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'STRONG', 'B', 'EM', 'I', 'S', 'STRIKE', 'A', 'BR', 'HR', 'FIGURE', 'IMG']);
/** Removed with everything inside them; other unknown tags only lose the tag. */
export const HTML_DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'SVG', 'MATH', 'NOSCRIPT']);
export const HREF_WEB = /^https?:\/\/[^\s"'<>]+$/;
export const HREF_INTERNAL = /^#\/(book|person)\/[^\s"'<>]+$/;
/** An uploaded picture's address. */
export const IMAGE_URL = /^\/api\/community\/image\/([a-f0-9]{24}\.(?:png|jpg|webp|gif))$/;

const VOID = new Set(['BR', 'HR', 'IMG']);
const esc = (s: string) => s.replace(/&(?!(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attr = (raw: string, name: string) => {
    const m = raw.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
    return (m?.[1] ?? m?.[2] ?? '').replace(/&amp;/g, '&').trim();
};

/**
 * Rebuilds HTML from its allowed parts: every tag in the result is written here
 * and everything else is escaped text, so nothing a client sends gets through as
 * markup. No DOM needed (the Worker has none).
 */
export function cleanHtml(html: string): string {
    let out = '';
    let i = 0;
    const open: string[] = [];
    while (i < html.length) {
        const lt = html.indexOf('<', i);
        if (lt < 0) return finish(out + esc(html.slice(i)));
        out += esc(html.slice(i, lt));
        if (html.startsWith('<!--', lt)) {
            const end = html.indexOf('-->', lt);
            if (end < 0) return finish(out);
            i = end + 3;
            continue;
        }
        const gt = html.indexOf('>', lt);
        if (gt < 0) return finish(out + esc(html.slice(lt)));
        const inside = html.slice(lt + 1, gt);
        const m = inside.match(/^(\/?)([a-zA-Z][a-zA-Z0-9]*)(?=[\s/]|$)/);
        i = gt + 1;
        if (!m) {
            out += esc(html.slice(lt, gt + 1));
            continue;
        }
        const tag = m[2]!.toUpperCase();
        const name = tag.toLowerCase();
        if (HTML_DROP.has(tag)) {
            if (m[1]) continue;
            const rest = html.slice(i).search(new RegExp(`</${name}`, 'i'));
            if (rest < 0) return finish(out);
            const end = html.indexOf('>', i + rest);
            if (end < 0) return finish(out);
            i = end + 1;
            continue;
        }
        if (!HTML_ALLOWED.has(tag)) continue;
        if (m[1]) {
            if (!open.includes(name)) continue;
            let last;
            do out += `</${(last = open.pop()!)}>`;
            while (last !== name);
            continue;
        }
        const raw = inside.slice(m[0].length);
        if (tag === 'IMG') {
            const src = attr(raw, 'src');
            if (IMAGE_URL.test(src)) out += `<img src="${src}" alt="${esc(attr(raw, 'alt').slice(0, 300))}">`;
            continue;
        }
        if (tag === 'A') {
            const href = attr(raw, 'href');
            const web = HREF_WEB.test(href);
            out += web ? `<a href="${esc(href)}" target="_blank" rel="noopener nofollow ugc">` : HREF_INTERNAL.test(href) ? `<a href="${esc(href)}">` : '<a>';
        } else out += `<${name}>`;
        if (!VOID.has(tag)) open.push(name);
    }
    return finish(out);
    function finish(s: string) {
        return s + open.reverse().map((t) => `</${t}>`).join('');
    }
}
