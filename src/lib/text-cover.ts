/**
 * Text covers: what an article without a picture shows instead of one — its
 * title set large over a dark gradient with a faint crescent
 * (src/styles/text-cover.css). The hue comes from the category, the crescent's
 * place from the article, so neighbouring cards differ.
 *
 * Pure code: used by the build, the site Worker and the browser.
 */

import { fnv1a } from './hash';

/**
 * Inline style (CSS variables) for a .text-cover element. The ranges keep the
 * crescent's lit edge inside the cover.
 */
export function textCoverVars(category: string, id: string): Record<'--tc-hue' | '--tc-x' | '--tc-y' | '--tc-turn', string> {
    const h = fnv1a(id);
    return {
        '--tc-hue': String(fnv1a(category) % 360),
        '--tc-x': `${(h % 40) - 8}%`,
        '--tc-y': `${((h >>> 8) % 45) - 30}%`,
        '--tc-turn': `${((h >>> 16) % 110) - 55}deg`,
    };
}

export function textCoverStyle(category: string, id: string): string {
    return Object.entries(textCoverVars(category, id))
        .map(([k, v]) => `${k}:${v}`)
        .join(';');
}

/**
 * Spaces the cards without a picture evenly among the ones with, keeping each
 * group's own order. `id` nudges each one a little so they don't fall into the
 * same masonry column every time.
 */
export function spreadTextCards<T>(cards: T[], hasCover: (card: T) => boolean, id: (card: T) => string): T[] {
    const text = cards.filter((c) => !hasCover(c));
    const covers = cards.filter(hasCover);
    if (text.length === 0 || covers.length === 0) return cards;
    const placed = covers.map((card, i) => ({ card, at: (i + 0.5) / covers.length }));
    text.forEach((card, i) => {
        const nudge = 0.2 + 0.6 * ((fnv1a(id(card)) % 1000) / 1000);
        placed.push({ card, at: (i + nudge) / text.length });
    });
    return placed.sort((a, b) => a.at - b.at).map((p) => p.card);
}
