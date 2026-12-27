/** Whether the local build is the whole site, for the admin's Publish tab and scripts/publish-site.ts. */
import fs from 'node:fs';
import path from 'node:path';

const HOME = path.join(path.resolve(import.meta.dir, '../..'), 'dist/index.html');

/** When dist/ was built, or null if its home page isn't there (scripts/lib/main-home.ts marks it with data-main). */
export const builtAt = () => (fs.existsSync(HOME) && fs.readFileSync(HOME, 'utf8').slice(0, 2000).includes('data-main=') ? fs.statSync(HOME).mtimeMs : null);

/** Why dist/ must not be deployed. */
export const missingHome = () => (builtAt() ? null : 'The last build has no home page. Build again.');
