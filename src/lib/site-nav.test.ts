import { describe, expect, it } from 'vitest';
import categories from '../data/catalog/categories.json';
import { byTheme, sectionOf } from './site-nav';

describe('the sections', () => {
    it('knows where a page belongs', () => {
        const where = { '/': 'home', '/health/': 'articles', '/articles/x/': 'articles', '/health/archive/2/': 'articles', '/book/x/': 'books', '/person/x/': 'people', '/person/x/quotes/b/': 'sayings', '/authors/x/': 'authors', '/about/': '', '/saved/': '' };
        for (const [path, section] of Object.entries(where)) expect(sectionOf(path)).toBe(section);
    });
    it('has every category once', () => {
        const all = categories.map((c) => ({ key: c.category }));
        const themed = byTheme(all);
        expect(themed.flatMap((t) => t.items.map((c) => c.key)).sort()).toEqual(all.map((c) => c.key).sort());
        // A new category works without a theme, but belongs in one.
        expect(themed.map((t) => t.title)).not.toContain('مواضيع أخرى');
    });
});
