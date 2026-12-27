# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is an Arabic Substack articles directory built with Astro, deployed to Cloudflare. The site collects and curates the best Arabic articles from Substack, organized by category. It's forked from xarticl.es and uses Bun as the JavaScript runtime.

**Key Technologies:**
- Astro 5 (static site generator with Cloudflare adapter)
- React 19 (for interactive components)
- Bun (package manager and runtime)
- TypeScript
- Vitest (testing framework)
- Cloudflare Pages (deployment target)

## Development Commands

### Setup
```bash
bun install          # Install dependencies
```

### Development Server
```bash
bun run dev          # Runs prepare-data then starts Astro dev server
bun run start        # Alternative: just starts Astro dev server
```

### Build & Preview
```bash
bun run build        # Runs prepare-data then builds for production
bun run preview      # Preview production build locally
```

### Data Management
```bash
bun run prepare-data      # Full data pipeline (slugs → split → slug-map → metadata → llms.txt)
bun run add-slugs         # Generate slugs and sort articles alphabetically
bun run check-data        # Validate data integrity before commits
bun run update-metadata   # Update article metadata
bun run admin             # Local admin panel (localhost:4322): Roadmap (the platform plan as a to-do list in scripts/admin/roadmap.json: status per task, add/edit/delete, progress per stage); Trending (a daily log of trending keywords — Google daily searches for SA/EG/AE/MA/DZ/IQ + catalog keywords rising on Arabic Substack — saved to gitignored `.trends/<date>.json` by `scripts/lib/trend-history.ts` on admin start and every 3h while it runs, or `bun run trends` from cron; each keyword categorized — books/biographies/quotes/quiz/articles/medicine/sports/news/entertainment/other — by headless `claude -p` Haiku, cached in `.trends/categories.json`, dropdown overrides win; matches to existing books/biographies/quotes pages linked (also the sibling repos' local data, so pages written but not deployed count); books/biographies keywords with no page can be bulk-picked and run through `/famous-book` / `/write-biography` headless (also shown in Sites → Books/Biographies; trending people who aren't quote authors get `"quotes": false` entries); day picker, category chips, country filter, new/repeat badges, copy list); remove/edit/move articles, block authors, generate/remove Pinterest pins on R2, run discovery into an import list (`scripts/discover-daily.ts`, also automatic once a day while the admin runs, or `bun run discover-daily` from cron: discover-substack → `scripts/lib/substack-candidates.ts` list → only each new author's trending-keyword posts imported via `import-substack2.ts --posts` with Ollama summaries; the author stays listed until a full `--only` import, which scans the whole archive; the Trending tab's "Daily discovery" card shows its status, recent runs, live log and every article it added, from `.substack-discovery/daily.json` and `trending-added.json`) and the Substack/external-blog importers; Health (check-data issues per article, fixable in place), Publish (commit data paths or everything + git push to GitHub, then build & deploy with a live log: `scripts/publish-site.ts`, which retries broken uploads and refuses a build without its home page (`patches/wrangler@4.67.0.patch` splits uploads into ~1.5 MB requests, or a slow connection never finishes one; make it again when wrangler is updated); "Publish everything" also migrates and deploys `workers/community`), Social (x/linkedin schedulers, TikTok generators) and Stats (weekly volume, sources, top/stale authors, most-read); App & push (installed-app counts from workers/push's D1: installs, active today/7d/30d, platforms, notification subscribers by browser, day-by-day events; queue a notification to everyone, a category, app-only/browser-only or one push service; reading-habit counts and links suggested through the app's share target); each sibling site has its own sidebar entry (Sites group; `[`/`]` cycle them, the URL hash keeps your place) — ../elhellal-quotes, -books, -biographies, -quiz (edit quotes / book & biography entries / quiz bank rows, run their scripts, make quiz YouTube batches (one long video + one Short per day of a date range → one folder + upload-prompt.txt for Claude in Chrome), build + deploy, commit their data, read/clear quiz player reports and per-question success rates (hardest/easiest/most answered) from D1; quiz **Daily sets** card compares the live bank (quiz.elhellal.com/app/ar.json) with the local one and adds/moves the next BANK_Vn / DAILY_Vn gate in ../elhellal-quiz/src/game/engine.ts in one click (engine.ts is committed with the quiz data); quiz Deploy / Build & deploy first run ../elhellal-quiz/scripts/check-daily.ts and stop if a daily set on or before today would change; an AI card runs each repo's Claude Code skills — book summaries, biographies, quiz questions, quiz translations, a new quiz language — headless via `scripts/lib/claude-run.ts` with a live log, or in Terminal); the quiz section has sub-tabs: Overview (stat tiles, questions per category, translation coverage, iOS app card for ../elhellal-quiz-ios: version, bundled-content freshness, Sync app content / Regenerate kind strings / Open in Xcode), Languages (languages ranked by estimated iPhone owners with Website / iOS app / App Store text status; Add/Complete runs the quiz repo's add-language skill for the chosen targets with the iOS repo attached; App Store text from ../elhellal-quiz-ios/AppStore/locales/<lang>.json with limits and copy buttons, "Improve with Claude"), Questions (filters: missing per language, possible duplicates, reported, newest first; + New question appends via scripts/quiz-data.mjs), Players (answers by language and by question type, reports, hardest/easiest), Daily sets, YouTube, Topic packs, Journey (the iOS app's path per language, ../elhellal-quiz-ios/journey/<lang>.json: add/edit/reorder/hide chapters and units, their questions from the bank or written for the path, chapters suggested by Claude (journey/ideas/<lang>.json) and written as whole-chapter drafts via /journey-chapter, unit and puzzle drafts via /journey-unit, each accepted question by question, publish to the site's public/app/journey), AI and ../abderahmane (list/edit/deploy blog articles, commit src/content, build, push main = deploy); Leads manages the abderahmane blog's /functional-food-leads queue (scrape, skip, add by URL, "Write" opens an interactive Claude Code session in Terminal for one or many leads, edit/delete the resulting articles, deploy one article = commit that file + push main, Copy for X, Publish to X via the skill, record X links)
```

### Testing
```bash
bun run test              # Run tests in watch mode
bun run test:run          # Run tests once
```

## Architecture & Data Flow

### Source of Truth
**`src/data/catalog/`** is the single source of truth for all articles, split so no file outgrows GitHub's 100MB limit:
- `catalog/categories.json` — `[{ category, title }]` in display order
- `catalog/<category>/<YYYY-MM>.json` — that category's articles by `created_at` month, sorted by title (`undated.json` for the rest)

Always go through `readArticles()` / `writeArticles()` in `src/lib/articles-store.ts` (the old single-file `{ articles: Category[] }` shape); `loadArticles()` in `src/lib/articles-data.ts` is the cached build-time version for pages. Never `import` the data as JSON — Vite would bundle it and run the build out of memory.

**NEVER edit** files in `src/data/articles/*.json` or `src/data/article-metadata/*.json` - these are auto-generated during the build process.

### Build Pipeline (prepare-data)

The build process derives per-category and per-article files from the catalog:

1. **`add-slugs.ts`** - Generates URL slugs from titles and sorts articles alphabetically within categories
2. **`split-data.ts`** - Writes one file per category into `src/data/articles/`
3. **`generate-slug-map.ts`** - Creates `slug-map.json` mapping slugs to their categories
4. **`generate-article-metadata.ts`** - Creates individual metadata files in `src/data/article-metadata/` for optimal page loads
5. **`generate-llms.ts`** - Generates `public/llms.txt` for LLM indexing

This architecture optimizes bundle size by loading only the required data per page instead of the entire dataset.

After `astro build`, **`scripts/build-worker-data.ts`** writes the data the site Worker (`workers/site/`) renders pages from, so they don't have to be prerendered (100k+ articles would blow Cloudflare's file limits):
- `/articles/<slug>/`, `/tags/<slug>/`, `/authors/<name>/` are filled into Astro-built *shell* pages (rendered once with `{{tokens}}`, see `src/lib/shell-template.ts`) from hashed JSON shards in `dist/_data/` (`articles/`, `listings/`, `feeds/`). Data contracts: `src/lib/article-page.ts`, `src/lib/listing-page.ts`.
- Personal-blog posts and writers stay prerendered; the Worker hands names it has no data for back to the static assets.
- Cross-links to the sibling sites: `bun run build` first runs `scripts/fetch-sister-sites.ts`, snapshotting their `app-feed.json`s into `src/data/sister-sites.json` (committed; kept when offline). `src/lib/sister-sites.ts` matches article keywords/titles to biographies and books for the "من عالم الهلال" strip on article and tag pages, and the build writes `dist/sister-links.json` (sibling page → articles naming it), which the books and biographies sites read at build for their "مقالات على الهلال" section.

### Data Types (src/types/index.ts)

```typescript
interface Article {
    title: string;
    preview_text: string;
    original_img_url?: string;
    profile_image_url_https?: string;
    id_str: string;           // Article/post ID
    screen_name: string;      // Author username
    created_at: string;       // YYYY-MM-DD format
    slug?: string;            // Auto-generated URL-safe identifier
    tldr?: string;
    whyThisMatters?: string;
    whoShouldRead?: string;
}

interface Category {
    category: string;         // URL-safe category identifier
    title: string;           // Display title
    content: Article[];
}
```

### Page Routes

- **`/`** - Homepage (index.astro)
- **`/[category]`** - Category listing page
- **`/articles/[slug]`**, **`/tags/[tag]`**, **`/authors/[author]`** - Article, tag and author pages (rendered by the site Worker from shells; see above)
- **`/saved`** - Bookmarked articles (client-side)
- **`/today`**, **`/me`**, **`/random`**, **`/share`** - The reading habit, all client-side from `src/lib/reading.ts` (localStorage): today's five articles dealt from `dist/_data/push-digest.json`, the reader's streak/stats/achievements/follows, a random article from `dist/_data/random.json`, and the app's share target (suggestions go to the push Worker). `src/scripts/reading.ts` records reads on article pages and drives the streak chip, follow buttons, home rows and app badge
- **`/write`** - Readers write an article (textarea + markdown preview, draft in localStorage) → `POST /api/push/submit` (push Worker; honeypot, time-on-page, 3/day per hashed IP, Turnstile when `TURNSTILE_SECRET` / `PUBLIC_TURNSTILE_SITEKEY` are set) → D1 `submissions` → admin **Submissions** tab edits/approves into `src/content/community/<slug>.md` (frontmatter `author`, `authorUrl?`, `category`) → next Publish. Community posts render on `/articles/<slug>/` with a reader note, appear in their category's feed, and their links get `rel="nofollow ugc"` (`src/lib/rehype-ugc-links.mjs`)
- **`/editor/`** - Private writing desk (X Articles-style composer + StackEdit-style local workspace, no markdown pane, no publishing): many drafts in localStorage (`elhellal:notebook` index + `elhellal:notebook:<id>` sanitized HTML), floating format bar, "+" insert menu, local images shrunk to JPEG data URLs, import .md/.txt/.html, export Markdown/HTML. Shares markdown conversion with `/write/` via `src/lib/editor-md.ts`
- **House personas** (AI-assisted editorial writers) - defined in `src/data/personas.json` (loaded by `src/data/personal-blogs.ts`; caps + personas). The first four have their own collections `src/content/<slug>/`; newer ones share `src/content/house/` (`persona:` frontmatter); `src/utils/personPosts.ts` reads either. Admin **Studio** tab (below): create/edit personas, Generate (headless `scripts/lib/claude-run.ts`, following the `elhellal-author` skill's house style) writes drafts to `.drafts/house/<persona>--<slug>.md` (gitignored), each with a header image drawn by `scripts/lib/article-header.ts` (title + persona name/accent, 1600×840 webp, "Redraw header" after title edits), Review lints them, Approve writes the post and moves the header to `public/thumbs/<slug>.webp` as its `thumb:`. Its trends (`scripts/lib/trends.ts`): catalog keywords rising on Arabic Substack (distinct writers, last 14 days vs the 90 before) and Google's daily search RSS for SA/EG/AE/MA/DZ/IQ, each matched to a persona → "Write" generates on it (the prompt screens out news, war, politics, celebrities; evergreen only); rising niches no persona covers → "Suggest" has Claude design personas into `.drafts/persona-suggestions.json` → "Review & create" (weekly caps count approved posts of the last 7 days) → next Publish. Their pages carry the AI-assisted label (`src/lib/native.ts`)
- **Studio** (admin; `scripts/admin/studio.js` + the Studio section of `scripts/admin.ts` + `scripts/lib/studio.ts`, tests `src/lib/studio.test.ts`): one place to make articles, book summaries, biographies, quotes and picture cards for every persona **and for the owner** (`me` in `personas.json`: their topics, `also` = more categories whose trends they get, header design; posts on their reader account `abderahmane`). Trends that fit a writer show as chips; "Get ideas" has headless Claude write `.drafts/ideas/<slug>.json`. Drafts are `.drafts/studio/<writer>--<book|person|photo>--<slug>.md` (articles stay in `.drafts/house/`). Quotes come word for word from `../elhellal-quotes`. Publishing: everything is posted at once, persona articles too (weekly caps; Latin names allowed in them, `houseArticle`), which are also written to `src/content/<collection>/` with the post's `communityId`, so the next site publish gives them `/articles/<slug>/` and the post's address leads there; taken down in the Community tab, the file goes back to the drafts. It is all sent to the community server through its `admin/page`, `admin/upload/<handle>` and `admin/publish` (`workers/community/src/studio.ts`; only house accounts `house-<slug>` and `OWN_HANDLES` in its `wrangler.jsonc`), marked `ai: true` → "بمساعدة الذكاء الاصطناعي" on the site. Arabic letters only (`foreignInPost`), checked before sending. A book or person the site already has gets another summary on its page, otherwise a new `entry`.
- **Article headers** - an illustrated scene about the article, without text, in the writer's own art style (`scene` in `personas.json`; a reference picture in `scripts/scenes/<slug>.jpg|webp`). `scripts/draw-scenes.ts` + `scripts/lib/scene.ts`: headless Claude writes an SVG, sees it drawn, corrects it once (about 5 minutes); runs by itself after the Studio writes an article (`<draft>.svg` + `.webp`), "Draw another picture" takes a wish. Until it is drawn the draft has a title card (`article-header.ts`)
- **Writers' emblems** - each writer's `style` + `accent` (`scripts/lib/persona-art.ts`, 26 designs) draws their picture cards, those title cards, and `public/personas/<slug>.webp` / `<slug>-face.webp` (banner and face; missing ones are drawn when the admin starts, and again when the design changes)
- **Testing the admin** - `bun scripts/admin.ts --port 4422 --quiet` with `COMMUNITY_URL=http://localhost:<dev port>/api/community` and the `ADMIN_KEY` of `workers/community/.dev.vars`: nothing runs by itself, posts go to the local copy, and the real `src/content/community/` pages are left alone. Tabs: `TABS` in `scripts/admin/index.html`, starting at **Today** (what waits: readers' posts, reports, drafts, changed files)
- **`/`** - The home page is `src/pages/tumblr.astro`; the build moves it to `/` with the title, meta tags and structured data of `src/pages/index.astro` (`scripts/lib/main-home.ts`). `/new/` (its address while it was tried) redirects to `/`. The home page before it is only in git: tag `backup/old-home-2026-12-26`. A build needs `../elhellal-books`, `../elhellal-biographies` and `../elhellal-quotes` next to this repo and fails without them, so a build from GitHub alone (Cloudflare's Git integration) can't publish an incomplete site: publish from the admin. It sends GA4 `post_open`, `post_send`, `login`; its ads use their own AdSense unit, `COMMUNITY_AD_SLOT` in `src/lib/ads.ts` (empty = no ads)
- **Hierarchy** - `src/lib/site-nav.ts` holds the sections (المقالات `/articles/`, ملخصات الكتب `/books/`, الاقتباسات `/sayings/`, السير `/people/`, الكتّاب `/authors/`), which one a page belongs to, the categories' themes (a new category goes in one) and the footer (`src/components/SiteFooter.astro`); `Layout.astro` and `tumblr.astro` both draw their menus from it. Breadcrumbs: الرئيسية › المقالات › category › article. `/articles/` lists every category by theme. Every writer is at `/authors/<name>/`: catalog and house writers, then readers with an account (the site Worker asks the community server for a name the catalog doesn't have; `/u/<handle>/` redirects there; the admin refuses a profile whose handle is a catalog writer's)
- **The community version** - The home page and its other pages (feed, composers, profiles, accounts); `astro dev` shows it at `/` and `/tumblr/`. Articles, quotes and search are static files (`/community-data/`: chunks + word, category, writer and tag indexes) written by `scripts/lib/community-data.ts` and read by `src/lib/community-catalog.ts`. Accounts, posts and pictures come from the Worker in `workers/community/` (D1 + R2, live since 2026-12-25). Accounts without a picture show a ready-made one (`src/lib/avatars.ts`, `public/avatars/`); profile social buttons are normalised to the network's own address by `src/lib/socials.ts`, in the page and the Worker. The install button, card and banner are the site's own (`src/scripts/pwa-install.ts`); on iPhone and iPad (iOS 17+) the cards offer the quiz's App Store app instead (`src/lib/quiz-app.ts`), and go back to the site for 30 days after a tap. `astro dev` serves both from local data (`scripts/lib/community-dev.mjs`; restart it to pick up new catalog articles). Articles written on elhellal (`src/content/`) are in the catalog too, with their full text and the AI-assisted label. Readers' reports land in the Community tab under **Reported**. Every approved article gets its own `/articles/<slug>/` page by itself, live with the next publish; the tab can keep one off or change its category (`src/data/community-main.json`) (`scripts/lib/community-main.ts` → `src/content/community/<slug>.md` with `communityId`; never edit those by hand: decisions in the tab and every publish rewrite them from the live server, and delete the ones no longer public). Nothing readers send is shown before it is approved in the admin **Community** tab (admin talks to `localhost:4321` unless `COMMUNITY_URL` + `COMMUNITY_ADMIN_KEY` are set). Tests: `bunx vitest run workers/community`
- **`/book/<slug>`**, **`/person/<slug>`**, **`/person/<slug>/quotes/[<book>/]`** (all someone said, or from one book: where the names on a quote's card lead), **`/books`**, **`/people`**, **`/sayings`** (quotes), **`/post/<id>`** - The community version's pages, each at its own address (`src/lib/community-routes.ts`; private ones such as saved posts and manage links stay behind `/#/`, and old `#/…` links still open). The site Worker (`workers/site/src/community.ts`) puts title, description and content into the home page's frame (`.worker-build/community-*.html`, made by `scripts/lib/main-home.ts`) and caches them at the edge; the page's script then takes over, with the same markup (`src/lib/community-pages.ts`). Books and people are there in full (summary, biography, up to 200 of their quotes, the author's summarised books), read at build from the sibling repos by `scripts/lib/community-data.ts`; everyone quoted on the quotes site has a `/person/` page, with or without a biography, and all ~60k quotes are in the feed and search. They all link to each other: a quote's page to who said it, the book's summary, more of their quotes and articles; books and people to articles naming them (`matchNames` in `src/lib/sister-sites.ts`; a one-word book title counts only when the article names its author too), similar ones, and the names in their text (`linkNames`); articles' "من عالم الهلال" strip points to these pages, not the sibling sites (`ownPage`). `scripts/lib/sisters.ts` adds everyone quoted to the matching. While the sibling sites still show the same pages, ours name theirs as canonical (`fullPage` / `quotePage`), so they aren't in the sitemap. `AMAZON_TAG` in `community-pages.ts` turns the books' Amazon links into affiliate ones; short reader posts are noindex. The lists of books and people are a hashed file (`/_astro/home-data.*.js`), not in the HTML. Signed-out reads of `/api/community/` are cached for a minute, so an approval can take that long to show (reader pages: five more). Deploy `workers/community` before the site
- **`/about`**, **`/privacy`**, **`/terms`**, **`/cookies`** - Static pages

## Adding a New Article

1. Add it to `src/data/catalog/<category>/<YYYY-MM>.json` (the month of its `created_at`; create the file if needed) — or, from a script, `readArticles()`, push into the category's `content`, `writeArticles()`
2. Article format:
   ```json
   {
     "id_str": "2026146182675013854",
     "title": "Your Article Title",
     "preview_text": "Brief description of the article content...",
     "original_img_url": "https://img.xarticl.es/original_img_url/image.jpg",
     "screen_name": "TwitterHandle",
     "created_at": "2026-02-24"
   }
   ```
3. Run `bun run add-slugs` to auto-generate slug and sort alphabetically
4. Run `bun run check-data` to validate before committing
5. Articles must be in alphabetical order within each file
6. Optional `minutes`: reading time of the original post (the importers set it; `bun run backfill-reading-time` fills older Substack articles)

**Note:** Slugs are auto-generated from titles. You can manually override by adding a `slug` field.

## Data Validation

Before submitting PRs, always run:
```bash
bun run check-data
```

This validates:
- URL presence and validity
- Protocol (http/https) presence
- JSON structure integrity, and each article being in its `created_at` month's file
- Alphabetical order within each catalog file
- Slug uniqueness

## Component Architecture

React components live in `src/components/` and handle:
- **Card.tsx** - Article card display
- **CardsContainer.tsx** - Grid layout with search/filter
- **CategoryNav.tsx** - Category navigation
- **BookmarkButton.tsx** - Client-side bookmarking
- **Dashboard.tsx** - Main article dashboard

Components use corresponding `.css` files for styling (not CSS modules).

## Deployment

The site deploys to Cloudflare Pages using the Cloudflare adapter. Configuration in:
- **astro.config.mjs** - Astro + Cloudflare adapter setup
- **wrangler.jsonc** - Cloudflare Workers configuration

The build outputs to `dist/` with the worker file at `dist/_worker.js/index.js`.

## NPM Package Export

This project is also published as an npm package, exposing the article data:

```javascript
import articles from 'elhellal';              // All articles
import metadata from 'elhellal/metadata';     // Metadata map
import slugMap from 'elhellal/slug-map';      // Slug-to-category mapping
```

Individual category and article metadata files are also accessible via package exports.

## Important Notes

- Use Bun commands (`bun run`) not npm/pnpm
- Always run `prepare-data` before building or development to ensure generated files are current
- The `prepare-data` script is automatically run by `dev` and `build` commands
- Cover images (mostly substackcdn.com) are always rendered through `src/lib/images.ts`, which resizes them (`resizeImage`/`responsiveImage`); never put a raw `original_img_url` in an `<img>`
- Articles without a cover show a text cover instead of a placeholder picture (`src/lib/text-cover.ts`, `src/styles/text-cover.css`); "اكتشف" spaces them out (`spreadTextCards`). Importers fall back to the post's first usable body image (`scripts/lib/substack-cover.ts`); `bun run backfill-covers [-- --deep]` does it for older articles
- This site curates the best Arabic articles from Substack
