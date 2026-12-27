import { describe, expect, it } from 'vitest';
import { hrefOf, pathOf } from './community-routes';

const back = (href: string) => pathOf(new URL(href, 'https://elhellal.com'));

describe('community addresses', () => {
    it('gives public pages an address of their own, and back', () => {
        for (const path of ['', 'books', 'people', 'book/ساق-البامبو', 'person/غسان-كنفاني', 'post/q:ab12', 'post/n1234567890', 'sayings', 'said/غسان-كنفاني', 'said/غسان-كنفاني/رجال-في-الشمس', 'post/s:مقال', 'w/@name']) expect(back(hrefOf(path))).toBe(path);
        expect(hrefOf('post/s:abc')).toBe('/articles/abc/');
        expect(hrefOf('w/abc')).toBe('/authors/abc/');
        // A reader's page is where every writer's is; the page itself tells which it is.
        expect(hrefOf('u/omar')).toBe('/authors/omar/');
        expect(back('/u/omar/')).toBe('u/omar');
        expect(hrefOf('said/a/b')).toBe('/person/a/quotes/b/');
        expect(hrefOf('post/q:ab12')).toBe('/post/q:ab12/');
    });
    it('keeps private pages behind the #', () => {
        for (const path of ['saved', 'u/me', 'manage/n1234567890/secret', 'new/photo']) {
            expect(hrefOf(path)).toBe(`/#/${path}`);
            expect(new URL(hrefOf(path), 'https://elhellal.com').pathname).toBe('/');
            expect(back(hrefOf(path))).toBe(path);
        }
    });
    it('still reads the old links, wherever they are opened', () => {
        expect(back('/new/#/book/x')).toBe('book/x');
        expect(back('/post/n1234567890/#/person/%D8%A3')).toBe('person/أ');
        expect(back('/today/')).toBeNull();
    });
});
