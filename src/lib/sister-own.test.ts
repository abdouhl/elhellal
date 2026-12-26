import { describe, expect, it } from 'vitest';
import { buildSisterIndex, matchNames, ownPage } from './sister-sites';

describe('links to the same thing on this site', () => {
    it('maps the sibling sites pages', () => {
        expect(['https://books.elhellal.com/x/', 'https://biographies.elhellal.com/y/', 'https://quotes.elhellal.com/z/', 'https://quotes.elhellal.com/z/12/', 'https://quiz.elhellal.com/q/'].map(ownPage))
            .toEqual(['/book/x/', '/person/y/', '/person/z/', '/post/q:12/', 'https://quiz.elhellal.com/q/']);
    });
    it('finds known speakers in titles, and little quoted ones only as keywords', () => {
        const voice = (name: string, known: boolean) => ({ name, known, meta: '', url: `https://quotes.elhellal.com/${name}/` });
        const index = buildSisterIndex({ biographies: [], books: [], quotes: [], quiz: [] } as never, [voice('أوسكار وايلد', true), voice('محمد أحمد', false)]);
        expect(matchNames(index, [], 'رسائل أوسكار وايلد إلى محمد أحمد')).toHaveLength(1);
        expect(matchNames(index, ['محمد أحمد'], 'عنوان')).toHaveLength(1);
    });
});
