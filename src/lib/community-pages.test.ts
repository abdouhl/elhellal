import { describe, expect, it } from 'vitest';
import { aroundQuote, bookBody, countQuotes, linkNames, personBody, quoteLinks, quoteSaid, saidOf, saidPage, voiceOf } from './community-pages';

const book = { slug: 'x', title: 'ك', author: 'م', summary: 'س', text: 'مقدمة <b>\n\n## أول\n\nنص **مهم**\n\n- أ\n- ب\n\n## ثان\n\n1\n\n## ثالث\n\n2\n\n## رابع\n\n3', quotes: Array.from({ length: 25 }, (_, i) => [`id${i}`, `قول ${i}`]), total: 25 };
describe('book and person pages', () => {
    it('shows the whole summary, escaped, with its contents and quotes', () => {
        const html = bookBody(book, (place) => `[ad ${place}]`);
        for (const s of ['مقدمة &lt;b&gt;', '<h2 id="s2">أول</h2>', '<strong>مهم</strong>', '<li>ب</li>', '<a href="#s5">رابع</a>', '/post/q:id24/', '[ad text1]', '[ad quotes]']) expect(html).toContain(s);
        expect(html.split('[ad ').length).toBe(3);
    });
    it('draws someone who has only quotes', () => {
        const html = personBody({ voice: true, slug: 'a', name: 'أ', quotes: [['i', 'ق']], total: 1, books: [] });
        expect(html).toContain('/post/q:i/');
        expect(html).not.toMatch(/undefined|class="lead"|<dl/);
    });
    it('links the first mention of a name, whole words only, never in a heading or inside another', () => {
        const names: Array<[string, string]> = [['يوسف زيدان', 'person/z'], ['زيدان', 'person/other'], ['«عزازيل»', 'book/a']];
        expect(linkNames('## يوسف زيدان\n\nكتب يوسف زيدان «عزازيل». يوسف زيدان', names)).toBe('## يوسف زيدان\n\nكتب [يوسف زيدان](person/z) [«عزازيل»](book/a). يوسف [زيدان](person/other)');
        expect(linkNames('ويوسف زيدانية', names)).toBe('ويوسف زيدانية');
        expect(bookBody({ ...book, text: 'كتب [يوسف](person/z)' })).toContain('<a href="/person/z/">يوسف</a>');
    });
    it('leads from a quote to the person, the book, other quotes and articles', () => {
        const who = { slug: 'z', name: 'ز', image: '', tagline: 'روائي', total: 3, quotes: [['1', 'أ'], ['2', 'ب'], ['3', 'ج']], books: [{ slug: 'a', title: 'ع', author: 'ز', cover: 'c' }], articles: [['s', 'مقالة', 'ك']] };
        const html = quoteLinks({ book: { slug: 'a', title: 'ع' } }, aroundQuote('2', who));
        for (const s of ['/person/z/', '/book/a/', '/post/q:1/', '/post/q:3/', '/articles/s/']) expect(html).toContain(`href="${s}"`);
        expect(html).not.toContain('/post/q:2/');
    });
    it('links the names on a quote to all of that person, and that book', () => {
        const q = { text: 'قول', author: 'غسان كنفاني', book: { title: 'رجال في الشمس', at: '' } };
        const html = quoteSaid(q, true, '/post/q:1/');
        for (const s of ['/person/غسان-كنفاني/quotes/', '/person/غسان-كنفاني/quotes/رجال-في-الشمس/', '/post/q:1/']) expect(decodeURIComponent(html)).toContain(`href="${s}"`);
        expect(quoteSaid(q)).not.toContain('<a');
    });
    it('shows all of someone, or one book, some at a time', () => {
        const all: Array<[string, string, number?]> = Array.from({ length: 50 }, (_, i) => (i % 2 ? [`${i}`, 'ق', 0] : [`${i}`, 'ق']));
        const who = { slug: 'a', name: 'أ', image: '', total: 50, from: [['b', 'كتاب', 25, 'sum']] };
        const page = saidPage(who, saidOf(who, all)!);
        expect(page.match(/post\/q:/g)).toHaveLength(40);
        expect(page).toContain('data-more-said="80"');
        const book = saidPage(who, saidOf(who, all, 'b')!);
        expect(book.match(/post\/q:/g)).toHaveLength(25);
        expect(book).toContain('/book/sum/');
        expect(book).not.toContain('data-more-said');
        expect(saidOf(who, all, 'nope')).toBeUndefined();
    });
    it('counts in Arabic', () => expect([1, 2, 10, 11, 100, 103].map(countQuotes)).toEqual(['اقتباس واحد', 'اقتباسان', '10 اقتباسات', '11 اقتباساً', '100 اقتباس', '103 اقتباسات']));
    it('knows where a speaker has a page', () => expect([voiceOf({ author: 'أوسكار وايلد' }), voiceOf({ author: 'x', page: 'y' })]).toEqual(['أوسكار-وايلد', 'y']));
});
