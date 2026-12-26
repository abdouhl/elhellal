// @vitest-environment node
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AVATARS, avatarFor, avatarUrl, isAvatar } from './avatars';
import { NETWORKS, socialName, socialUrl } from './socials';

describe('social accounts', () => {
    it.each([
        ['x', '@omar_1', 'https://x.com/omar_1'],
        ['x', 'https://twitter.com/omar_1?s=20', 'https://x.com/omar_1'],
        ['instagram', 'www.instagram.com/omar.k/?hl=ar', 'https://www.instagram.com/omar.k'],
        ['tiktok', 'tiktok.com/@omar', 'https://www.tiktok.com/@omar'],
        ['youtube', 'https://m.youtube.com/@omar', 'https://www.youtube.com/@omar'],
        ['youtube', 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv', 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv'],
        ['facebook', 'https://www.facebook.com/profile.php?id=100012345', 'https://www.facebook.com/profile.php?id=100012345'],
        ['snapchat', 'https://www.snapchat.com/add/omar.k', 'https://www.snapchat.com/add/omar.k'],
        ['telegram', 't.me/omar_k', 'https://t.me/omar_k'],
        ['linkedin', 'https://linkedin.com/in/omar-k/', 'https://www.linkedin.com/in/omar-k'],
        ['substack', 'omar.substack.com', 'https://omar.substack.com'],
        ['substack', '@omar', 'https://substack.com/@omar'],
        ['x', '  ', ''],
    ])('%s: %s', (net, typed, url) => {
        expect(socialUrl(net, typed)).toBe(url);
        // What is stored is accepted again when the page is saved later.
        if (url) expect(socialUrl(net, url)).toBe(url);
    });
    it('refuses other sites, posts and markup', () => {
        for (const [net, bad] of [['x', 'https://evil.example/omar'], ['x', 'https://x.com.evil.example/omar'], ['x', 'https://x.com@evil.example/omar'], ['x', 'javascript:alert(1)'], ['x', 'javascript://x.com/omar'], ['x', 'https://x.com/omar/status/1'], ['x', 'x.com'], ['instagram', '"><script>'], ['instagram', '..'], ['nope', 'omar'], ['toString', 'omar'], ['x', 5]] as const)
            expect(socialUrl(net, bad) || null, String(bad)).toBeNull();
    });
    it('names them', () => {
        expect(['https://x.com/omar', 'https://www.tiktok.com/@omar', 'https://omar.substack.com', 'https://www.facebook.com/profile.php?id=100012345'].map(socialName)).toEqual(['@omar', '@omar', 'omar.substack.com', '100012345']);
        expect(Object.keys(NETWORKS)).toHaveLength(9);
    });
});
describe('ready-made avatars', () => {
    it('all exist, and an account keeps the one it was given', () => {
        for (const k of Object.keys(AVATARS)) expect(fs.existsSync(`public${avatarUrl(k)}`), k).toBe(true);
        expect(avatarFor('aB3xYz')).toBe(avatarFor('aB3xYz'));
        expect(isAvatar(avatarFor('aB3xYz'))).toBe(true);
        expect(isAvatar('/avatars/../x.svg')).toBe(false);
        expect(new Set(Array.from({ length: 200 }, (_, i) => avatarFor(`a${i}`))).size).toBe(8);
    });
});
