/**
 * Draws the header scenes of articles (scripts/lib/scene.ts).
 *   bun scripts/draw-scenes.ts [--model m] [--note "what to show"] [--out dir] <article.md>...
 * Each gets <article>.webp and <article>.svg beside it (or in --out). The writer is the file's
 * `persona:`, its collection, or the start of its name. --note is for a single article. Two at a time.
 * `--new <writer>` draws whichever of their drafts has no scene yet: the admin runs it after writing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { frontmatter } from '../src/lib/native-posts.ts';
import type { PersonalBlogPerson } from '../src/data/personal-blogs.ts';
import { renderPages } from './lib/article-header.ts';
import { cleanSvg, fixPrompt, SCENE_H, SCENE_W, sceneHtml, scenePrompt } from './lib/scene.ts';

const ROOT = path.join(import.meta.dirname, '..');
const args = process.argv.slice(2);
const take = (name: string) => { const i = args.indexOf(name); return i < 0 ? '' : (args.splice(i, 2)[1] ?? ''); };
const model = take('--model');
const note = take('--note');
const outDir = take('--out');
const fresh = take('--new');
const DRAFTS = path.join(ROOT, '.drafts/house');
const files = fresh ? fs.readdirSync(DRAFTS).filter((f) => f.startsWith(`${fresh}--`) && f.endsWith('.md') && !fs.existsSync(path.join(DRAFTS, f.replace(/\.md$/, '.svg')))).map((f) => path.join(DRAFTS, f)) : args.map((f) => path.resolve(f));

const people = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/personas.json'), 'utf8')) as { me: PersonalBlogPerson; personas: PersonalBlogPerson[] };
const everyone = [people.me, ...people.personas];
const rel = (f: string) => path.relative(ROOT, f);

const running = new Set<ReturnType<typeof Bun.spawn>>();
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { for (const p of running) p.kill('SIGINT'); process.exit(130); });
async function claude(prompt: string) {
    const p = Bun.spawn([process.execPath, path.join(ROOT, 'scripts/lib/claude-run.ts'), '--cwd', ROOT, ...(model ? ['--model', model] : []), '--', prompt], { cwd: ROOT, stdout: 'inherit', stderr: 'inherit' });
    running.add(p);
    const code = await p.exited;
    running.delete(p);
    return code === 0;
}

async function draw(file: string): Promise<boolean> {
    const raw = fs.readFileSync(file, 'utf8');
    const fm = frontmatter(raw);
    const name = path.basename(file, '.md');
    const p = everyone.find((x) => x.slug === fm.persona) ?? everyone.find((x) => x.slug === path.basename(path.dirname(file))) ?? everyone.find((x) => x.slug === name.split('--')[0]);
    if (!p) return console.log(`✗ ${rel(file)}: whose article is it?`), false;
    const base = path.join(outDir ? path.resolve(outDir) : path.dirname(file), name);
    const svg = `${base}.svg`;
    // Drawn aside, so that a failure keeps the picture there is.
    const work = path.join(ROOT, '.drafts/scenes', `${name}.svg`);
    const look = work.replace(/svg$/, 'webp');
    fs.mkdirSync(path.dirname(work), { recursive: true });
    fs.rmSync(work, { force: true });
    const reference = ['jpg', 'webp'].map((x) => `scripts/scenes/${p.slug}.${x}`).find((f) => fs.existsSync(path.join(ROOT, f)));
    const page = (out: string) => renderPages([{ out, html: sceneHtml(fs.readFileSync(work, 'utf8')), width: SCENE_W, height: SCENE_H }]);
    const usable = () => fs.existsSync(work) && cleanSvg(fs.readFileSync(work, 'utf8')).length > 500;
    console.log(`🎨 ${p.nameAr}: ${fm.title}`);
    const text = raw.replace(/^---[\s\S]*?\n---/, '').replace(/<[^>]+>/g, ' ').replace(/\]\([^)]*\)/g, ']');
    await claude(scenePrompt(p, { title: fm.title ?? name, summary: fm.description ?? '', text }, { svg: rel(work), ...(reference ? { reference } : {}), ...(note && files.length === 1 ? { note } : {}) }));
    if (!usable() || (await page(look)).length) return console.log(`✗ no scene for ${name}`), false;
    const first = fs.readFileSync(work, 'utf8');
    await claude(fixPrompt({ svg: rel(work), png: rel(look), title: fm.title ?? name, style: p.scene ?? '' }));
    if (!usable()) fs.writeFileSync(work, first);
    if ((await page(`${base}.webp`)).length) return console.log(`✗ could not draw ${name}`), false;
    fs.writeFileSync(svg, cleanSvg(fs.readFileSync(work, 'utf8')));
    fs.rmSync(work, { force: true });
    fs.rmSync(look, { force: true });
    console.log(`✅ ${rel(base)}.webp`);
    return true;
}

let failed = 0;
const queue = [...files];
await Promise.all([0, 1].map(async () => { for (let f = queue.shift(); f; f = queue.shift()) if (!(await draw(f))) failed++; }));
process.exit(failed ? 1 : 0);
