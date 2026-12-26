/**
 * The A/B test of the home page: today's site ("old") against the community
 * version ("new", src/pages/tumblr.astro). The site Worker decides on `/`; the
 * pages read the same cookie to label the visitor in Google Analytics.
 *
 * Cookie `eh_home`: "<n>", then "<n>.old" or "<n>.new" once that version has been
 * served as part of the test, then "<n>.new.left" for someone who went back.
 * They keep the label "new": leaving is a result, not a reason to be left out.
 *
 *  - n is drawn once, 0–99. With a share of 10, 0–9 get the new version, 90–99
 *    are the old side it is compared with, and the rest aren't in the test. So
 *    going from 10 to 50 only adds people: nobody measured changes sides. Above
 *    50 the old side is whoever is left: it is a rollout by then.
 *  - At 100 the test is over: `/` is MAIN_HOME for everyone, first visits, search
 *    engines and people who had gone back included, and cookies are cleared.
 *  - A first visit always gets the old version; the test starts at the next one.
 *    Search engines keep no cookies, so they only ever see the old page, without
 *    being singled out (which Google treats as cloaking).
 *
 * Pure code: browser, workerd and node.
 */
export const HOME_COOKIE = 'eh_home';
/** Where a build made with COMMUNITY_DATA=1 has the new version, whoever asks. */
export const NEW_HOME = '/new/';
/** The same page as the site's only home page (scripts/lib/main-home.ts): served at `/`, never linked. */
export const MAIN_HOME = '/_main/';
const DAYS = 180;

export type Side = 'old' | 'new';
export interface Seat {
    n: number;
    side: Side | null;
    left: boolean;
}

export function readSeat(cookies: string | null): Seat | null {
    const m = /(?:^|;\s*)eh_home=(\d{1,2})(?:\.(old|new)(\.left)?)?(?:;|$)/.exec(cookies ?? '');
    return m ? { n: Number(m[1]), side: (m[2] as Side) ?? null, left: !!m[3] } : null;
}

const value = (s: Seat) => `${s.n}${s.side ? `.${s.side}` : ''}${s.left ? '.left' : ''}`;
export const seatCookie = (s: Seat | null, secure: boolean) =>
    `${HOME_COOKIE}=${s ? value(s) : ''}; Path=/; SameSite=Lax; Max-Age=${s ? DAYS * 86_400 : 0}${secure ? '; Secure' : ''}`;

/** Percent of visitors who get the new version, 0–100. The admin's Publish tab sets it. */
export const shareOf = (v: unknown) => Math.min(100, Math.max(0, Math.floor(Number(v) || 0)));

/** 100%: the new version is the home page, and there is nothing left to test. */
export const testOver = (share: number) => share === 100;

/** What a visit to the home page gets, and the seat to remember. */
export function seatFor(was: Seat | null, share: number, draw: () => number = () => Math.floor(Math.random() * 100)): { show: Side; seat: Seat } {
    if (!was) return { show: 'old', seat: { n: draw(), side: null, left: false } };
    if (was.left) return { show: 'old', seat: was };
    const side = was.n < share ? 'new' : was.n >= Math.max(share, 100 - share) ? 'old' : null;
    return { show: side ?? 'old', seat: { n: was.n, side, left: false } };
}
