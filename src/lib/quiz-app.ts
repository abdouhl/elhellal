/**
 * The quiz's iPhone and iPad app. On those devices the install cards (home feed,
 * end of articles) offer it instead of "add to home screen"; see
 * updateInstallOffers in src/scripts/pwa-install.ts.
 */

/** No country in the address: the App Store opens the reader's own. `l=ar` asks for the Arabic listing. */
export const QUIZ_APP_URL = 'https://apps.apple.com/app/id6835125340?l=ar';

export const QUIZ_APP = {
    name: 'مسابقة الهلال',
    title: 'كم تعرف حقًا؟ العب مسابقة الهلال',
    text: 'آلاف الأسئلة في الثقافة العامة والأعلام والألغاز، وتحدٍّ جديد كل يوم. مجاني على iPhone وiPad.',
    button: 'حمّل من App Store',
    icon: '/quiz-app-icon.webp',
};

/** The iOS version the app needs. */
const MIN_IOS = 17;
/** After a tap the cards go back to the site's own offer for a while: the reader likely has the app. */
const REST_DAYS = 30;

/** Whether to offer the app. `iosVersion` is 0 where the browser hides it (iPad asking for desktop sites). */
export function offersQuizApp({ ios, iosVersion, openedAt, now }: { ios: boolean; iosVersion: number; openedAt?: number; now: number }): boolean {
    if (!ios || (iosVersion > 0 && iosVersion < MIN_IOS)) return false;
    return !openedAt || now - openedAt >= REST_DAYS * 86_400_000;
}
