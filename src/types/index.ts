{/*export interface Tool {
    title: string;
    body: string;
    tag?: string;
    url: string;
    "date-added": string;
    slug?: string;
}

export interface Category {
    category: string;
    title: string;
    content: Tool[];
}

export interface ToolsConfig {
    tools: Category[];
}

export interface MetadataEntry {
    slug: string;
    title?: string | undefined;
    description?: string | undefined;
    ogImage?: string | undefined;
    twitterHandle?: string | undefined;
    githubUrl?: string | undefined;
}

export type MetadataMap = Record<string, MetadataEntry>;

export type SlugMap = Record<string, string[]>;*/}
export interface Article {
    title: string;
    preview_text: string;
    original_img_url?: string | undefined;
    profile_image_url_https?: string;
    id_str: string;
    screen_name: string;
    created_at: string;
    slug?: string;
    url?: string;           // direct article URL (Substack, blog, etc.)

    tldr?: string;
    whyThisMatters?: string;
    whoShouldRead?: string;
    metaDescription?: string;
    /** Short Q&A shown under the summary and emitted as FAQPage JSON-LD */
    faq?: Array<{ q: string; a: string }>;
    keywords?: string[];
    /** Estimated reading time of the original post, in minutes (src/lib/reading-time.ts) */
    minutes?: number;

    // Personal-blog feed entries (src/content/{omar,layla,youssef}) link straight
    // to their full article instead of /authors/{screen_name} + /articles/{slug}.
    authorName?: string;
    authorHref?: string;
    internalHref?: string;
    /** Where the article was written (src/lib/native.ts); unset = curated link */
    origin?: import('../lib/native').Origin;
}

export interface Category {
    category: string;
    title: string;
    content: Article[];
}

export interface ArticleWithCategory extends Article {
    category: string;
}

export interface ArticlesConfig {
    articles: Category[];
}

export interface MetadataEntry {
    slug: string;
    title?: string | undefined;
    description?: string | undefined;
    ogImage?: string | undefined;
    twitterHandle?: string | undefined;
    githubUrl?: string | undefined;
}

export type MetadataMap = Record<string, MetadataEntry>;

export type SlugMap = Record<string, string[]>;
