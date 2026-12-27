/**
 * Header pictures: a scene drawn for one article, in its writer's own art style.
 *
 * Claude writes the scene as an SVG, sees it drawn, and corrects it once (scripts/draw-scenes.ts).
 * The style is the writer's `scene` in src/data/personas.json; scripts/scenes/<slug>.jpg|webp, when
 * there is one, is a picture in that style to follow. There is no text on it: the title stands beside
 * it wherever it is shown. Without a scene the article gets the drawn title card (article-header.ts).
 */
import type { PersonalBlogPerson } from '../../src/data/personal-blogs.ts';

export const SCENE_W = 1600;
export const SCENE_H = 840;

/** The SVG as it may be drawn: no scripts, nothing loaded from anywhere. '' if it isn't one. */
export function cleanSvg(text: string): string {
    const svg = text.match(/<svg\b[\s\S]*<\/svg>/i)?.[0] ?? '';
    return svg
        .replace(/<(script|foreignObject|iframe|image|audio|video)\b[\s\S]*?(?:<\/\1\s*>|\/>)/gi, '')
        .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/@import[^;]*;?/gi, '')
        .replace(/url\(\s*(['"]?)(?!#)[^)]*\)/gi, 'none')
        .replace(/((?:xlink:)?href)\s*=\s*(["'])(?!#)[^"']*\2/gi, '');
}

export const sceneHtml = (svg: string) => `<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>*{margin:0}body{width:${SCENE_W}px;height:${SCENE_H}px;overflow:hidden;background:#101114}svg{display:block;width:${SCENE_W}px;height:${SCENE_H}px}</style>${cleanSvg(svg)}`;

export interface SceneArticle { title: string; summary: string; text: string }

export function scenePrompt(p: PersonalBlogPerson, a: SceneArticle, o: { svg: string; reference?: string; note?: string }): string {
    return [
        'Draw the header picture of an Arabic article, as one SVG file.', '',
        `Title: ${a.title}`, a.summary ? `Summary: ${a.summary}` : '', `Opening: ${a.text.replace(/\s+/g, ' ').slice(0, 900)}`, '',
        `The art style, this writer's own. Everything they publish looks like this: ${p.scene ?? 'flat vector illustration, simple solid shapes'}`,
        o.reference ? `${o.reference} is a picture in this style. Look at it first (Read). Match its technique, palette, light and level of detail, not its subject: the scene must be new.` : '',
        o.note ? `The owner of the site asks for this: ${o.note}` : '', '',
        'Find the idea first: one clear picture that tells what this article is about, with concrete things from it and one surprising twist, as a good magazine cover does. No icon in the middle of nothing, no light bulb, no brain with gears, no floating dashboard.', '',
        `Rules: viewBox="0 0 ${SCENE_W} ${SCENE_H}", filling it to every edge. Pages crop it to the middle 1440x640, so what matters is inside that. It must read at 300 px wide: one large main subject, a second plane, a background. 60-200 shapes, built with care: real proportions, objects standing on something, one light source, correct overlaps.`,
        'No title, words, numbers or logos (single Arabic letters as objects are fine). No recognisable real people; people are simple and modest. No blood, weapons or anything frightening. Plain SVG with gradients, filters, masks, patterns and <use>: no scripts, no embedded or linked images, no web fonts, no animation.', '',
        `Write only ${o.svg}, with the Write tool, coordinates worked out by hand: there is no shell. You will be shown the result to correct it. Do not read or change anything else.`,
    ].filter((l, i, all) => l !== '' || all[i - 1] !== '').join('\n');
}

export const fixPrompt = (o: { svg: string; png: string; title: string; style: string }) => [
    `${o.svg} is the header picture of an article called «${o.title}», drawn in this style: ${o.style}`,
    `Look at how it came out: ${o.png} (Read it), then read the SVG. Be a strict art director: anything misplaced, floating, cut off, overlapping wrongly, out of proportion, hard to recognise, empty or muddy? Is the main subject big and clear at a small size? Does it look like the style?`,
    'Correct what is wrong in the SVG file, with edits, or rewrite it if the composition fails. If it is already good, leave it. Keep the same rules: same viewBox, no text, no scripts, no images, no links. Touch nothing else. There is no shell and nothing to render or test with: it is drawn again when you finish.',
].join('\n');
