/**
 * The community version as the site's only home page: what everyone gets at `/`,
 * search engines included, once the admin's Publish tab says 100%. Every build
 * writes it to MAIN_HOME next to the test's copy (NEW_HOME), so the switch only
 * takes a deploy. It is the same page, minus what hides it from search engines
 * and speaks of a test, plus what the old home page says about the site.
 */
import { createHash } from 'node:crypto';
import { SHELL_HEAD, SHELL_VIEW } from '../../src/lib/community-shell';

const HEAD_KEEP = /^(description|author|og:|twitter:|.*-verification$)/;

const cut = (html: string, what: RegExp, name: string) => {
    // A search engine must never be told noindex because the markup moved.
    if (!what.test(html)) throw new Error(`main-home: ${name} not found in the new version's page`);
    return html.replace(what, '');
};

export function mainHome(fresh: string, old: string): string {
    const head = old.slice(0, old.indexOf('</head>'));
    const title = /<title>([\s\S]*?)<\/title>/.exec(head)?.[1]?.trim();
    const metas = [...head.matchAll(/<meta\s[^>]*>/g)].map((m) => m[0]).filter((m) => HEAD_KEEP.test(/(?:name|property)="([^"]+)"/.exec(m)?.[1] ?? ''));
    const links = [...head.matchAll(/<link\s[^>]*>/g)].map((m) => m[0]).filter((l) => /rel="(sitemap|alternate|apple-touch-startup-image)"/.test(l));
    // Who the site is. Not the list of articles: its links are in the page.
    const facts = [...old.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].filter((m) => ['WebSite', 'Organization'].includes(JSON.parse(m[1]!)['@type'])).map((m) => m[0]);
    if (!title || !metas.length || !facts.length) throw new Error("main-home: the old home page's title, meta tags or structured data are missing");

    let html = fresh;
    html = cut(html, /<meta name="robots"[^>]*>/, 'the robots tag');
    // Readers going on to an article should count as coming from here. Private links are safe: a referrer has no #.
    html = cut(html, /<meta name="referrer"[^>]*>/, 'the referrer tag');
    html = cut(html, /<meta name="description"[^>]*>/, 'the description');
    html = cut(html, /<title>[\s\S]*?<\/title>/, 'the title');
    html = cut(html, /<p class="notice">[\s\S]*?<\/p>/, 'the test notice');
    html = html.replace(/<html/, () => `<html data-main="${title}"`).replace('</head>', () => `<title>${title}</title>${metas.join('')}${links.join('')}${facts.join('')}</head>`);
    if (/noindex/.test(html.slice(0, html.indexOf('</head>')))) throw new Error('main-home: the page still says noindex');
    return html;
}

/** The page's lists (books, people, categories…) as a script of their own. */
const DATA = /<script type="application\/json" id="data">([\s\S]*?)<\/script>/;

/**
 * Moves the lists, more than half of the page, to a file named after its content:
 * browsers keep it for good, and every page of the community version shares it.
 * `defer` in the head: it runs before the page's own script, which reads homeData.
 */
export function splitData(html: string): { html: string; file: string; script: string; data: { books: any[]; people: any[]; voices: any[]; pages: Record<string, string> } } {
    const json = DATA.exec(html)?.[1];
    if (!json) throw new Error("main-home: the page's lists not found");
    const script = `self.homeData=JSON.parse(${JSON.stringify(json).replace(/\u2028|\u2029/g, (c) => (c === '\u2028' ? '\\u2028' : '\\u2029'))});`;
    const file = `/_astro/home-data.${createHash('md5').update(script).digest('hex').slice(0, 10)}.js`;
    return {
        html: html.replace(DATA, '').replace(/<meta charset="[^"]*"[^>]*>/i, (m) => `${m}<script defer src="${file}"></script>`),
        file,
        script,
        data: JSON.parse(json),
    };
}

/**
 * The home page as a frame for the version's other pages (workers/site/src/community.ts):
 * nothing in it about the home page itself, and marks where each page's own part goes.
 */
export function communityShell(main: string): string {
    let html = main;
    html = cut(html, /<title>[\s\S]*?<\/title>/, 'the title');
    html = cut(html, /<link[^>]*rel="canonical"[^>]*>/, 'the canonical link');
    html = html.replace(/<meta\s[^>]*(?:name|property)="(?:description|author|og:[^"]*|twitter:[^"]*)"[^>]*>/g, '').replace(/<script type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/g, '');
    const view = /<main id="view"[^>]*><\/main>/;
    if (!view.test(html)) throw new Error('main-home: the view is not empty or not there');
    html = html.replace('</head>', () => `${SHELL_HEAD}</head>`).replace(view, () => `<main id="view">${SHELL_VIEW}</main>`);
    if (/canonical|noindex/.test(html.slice(0, html.indexOf('</head>')).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ''))) throw new Error('main-home: the frame still speaks for the home page');
    return html;
}
