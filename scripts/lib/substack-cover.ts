/**
 * The cover for a Substack post that has no cover image set: the first picture
 * in its body that would work as one. Skips what never does — small images,
 * GIFs, thin banners/dividers and tall screenshots. Substack puts each
 * upload's size in its file name (…_1200x630.jpeg), so nothing is downloaded.
 */

const MIN_WIDTH = 400;
const MIN_RATIO = 0.65;
const MAX_RATIO = 2.4;

/** The original upload behind a substackcdn.com/image/fetch/… URL. */
function originalUrl(src: string): string {
    const encoded = src.match(/^https:\/\/substackcdn\.com\/image\/fetch\/.*?\/(https?%3A.+)$/i)?.[1];
    try {
        return encoded ? decodeURIComponent(encoded) : src;
    } catch {
        return src;
    }
}

export function firstBodyImage(html: string | undefined): string {
    for (const [, src] of (html ?? '').matchAll(/<img\b[^>]*?\ssrc="([^"]+)"/g)) {
        const url = originalUrl(src!.replace(/&amp;/g, '&'));
        const size = url.match(/_(\d+)x(\d+)\.(?:jpe?g|png|webp|heic|avif)$/i);
        if (!size) continue;
        const [w, h] = [Number(size[1]), Number(size[2])];
        if (w >= MIN_WIDTH && w / h >= MIN_RATIO && w / h <= MAX_RATIO) return url;
    }
    return '';
}
