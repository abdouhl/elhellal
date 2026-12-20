import { describe, expect, it } from 'vitest';
import { isImageUrl, PLACEHOLDER_IMAGE } from './images';
import { spreadTextCards, textCoverStyle } from './text-cover';
import { firstBodyImage } from '../../scripts/lib/substack-cover';

type C = { id: string; img?: string };
const make = (n: number, text: (i: number) => boolean): C[] =>
    Array.from({ length: n }, (_, i) => (text(i) ? { id: `t${i}` } : { id: `p${i}`, img: 'x' }));
const spread = (cards: C[]) => spreadTextCards(cards, (c) => !!c.img, (c) => c.id);
const longestRun = (cards: C[]) =>
    Math.max(...cards.map((c) => (c.img ? 'p' : 't')).join('').split('p').map((r) => r.length));

describe('spreadTextCards', () => {
    it('breaks up a block of text cards', () => {
        const cards = make(100, (i) => i < 23);
        const out = spread(cards);
        expect(longestRun(cards)).toBe(23);
        expect(longestRun(out)).toBe(1);
        expect(new Set(out)).toEqual(new Set(cards));
    });

    it('keeps the order inside each group', () => {
        const out = spread(make(50, (i) => i % 7 < 3));
        const nums = (p: string) => out.filter((c) => c.id.startsWith(p)).map((c) => Number(c.id.slice(1)));
        for (const p of ['t', 'p']) expect(nums(p)).toEqual([...nums(p)].sort((a, b) => a - b));
    });

    it('leaves lists of one kind alone', () => {
        const cards = make(5, () => true);
        expect(spread(cards)).toBe(cards);
    });
});

describe('text covers', () => {
    it('are stable, share a hue per category and vary per article', () => {
        const a = textCoverStyle('الفلسفة', 'a');
        expect(a).toBe(textCoverStyle('الفلسفة', 'a'));
        expect(a).not.toBe(textCoverStyle('الفلسفة', 'b'));
        expect(a.split(';')[0]).toBe(textCoverStyle('الفلسفة', 'b').split(';')[0]);
    });

    it('replace the old placeholder too', () => {
        expect(isImageUrl(PLACEHOLDER_IMAGE)).toBe(false);
        expect(isImageUrl('/thumbs/a.webp')).toBe(true);
    });
});

describe('firstBodyImage', () => {
    const img = (name: string) =>
        `<img class="x" src="https://substackcdn.com/image/fetch/$s_!a!,w_1456,c_limit/https%3A%2F%2Fsubstack-post-media.s3.amazonaws.com%2Fpublic%2Fimages%2F${name}">`;
    it('skips small pictures, banners and GIFs, and returns the original upload', () => {
        const html = img('a_260x208.jpeg') + img('b_735x245.jpeg') + img('c_800x600.gif') + img('d_1200x800.png');
        expect(firstBodyImage(html)).toBe('https://substack-post-media.s3.amazonaws.com/public/images/d_1200x800.png');
    });
    it('is empty without one', () => {
        expect(firstBodyImage('<p>نص</p>')).toBe('');
        expect(firstBodyImage(undefined)).toBe('');
    });
});
