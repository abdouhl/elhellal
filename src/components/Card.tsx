import './Card.css';
import '../styles/text-cover.css';
import type { CSSProperties } from 'react';
import BookmarkButton from './BookmarkButton';
import { isRecentlyAdded } from '../utils/dates';
import authorNames from '../data/author-names.json';
import { CARD_SIZES, CARD_WIDTHS, isImageUrl, responsiveImage } from '../lib/images';
import { textCoverVars } from '../lib/text-cover';
import { minutesLabel } from '../lib/reading-time';
import { NATIVE_BADGE, HOUSE_LABEL } from '../lib/native';

interface CardProps {
    href: string;
    title: string;
    body: string;
    screen_name?: string | undefined;
    dateAdded?: string | undefined;
    slug?: string | undefined;
    category?: string | undefined;
    image?: string | undefined;
    /** The page's likely LCP image: loads first, at high priority */
    priority?: boolean;
    /** Above the fold on wide screens: skips lazy-loading, at normal priority */
    eager?: boolean;
    /** Shows a numbered rank badge (used by the "الأكثر قراءة" section) */
    rank?: number;
    /** Overrides the default /authors/{screen_name} link (used by personal-blog cards) */
    authorHref?: string | undefined;
    /** Overrides the default @{screen_name} label (used by personal-blog cards) */
    authorLabel?: string | undefined;
    /** Overrides the default href/slug-derived link */
    internalHref?: string | undefined;
    /** Reading time of the original post, in minutes */
    minutes?: number | undefined;
    /** Written on elhellal: shows the "مكتوب على الهلال" badge */
    native?: boolean | undefined;
    /** Written by the house team with AI help */
    ai?: boolean | undefined;
}

export default function Card({
    href,
    title,
    body,
    screen_name,
    dateAdded,
    slug,
    category,
    image,
    priority = false,
    eager = false,
    rank,
    authorHref,
    authorLabel,
    internalHref,
    minutes,
    native,
    ai,
}: CardProps) {
    //const linkUrl = internalHref || (slug ? `/articles/${slug}` : href);
    const linkUrl = internalHref || (slug ? `/articles/${encodeURIComponent(slug)}/` : href);
    const isNew = isRecentlyAdded(dateAdded, 30);
    const cover = isImageUrl(image) ? responsiveImage(image, CARD_WIDTHS) : undefined;
    const link = (
        <a
            href={linkUrl}
            aria-label={`Read article: ${title}`}
            onClick={() => {
                window.dispatchEvent(new CustomEvent('articles:save-state'));
            }}
        >
            <strong className={cover ? 'nu-c-helper-text nu-u-mt-1 nu-u-mb-1' : 'text-cover-title'}>{title}</strong>
        </a>
    );

    return (
        <li className={cover ? 'link-card' : 'link-card link-card-text'}>
            {typeof rank === 'number' && <span className="card-rank">{rank}</span>}
            {/* Without a picture the title itself is the cover (text-cover.css). */}
            <div
                className={cover ? 'card-cover' : 'card-cover text-cover'}
                style={cover ? undefined : (textCoverVars(category || '', slug || title) as CSSProperties)}
            >
                {cover ? <img
                    src={cover.src}
                    srcSet={cover.srcset}
                    sizes={cover.srcset ? CARD_SIZES : undefined}
                    alt={title}
                    loading={priority || eager ? 'eager' : 'lazy'}
                    decoding="async"
                    fetchPriority={priority ? 'high' : eager ? 'auto' : 'low'}
                    width={640}
                    height={360}
                /> : link}
                <p className="distribution">
                    {native && (
                        <span className="tag tag-native" title={ai ? HOUSE_LABEL : NATIVE_BADGE}>
                            {NATIVE_BADGE}
                        </span>
                    )}
                    {isNew && (
                        <span className="tag tag-new" title="Recently added" aria-label="New item">
                            🔥
                        </span>
                    )}
                    {category && (
                        <span className="tag">{category}</span>
                    )}
                    {minutes && (
                        <span className="tag tag-minutes" title={`${minutesLabel(minutes)} قراءة`}>
                            {minutes} د
                        </span>
                    )}
                </p>
            </div>
            {cover && link}
            {screen_name && (
                <a href={authorHref || `/authors/${encodeURIComponent(screen_name)}/`} className="card-author">
                    {authorLabel || (authorNames as Record<string, string>)[screen_name] || `@${screen_name}`}
                </a>
            )}
            {slug && (
                <div className="card-bookmark">
                    <BookmarkButton slug={slug} title={title} variant="small" />
                </div>
            )}
        </li>
    );
}