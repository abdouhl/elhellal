import { describe, expect, it } from 'vitest';
import { readSeat, seatCookie, seatFor, shareOf, type Seat } from './home-test';

const seat = (n: number, side: Seat['side'] = null, left = false): Seat => ({ n, side, left });
const all = Array.from({ length: 100 }, (_, n) => n);
const sides = (share: number) => all.map((n) => seatFor(seat(n), share).seat.side);

describe('home page test', () => {
    it('starts at the second visit, so clients without cookies only see the old page', () => {
        for (const n of all) expect(seatFor(null, 50, () => n)).toEqual({ show: 'old', seat: seat(n) });
    });
    it('gives both sides the same number of people', () => {
        for (const share of [1, 10, 50]) {
            expect(sides(share).filter((s) => s === 'new')).toHaveLength(share);
            expect(sides(share).filter((s) => s === 'old')).toHaveLength(share);
        }
        expect(sides(0).every((s) => s === null)).toBe(true);
    });
    it('moves nobody to the other side when the share grows', () => {
        const [few, many] = [sides(10), sides(50)];
        few.forEach((s, n) => s && expect(many[n]).toBe(s));
    });
    it('shows the old page to someone who left, and still counts them as new', () => {
        expect(seatFor(seat(3, 'new', true), 50)).toEqual({ show: 'old', seat: seat(3, 'new', true) });
    });
    it('round-trips its cookie and ignores anything else', () => {
        for (const s of [seat(0), seat(99, 'old'), seat(7, 'new'), seat(7, 'new', true)]) expect(readSeat(`a=1; ${seatCookie(s, true).split(';')[0]}; b=2`)).toEqual(s);
        for (const bad of [null, '', 'eh_home=', 'eh_home=123', 'eh_home=5.both', 'xeh_home=5', 'eh_home=-1']) expect(readSeat(bad)).toBeNull();
        expect(seatCookie(null, false)).toContain('Max-Age=0');
    });
    it('reads the share safely', () => {
        expect([undefined, '', 'x', '-5', '10', '10.9', '100'].map(shareOf)).toEqual([0, 0, 0, 0, 10, 10, 50]);
    });
});
