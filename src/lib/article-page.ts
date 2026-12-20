/**
 * Data contract between the build (scripts/build-worker-data.ts), which
 * writes article records into static JSON shards under dist/_data/articles/,
 * and the site Worker (workers/site/), which reads one shard per request and
 * fills the article shell page (src/pages/articles/[slug].astro, rendered
 * with slug = ARTICLE_SHELL_SLUG).
 *
 * Pure code, no Node or Astro imports: it runs in both bun and workerd.
 */

import type { TemplateData } from './shell-template';
import { fnv1a } from './hash';
import { textCoverStyle } from './text-cover';
import { HERO_WIDTHS, isImageUrl, RELATED_WIDTH, resizeImage, responsiveImage } from './images';
import { minutesLabel } from './reading-time';
import { sisterTiles, type SisterLink } from './sister-sites';
import { clampDescription, clampTitle, plainText } from './seo-text';

export const ARTICLE_SHELL_SLUG = '__shell__';

/**
 * Fixed shard count: ~7 articles per shard today, ~50 (~150KB) at 100k
 * articles. Changing it re-buckets every article, which is fine — shards are
 * rebuilt from scratch on every build.
 */
export const SHARD_COUNT = 2048;

export function shardOf(slug: string): number {
    return fnv1a(slug) % SHARD_COUNT;
}

export interface ArticleRecord {
    slug: string;
    title: string;
    preview_text: string;
    original_img_url?: string;
    profile_image_url_https?: string;
    id_str: string;
    screen_name: string;
    created_at: string;
    url?: string;
    tag?: string;
    tldr?: string;
    whyThisMatters?: string;
    whoShouldRead?: string;
    metaDescription?: string;
    /** [question, answer] pairs (Article.faq) */
    faq?: Array<[string, string]>;
    /** Reading time of the original post (src/lib/reading-time.ts) */
    minutes?: number | undefined;
    // Precomputed at build time so the Worker does no Intl work or lookups:
    category: string;
    categoryTitle: string;
    /** created_at formatted as toLocaleDateString('ar', { day, month: 'long', year }) */
    dateAr: string;
    /** [keyword, tag slug] — slug is null when the tag has no page */
    keywords?: Array<[string, string | null]>;
    /**
     * [slug, title, image, screen_name, category title] of up to RELATED_COUNT
     * articles sharing the most specific tags, topped up from the same category
     */
    related: Array<[string, string, string | undefined, string | undefined, string]>;
    /** The "من عالم الهلال" strip: sibling-site pages (src/lib/sister-sites.ts) */
    sister?: SisterLink[];
    /**
     * [slug, title] of the neighbouring indexable articles of the category by
     * date, so every article has plain links pointing at it (isThinArticle).
     */
    newer?: [string, string];
    older?: [string, string];
}

export type ArticleShard = Record<string, ArticleRecord>;

/**
 * An article with no summary (tldr / whyThisMatters) is only its source's
 * excerpt: the page says noindex, and it stays out of the sitemaps, the
 * archive pages and the newer/older chain, so crawlers spend their budget on
 * pages with something of our own on them.
 */
export function isThinArticle(a: { tldr?: string | undefined; whyThisMatters?: string | undefined }): boolean {
    return !a.tldr && !a.whyThisMatters;
}

const SITE = 'https://elhellal.com';

/** The meta description: the excerpt, padded with who and where when it is too short for search results. */
function articleDescription(text: string, r: ArticleRecord): string {
    if (text.length >= 110) return clampDescription(text);
    const lead = text ? `${text.replace(/[.،\s]+$/, '')}. ` : `«${r.title}». `;
    return clampDescription(`${lead}مقالة لـ@${r.screen_name} في ${r.categoryTitle}، مع ملخصها ورابطها الأصلي على الهلال.`);
}
const DEFAULT_OG_IMAGE = `${SITE}/og-image.jpg`;

/**
 * Everything the article shell's {{tokens}} need. Mirrors the derivations in
 * [slug].astro — keep the two in sync.
 */
export function articleTemplateData(r: ArticleRecord): TemplateData {
    const canonicalUrl = `${SITE}/articles/${encodeURIComponent(r.slug)}/`;
    const tweetUrl = `https://x.com/${r.screen_name}/status/${r.id_str}`;
    const readUrl = r.url || tweetUrl;
    let sourceHost: string | null = null;
    let sourceOrigin: string | null = null;
    if (r.url) {
        try {
            const parsed = new URL(r.url);
            sourceHost = parsed.hostname.replace(/^www\./, '');
            sourceOrigin = parsed.origin;
        } catch {
            // Malformed URL: still link to it, just without host-derived labels.
        }
    }
    const isSubstack = !!sourceHost && sourceHost.endsWith('substack.com');
    // Some imported excerpts (Blogger, Tumblr) hold raw HTML; pages and meta tags get the text.
    const preview = plainText(r.preview_text);
    const metaDescription = plainText(r.metaDescription);
    const authorDisplayName = `@${r.screen_name}`;
    const authorUrl = isSubstack
        ? `https://${r.screen_name}.substack.com`
        : sourceOrigin ?? `https://x.com/${r.screen_name}`;
    const categoryHref = `/${r.category}/`;

    const encodedShareText = encodeURIComponent(
        `اكتشف "${r.title}" — مقالة رائعة وجدتها على الهلال! ${canonicalUrl}`
    );
    const encodedCanonicalUrl = encodeURIComponent(canonicalUrl);

    const whoItems = (r.whoShouldRead || '')
        .split('\n')
        .map((line) => line.replace(/^-\s*/, '').trim())
        .filter((line) => line.length > 0)
        .map((text) => ({ text }));

    const articleLd: Record<string, unknown> = {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: r.title,
        description: preview,
        mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
    };
    // The summary up front, for answer engines (Copilot, AI Overviews) quoting the page.
    if (r.tldr) articleLd.abstract = r.tldr;
    if (r.original_img_url) articleLd.image = r.original_img_url;
    if (r.created_at) articleLd.datePublished = r.created_at;
    articleLd.author = { '@type': 'Person', name: authorDisplayName, url: authorUrl };

    const breadcrumbLd = {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'الرئيسية', item: SITE },
            { '@type': 'ListItem', position: 2, name: r.categoryTitle, item: `${SITE}${categoryHref}` },
            { '@type': 'ListItem', position: 3, name: r.title },
        ],
    };

    const faqItems = (r.faq ?? []).map(([q, a]) => ({ q, a }));
    const faqLd = faqItems.length
        ? jsonForScript({
              '@context': 'https://schema.org',
              '@type': 'FAQPage',
              mainEntity: faqItems.map(({ q, a }) => ({
                  '@type': 'Question',
                  name: q,
                  acceptedAnswer: { '@type': 'Answer', text: a },
              })),
          })
        : '';

    const coverUrl = isImageUrl(r.original_img_url) ? r.original_img_url : undefined;
    const cover = coverUrl ? responsiveImage(coverUrl, HERO_WIDTHS) : undefined;

    return {
        seoTitle: clampTitle(r.title),
        seoDescription: articleDescription(metaDescription.length >= 70 ? metaDescription : preview || metaDescription, r),
        canonicalUrl,
        ogImage: r.original_img_url || DEFAULT_OG_IMAGE,
        defaultOgImage: !r.original_img_url,
        twitterCreator: r.screen_name ? `@${r.screen_name}` : '@abdou_hll',
        keywordsString: (r.keywords || []).map(([kw]) => kw).join(', '),
        articleLd: jsonForScript(articleLd),
        breadcrumbLd: jsonForScript(breadcrumbLd),
        faqLd,

        slug: r.slug,
        title: r.title,
        preview_text: preview,
        original_img_url: coverUrl,
        coverSrc: cover?.src,
        coverSrcset: cover?.srcset,
        screen_name: r.screen_name,
        created_at: r.created_at,
        dateAr: r.dateAr,
        readMinutes: r.minutes ? `${minutesLabel(r.minutes)} قراءة` : '',
        category: r.category,
        categoryHref,
        categoryTitle: r.categoryTitle,
        fallbackPath: r.category === 'all' ? '/' : categoryHref,
        authorHref: `/authors/${r.screen_name}/`,
        authorDisplayName,
        authorUrl,
        authorSubLabel: isSubstack ? 'Substack' : (sourceHost ?? 'عرض على X'),
        avatar: r.profile_image_url_https || `https://unavatar.io/twitter/${r.screen_name}`,
        readUrl,
        isSubstack,
        tag: r.tag,
        tldr: r.tldr,
        whyThisMatters: r.whyThisMatters,
        whoItems,
        faqItems,
        hasCore: !!(r.tldr || r.whyThisMatters || r.whoShouldRead || faqItems.length),
        keywords: (r.keywords || []).map(([label, tagSlug]) => ({
            label,
            href: tagSlug ? `/tags/${encodeURIComponent(tagSlug)}/` : '',
        })),
        xShareUrl: `https://x.com/intent/post?text=${encodedShareText}&url=${encodedCanonicalUrl}&via=${r.screen_name}`,
        linkedinShareUrl: `https://www.linkedin.com/sharing/share-offsite/?url=${encodedCanonicalUrl}`,
        redditShareUrl: `https://www.reddit.com/submit?url=${encodedCanonicalUrl}&title=${encodedShareText}`,
        related: r.related.map(([slug, title, image, screenName, categoryTitle]) => ({
            href: `/articles/${encodeURIComponent(slug)}/`,
            image: isImageUrl(image) ? resizeImage(image, RELATED_WIDTH) : '',
            coverStyle: textCoverStyle(categoryTitle ?? r.categoryTitle, slug),
            title,
            author: screenName ? `@${screenName}` : '',
            category: categoryTitle ?? r.categoryTitle,
        })),
        sister: sisterTiles(r.sister),
        robots: isThinArticle(r) ? 'noindex, follow' : 'index, follow',
        newerHref: r.newer ? `/articles/${encodeURIComponent(r.newer[0])}/` : '',
        newerTitle: r.newer?.[1] ?? '',
        olderHref: r.older ? `/articles/${encodeURIComponent(r.older[0])}/` : '',
        olderTitle: r.older?.[1] ?? '',
    };
}

/** JSON for an inline <script>: "<" escaped so a value can't close the tag. */
export function jsonForScript(value: unknown): string {
    return JSON.stringify(value).replace(/</g, '\\u003c');
}
