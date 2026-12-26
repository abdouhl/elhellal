/**
 * Which ad network the site runs. Only one runs at a time: each brings its own
 * consent banner (Google Funding Choices / Ezoic's CMP) and they must not stack.
 *
 * To switch to Ezoic (after it approves the site): create the placeholders at
 * https://pubdash.ezoic.com/ezoicads/adpositions/placeholders, put their IDs
 * below, set AD_PROVIDER to 'ezoic', rebuild and deploy.
 *
 * Plain constants, not import.meta.env: the site Worker bundles this file too.
 */
export type AdProvider = 'adsense' | 'ezoic';

export const AD_PROVIDER = 'adsense' as AdProvider;

export const EZOIC = AD_PROVIDER === 'ezoic';

/** Ezoic placeholder IDs; 0 = not created yet, so nothing is rendered there. */
export const EZOIC_PLACEMENTS = {
    /** Banner above the listing pages */
    top: 0,
    /** Article page, after the summary */
    inArticle: 0,
    /** Article page sidebar */
    sidebar: 0,
};

/**
 * Placeholders for the ad cards in the feeds. An ID may appear only once on a
 * page, so a feed shows at most this many ad cards however far it scrolls.
 */
export const EZOIC_FEED_PLACEMENTS: number[] = [];

export const ezoicPlaceholderId = (id: number) => `ezoic-pub-ad-placeholder-${id}`;

/**
 * AdSense display unit for the community version (src/pages/tumblr.astro),
 * "elhellal new home": a unit of its own, so the home page
 * test can compare what each version earns. Empty: it shows our own sites'
 * banners instead. It has no Ezoic placeholders yet, so the same goes for Ezoic.
 */
export const COMMUNITY_AD_SLOT: string = '4155655701';
