// @vitest-environment node
import { describe, expect, it } from 'vitest';
import file from '../data/personas.json';
import { DESIGNS, motif, shown } from '../../scripts/lib/persona-art';
import { findQuotes, htmlOf, ideasPrompt, lint, machineTitle, makePrompt, parseDraft, readIdeas, STUDIO_RE, tagsOf, toPost, writeDraft, type Shelf } from '../../scripts/lib/studio';
import { matchKey } from './sister-sites';

const shelf: Shelf = { books: [{ slug: 'ayyam', title: 'الأيام', author: 'طه حسين' }], people: [{ slug: 'taha', name: 'طه حسين' }] };
const long = `## فكرة\n\n${'كلمة '.repeat(400)}[مصدر](https://a.example/x) و[آخر](https://b.example/y)`;
const book = (fields = {}, body = long) => ({ fields: { title: 'قوة العادات', author: 'تشارلز دويغ', genre: 'علم نفس', year: '2012', tags: 'عادات، #تعلم', ...fields }, body });

describe('a draft', () => {
    it('is the same after being saved and read, whatever is typed in it', () => {
        const d = { fields: { title: 'عنوان "بين" علامتين: و\\', tags: 'أ, ب' }, body: 'نص\n\n---\n\nنص' };
        expect(parseDraft(writeDraft(d))).toEqual(d);
        expect(parseDraft(writeDraft({ fields: { title: 'سطر\nauthor: دخيل' }, body: 'x' })).fields).toEqual({ title: 'سطر author: دخيل' });
    });
    it('has a safe file name', () => {
        expect(STUDIO_RE.exec('abderahmane--book--the-power-of-habit.md')?.slice(1)).toEqual(['abderahmane', 'book', 'the-power-of-habit']);
        for (const bad of ['../x--book--y.md', 'omar--quote--y.md', 'omar--book--.md', 'omar--book--a/b.md']) expect(STUDIO_RE.test(bad)).toBe(false);
    });
    it('becomes a new book, or another summary of one the site has', async () => {
        expect(await toPost('book', book(), shelf)).toMatchObject({ type: 'book', slug: 'قوة-العادات', entry: { title: 'قوة العادات', author: 'تشارلز دويغ' }, tags: ['عادات', 'تعلم'] });
        const known = await toPost('book', book({ title: 'الايام', author: 'طه حسين' }), shelf);
        expect(known).toMatchObject({ slug: 'ayyam' });
        expect(known).not.toHaveProperty('entry');
        expect(await toPost('person', { fields: { name: 'طه حسين' }, body: long }, shelf)).toMatchObject({ slug: 'taha' });
    });
    it('keeps only the markup a post may have', async () => {
        const html = await htmlOf('# كبير\n\n#### صغير\n\nنص **غامق** <script>alert(1)</script><img src=x onerror=alert(1)>\n\n[س](https://a.example/)');
        expect(html).toContain('<h2>كبير</h2>');
        expect(html).toContain('<h3>صغير</h3>');
        expect(html).toContain('href="https://a.example/"');
        expect(html).not.toMatch(/script|onerror|alert\(1\)>/);
    });
    it('is stopped for what the server would refuse', () => {
        expect(lint('book', book(), shelf)).toMatchObject({ stop: [], warn: [] });
        expect(lint('book', book({ author: '' }), shelf).stop).toEqual(['no author']);
        expect(lint('book', book({}, `${long} Habit`), shelf).stop[0]).toContain('Habit');
        expect(lint('book', book({ author: 'Charles' }), shelf).stop[0]).toContain('Charles');
        expect(lint('book', book({ title: 'الأيام', author: 'طه حسين' }), shelf).warn[0]).toContain('already has');
        expect(lint('photo', { fields: { title: 'ع', caption: 'ش', source: 'مجلة', url: 'https://x.example' }, body: '- أ\n- ب' }, shelf)).toMatchObject({ stop: [], warn: [] });
        expect(lint('photo', { fields: { title: 'ع', caption: 'ش' }, body: '- أ\n'.repeat(7) }, shelf).stop[0]).toContain('6 fit');
    });
});

it('ignores ideas that are not ideas', () => {
    expect(readIdeas('not json')).toEqual([]);
    expect(readIdeas(JSON.stringify([{ kind: 'book', title: 'س', why: 'x', trend: '' }, { kind: 'video', title: 'س' }, { kind: 'photo' }, null]))).toEqual([{ id: 'i0', kind: 'book', title: 'س', why: 'x' }]);
});

it('knows a machine\'s title', () => {
    for (const t of ['97% من طلبات الإذن تنتهي بالموافقة: أين يجب أن يبقى الإنسان؟', '٤٦٪ من الشيفرة', 'من 600 إلى 900 نبضة', 'الرسالة التي بقيت بلا رد: ماذا يقول علم التعلّق؟']) expect(machineTitle(t), t).toBe(true);
    for (const t of ['كيف يُحسب سعر الذهب عيار 21', 'نحفظ لننسى: ذاكرة طالب الطب', 'لماذا نرى من فقدناهم في المنام؟', 'من نكون بعد الفراق أو التقاعد أو الغربة؟']) expect(machineTitle(t), t).toBe(false);
});

it('finds quotes with or without the article', () => {
    const all = [{ id: '1', text: 'ذاكرة الإنسان خائنة', who: 'كاتب', likes: 1 }, { id: '2', text: 'الذاكرة وطن', who: 'شاعر', likes: 9 }, { id: '3', text: 'النسيان نعمة', who: 'شاعر', likes: 5 }].map((l) => ({ ...l, key: matchKey(`${l.text} ${l.who}`) }));
    expect(findQuotes(all, 'الذاكرة').map((l) => l.id)).toEqual(['2', '1']);
    expect(findQuotes(all, 'شاعر النسيان').map((l) => l.id)).toEqual(['3']);
    const short = [{ id: 'a', text: 'لا نهاية تتطبع', who: 'س', likes: 9 }, { id: 'b', text: 'مهنة الطب، صعبة', who: 'س', likes: 1 }].map((l) => ({ ...l, key: matchKey(`${l.text} ${l.who}`) }));
    expect(findQuotes(short, 'الطب').map((l) => l.id)).toEqual(['b']);
    expect(findQuotes(all, '  ')).toEqual([]);
    expect(tagsOf('#أ_ب، ج, ج')).toEqual(['أ ب', 'ج']);
});

describe('the writers', () => {
    it('each have a header design of their own and topics', () => {
        const all = [file.me, ...file.personas];
        for (const p of all) {
            expect(DESIGNS[p.style], p.slug).toBeDefined();
            expect(p.topics.length, p.slug).toBeGreaterThan(2);
            expect(motif(p.style, p.accent)).toContain(shown(p.accent));
        }
        expect(new Set(all.map((p) => p.style)).size).toBe(all.length);
    });
    it('the owner is never one of the house writers', () => expect(file.personas.map((p) => p.slug)).not.toContain(file.me.slug));
    it('the owner\'s drafts say nothing invented about them, and health is never advice', () => {
        const o = { dir: '.drafts/studio', topic: '', count: 1, trends: [], have: [], done: [] };
        const mine = makePrompt(file.me as never, true, 'book', o);
        expect(mine).toMatch(/real person.*Never make up/s);
        expect(mine).toContain('never advise');
        expect(mine).toContain('.drafts/studio/abderahmane--book--');
        expect(ideasPrompt(file.personas[0] as never, false, { out: 'x.json', trends: [{ keyword: 'كلمة', where: 'SA', titles: [] }], done: [], count: 8 })).toContain('كلمة (SA)');
    });
});
