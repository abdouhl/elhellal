/** Addresses for articles written on elhellal: /articles/<slug>/, never one that is taken. */
import fs from 'node:fs';
import path from 'node:path';

/** True when /articles/<s>/ is already used: any content collection or the catalog. */
function slugTaken(root: string, s: string): boolean {
    const content = path.join(root, 'src/content');
    for (const dir of fs.readdirSync(content, { withFileTypes: true })) {
        if (dir.isDirectory() && fs.existsSync(path.join(content, dir.name, `${s}.md`))) return true;
    }
    try {
        return s in (JSON.parse(fs.readFileSync(path.join(root, 'src/data/slug-map.json'), 'utf8')) as Record<string, unknown>);
    } catch {
        return false;
    }
}

/** `slug`, or `slug-2`, `slug-3`… — the first one no article uses yet. */
export function freeSlug(root: string, slug: string): string {
    let out = slug;
    for (let i = 2; slugTaken(root, out); i++) out = `${slug}-${i}`;
    return out;
}

export function articleSlug(root: string, title: string): string {
    let slug = title
        .replace(/[ً-ٟؐ-ؚۖ-ۜ]/g, '')
        .toLowerCase()
        .trim()
        .replace(/\s+/g, '-')
        .replace(/[^\wء-ي٠-٩-]+/g, '')
        .replace(/--+/g, '-')
        .replace(/^-+|-+$/g, '');
    while (Buffer.byteLength(slug, 'utf-8') > 120) slug = slug.slice(0, -1);
    return freeSlug(root, slug.replace(/-+$/, '') || `article-${Date.now()}`);
}
