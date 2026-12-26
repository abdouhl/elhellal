/** Where the community version (/new/) stands in the local build, for the admin's Publish tab and scripts/publish-site.ts. */
import fs from 'node:fs';
import path from 'node:path';
import { MAIN_HOME, NEW_HOME, shareOf, testOver } from '../../src/lib/home-test';

const ROOT = path.resolve(import.meta.dir, '../..');
const CONFIG = path.join(ROOT, 'wrangler.jsonc');
const SHARE = /("HOME_TEST_SHARE":\s*")(\d+)(?=")/;

export function newVersion() {
    const config = fs.readFileSync(CONFIG, 'utf8');
    const share = shareOf(config.match(SHARE)?.[2]);
    const page = path.join(ROOT, 'dist', testOver(share) ? MAIN_HOME : NEW_HOME, 'index.html');
    return {
        /** Percent of home page visitors the next deploy gives it to. */
        share,
        /** When dist/ got it, or null if the last build left it out. */
        builtAt: fs.existsSync(page) ? fs.statSync(page).mtimeMs : null,
    };
}

/** Why dist/ must not be deployed: visitors are being given a page it doesn't have. */
export function missingNewVersion(): string | null {
    const { share, builtAt } = newVersion();
    return share && !builtAt ? `The last build doesn't have the page ${share}% of visitors get. Build again (with COMMUNITY_DATA=1 in .env).` : null;
}

/** Sets the percentage in wrangler.jsonc: visitors get it with the next deploy. */
export function setShare(share: number) {
    const config = fs.readFileSync(CONFIG, 'utf8');
    if (!SHARE.test(config)) throw new Error('HOME_TEST_SHARE is missing from wrangler.jsonc');
    fs.writeFileSync(CONFIG, config.replace(SHARE, (_, key) => key + shareOf(share)));
}
