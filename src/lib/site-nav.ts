/**
 * The site's sections: one menu, one footer and the same paths on every page
 * (src/layouts/Layout.astro and the community version, src/pages/tumblr.astro).
 *
 *   الرئيسية /
 *   ├ المقالات        /articles/   groups → /<category>/ → /articles/<slug>/
 *   ├ ملخصات الكتب    /books/      → /book/<slug>/
 *   ├ الاقتباسات      /sayings/    → /person/<slug>/quotes/ → …/<book>/
 *   ├ السير           /people/     → /person/<slug>/
 *   └ الكتّاب         /authors/    → /authors/<name>/   Substack writers, the house's and readers alike
 */
export interface Section { href: string; label: string; key: string }
export const SECTIONS: Section[] = [
    { key: 'home', href: '/', label: 'الرئيسية' },
    { key: 'articles', href: '/articles/', label: 'المقالات' },
    { key: 'books', href: '/books/', label: 'ملخصات الكتب' },
    { key: 'sayings', href: '/sayings/', label: 'الاقتباسات' },
    { key: 'people', href: '/people/', label: 'السير' },
    { key: 'authors', href: '/authors/', label: 'الكتّاب' },
    { key: 'quiz', href: 'https://quiz.elhellal.com/', label: 'اختبر معلوماتك' },
];

const OWN = new Set(['about', 'privacy', 'terms', 'cookies', 'saved', 'me', 'write', 'editor', 'app', 'notifications', 'offline', 'open', 'share', '404', 'quiz']);
/** The section a page belongs to; '' for one that is about the site or the reader. */
export function sectionOf(pathname: string): string {
    const [first = '', , third] = pathname.split('/').filter(Boolean);
    if (!first) return 'home';
    if (first === 'book' || first === 'books') return 'books';
    if (first === 'sayings' || (first === 'person' && third === 'quotes')) return 'sayings';
    if (first === 'person' || first === 'people') return 'people';
    if (first === 'authors' || first === 'u') return 'authors';
    if (first === 'post') return '';
    return OWN.has(first) ? '' : 'articles';
}

/** Categories by theme: the first level under المقالات. One in none of these goes last. */
const THEMES: Array<[title: string, keys: string]> = [
    ['النفس والحياة', 'psychology self-development mental-health relationships parenting productivity travel general'],
    ['الفكر والمجتمع', 'philosophy culture history sociology politics law media biography communication social-media'],
    ['الأدب والفنون', 'literature writing language reviews art cinema music design humor'],
    ['الدين', 'quran islamic-fiqh religion'],
    ['المال والأعمال', 'business economics investing entrepreneurship marketing management'],
    ['التقنية والعلوم', 'technology ai programming cybersecurity data-science science space biology environment'],
    ['الصحة والتعليم', 'health nutrition food sports education'],
];
export function byTheme<T extends { key: string }>(categories: T[]): Array<{ title: string; items: T[] }> {
    const themed = THEMES.map(([title, keys]) => ({ title, items: keys.split(' ').flatMap((k) => categories.find((c) => c.key === k) ?? []) }));
    const placed = new Set(themed.flatMap((t) => t.items));
    return [...themed, { title: 'مواضيع أخرى', items: categories.filter((c) => !placed.has(c)) }].filter((t) => t.items.length);
}

export const FOOTER: Array<{ title: string; links: Array<[href: string, label: string]> }> = [
    { title: 'اقرأ', links: SECTIONS.slice(1, 6).map((s) => [s.href, s.label]) },
    { title: 'اكتشف', links: [['/today/', 'ورد اليوم'], ['/random/', 'مقال عشوائي'], ['/tags/', 'الوسوم'], ['/archive/', 'الأرشيف'], ['https://quiz.elhellal.com/', 'اختبر معلوماتك']] },
    { title: 'لك', links: [['/me/', 'قراءاتي'], ['/saved/', 'المحفوظات'], ['/notifications/', 'الإشعارات'], ['/write/', 'اكتب مقالاً'], ['/editor/', 'المحرر']] },
    { title: 'عن الهلال', links: [['/about/', 'من نحن'], ['/privacy/', 'الخصوصية'], ['/terms/', 'الشروط'], ['/cookies/', 'ملفات الارتباط'], ['/rss.xml', 'RSS']] },
];
