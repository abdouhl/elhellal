import { describe, expect, it } from 'vitest';
import { offersQuizApp, QUIZ_APP_URL } from './quiz-app';

const DAY = 86_400_000;
const now = 1_800_000_000_000;

describe('the quiz app offer', () => {
    it('is only for iPhones and iPads that can run the app', () => {
        expect(offersQuizApp({ ios: true, iosVersion: 18.01, now })).toBe(true);
        expect(offersQuizApp({ ios: true, iosVersion: 17, now })).toBe(true);
        expect(offersQuizApp({ ios: true, iosVersion: 0, now })).toBe(true);
        expect(offersQuizApp({ ios: true, iosVersion: 16.06, now })).toBe(false);
        expect(offersQuizApp({ ios: false, iosVersion: 0, now })).toBe(false);
    });

    it('rests for 30 days after a tap', () => {
        expect(offersQuizApp({ ios: true, iosVersion: 18, openedAt: now - DAY, now })).toBe(false);
        expect(offersQuizApp({ ios: true, iosVersion: 18, openedAt: now - 30 * DAY, now })).toBe(true);
    });

    it('opens the listing in Arabic, in the reader\'s own store', () => {
        expect(QUIZ_APP_URL).toBe('https://apps.apple.com/app/id6835125340?l=ar');
    });
});
