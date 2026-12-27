// @vitest-environment node
import { describe, expect, it } from 'vitest';
import file from '../data/personas.json';
import { cleanSvg, sceneHtml, scenePrompt } from '../../scripts/lib/scene';

describe('a scene', () => {
    it('keeps the drawing and drops everything that runs or loads', () => {
        const out = cleanSvg('```svg\n<svg viewBox="0 0 1600 840"><defs><linearGradient id="g"/></defs><style>@import url(https://x.example/a.css);.a{fill:url(#g)}</style><rect class="a" fill="url(#g)" onload="alert(1)"/><use href="#b"/><use href="https://x.example/#c"/><image href="https://x.example/a.png"/><script>alert(2)</script><foreignObject><p>x</p></foreignObject><rect fill="url(https://x.example/i)"/></svg>\n```');
        expect(out).toMatch(/^<svg[\s\S]*<\/svg>$/);
        expect(out).toContain('fill="url(#g)"');
        expect(out).toContain('href="#b"');
        expect(out).not.toMatch(/alert|x\.example|<image|foreignObject|script/i);
        expect(cleanSvg('no drawing')).toBe('');
        expect(sceneHtml(out)).toContain("default-src 'none'");
    });
    it('has an art style for every writer, each their own', () => {
        const all = [file.me, ...file.personas];
        expect(all.every((p) => p.scene.length > 120)).toBe(true);
        expect(new Set(all.map((p) => p.scene.slice(0, 25))).size).toBe(all.length);
        expect(scenePrompt(file.me as never, { title: 'ع', summary: '', text: 'ن' }, { svg: 'x.svg', reference: 'scripts/scenes/abderahmane.jpg' })).toContain('scripts/scenes/abderahmane.jpg');
    });
});
