/**
 * Addresses of the community version's pages (src/pages/tumblr.astro). Inside
 * it a page is a short path like "book/<slug>"; this turns one into the address
 * people and search engines see, and back.
 *
 *   book/<slug>, person/<slug>, post/<id>   /<same>/   drawn by the site Worker (workers/site/src/community.ts)
 *   said/<person>[/<book>]                              /person/<person>/quotes/[<book>/]   everything they said, or from one book
 *   u/<handle>                                          /authors/<handle>/   readers who write here have a page like every other writer
 *   books, people, sayings                                  /<same>/
 *   post/s:<slug>, w/<writer>                           /articles/<slug>/, /authors/<writer>/   the site's own pages
 *   anything else (saved, u/me, manage/<id>/<key>)      <home>#/<path>   private: what follows a # is never sent to a server
 *
 * Every page once lived behind "#/", so those links still open.
 */
export const COMMUNITY_PAGE = /^\/(?:(book|person|post|u)\/([^/]+)|(books|people|sayings)|person\/([^/]+)\/quotes(?:\/([^/]+))?)\/?$/;
const HOMES = new Set(['/', '/new/', '/_main/', '/tumblr/', '/tumblr']);

const decode = (s: string) => {
    try {
        return decodeURIComponent(s);
    } catch {
        return s;
    }
};
/** ":" is allowed in a path, and "q:<id>" reads better than "q%3A<id>". */
const encode = (s: string) => encodeURIComponent(s).replace(/%3A/gi, ':');

export function hrefOf(path: string, home = '/'): string {
    const cut = path.indexOf('/');
    const name = cut < 0 ? path : path.slice(0, cut);
    const arg = cut < 0 ? '' : path.slice(cut + 1);
    if (!path) return home;
    if (name === 'post' && arg.startsWith('s:')) return `/articles/${encode(arg.slice(2))}/`;
    if (name === 'said' && arg) {
        const [who, ...book] = arg.split('/');
        return `/person/${encode(who!)}/quotes/${book.length ? `${encode(book.join('/'))}/` : ''}`;
    }
    if ((name === 'w' && arg) || (name === 'u' && arg && arg !== 'me')) return `/authors/${encode(arg)}/`;
    if (['books', 'people', 'sayings'].includes(path) || (arg && ['book', 'person', 'post'].includes(name))) return `/${name}/${arg ? `${encode(arg)}/` : ''}`;
    return `${home}#/${path}`;
}

/** The page an address opens inside the community version; null for one that isn't its own. */
export function pathOf(url: { pathname: string; hash: string }): string | null {
    if (url.hash.startsWith('#/')) return decode(url.hash.slice(2));
    if (HOMES.has(url.pathname)) return '';
    const [, name, arg, list, who, book] = url.pathname.match(COMMUNITY_PAGE) ?? [];
    if (name) return `${name}/${decode(arg!)}`;
    if (list) return list;
    if (who) return `said/${decode(who)}${book ? `/${decode(book)}` : ''}`;
    const [, at, key] = url.pathname.match(/^\/(articles|authors)\/([^/]+)\/?$/) ?? [];
    return at ? `${at === 'articles' ? 'post/s:' : 'w/'}${decode(key!)}` : null;
}
