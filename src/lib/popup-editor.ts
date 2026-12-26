// Rich text for the popup composer on the local /tumblr/ preview: a toolbar and
// a contenteditable body. Same behaviour as /editor/ (markdown shortcuts, clean
// paste, Enter leaves headings and quotes), plus links to books and people.
import { HREF_INTERNAL, HREF_WEB, HTML_ALLOWED, HTML_DROP } from "./community-html";
import { BLOCK, escapeHtml, htmlToMd, mdToHtml } from "./editor-md";

export type Mention = { href: string; label: string; kind: string };
export interface RichOptions {
    html: string;
    placeholder: string;
    /** Headings offered while the body is empty, as a starting outline */
    outline?: string[];
    mentions: Mention[];
    onChange: () => void;
    toast: (text: string) => void;
}
export interface Rich {
    html: () => string;
    /** Everything as it stands, unfinished headings included */
    draft: () => string;
    text: () => string;
    isEmpty: () => boolean;
    focus: () => void;
}

/** Only the tags and attributes the editor makes. `publish` drops editing leftovers. */
export function sanitize(html: string, publish = false): string {
    const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
    const walk = (el: Element) => {
        for (const c of [...el.children]) {
            if (HTML_DROP.has(c.tagName.toUpperCase())) {
                c.remove();
                continue;
            }
            walk(c);
            if (!HTML_ALLOWED.has(c.tagName)) {
                c.replaceWith(...c.childNodes);
                continue;
            }
            for (const a of [...c.attributes]) {
                const keep =
                    (c.tagName === "A" && a.name === "href" && (HREF_WEB.test(a.value) || HREF_INTERNAL.test(a.value))) ||
                    (c.tagName === "IMG" && a.name === "src" && /^(https:\/\/|blob:|\/api\/community\/image\/)/.test(a.value)) ||
                    (c.tagName === "IMG" && a.name === "alt");
                if (!keep) c.removeAttribute(a.name);
            }
            if (c.tagName === "IMG" && !c.getAttribute("src")) c.remove();
            else if (publish && c.tagName === "A" && HREF_WEB.test(c.getAttribute("href") ?? "")) {
                c.setAttribute("target", "_blank");
                c.setAttribute("rel", "noopener nofollow ugc");
            } else if (publish && /^(P|H2|H3|BLOCKQUOTE|LI)$/.test(c.tagName) && !c.textContent!.trim() && !c.querySelector("img")) c.remove();
            else if (!publish && c.tagName === "FIGURE") c.setAttribute("contenteditable", "false");
        }
    };
    walk(doc.body);
    // Outline headings nobody wrote under: a heading with no body before the next
    // heading of its level or above.
    if (publish)
        for (const h of [...doc.body.querySelectorAll("h2, h3")].reverse()) {
            const next = h.nextElementSibling;
            if (!next || next.tagName === "H2" || next.tagName === h.tagName) h.remove();
        }
    return doc.body.innerHTML;
}

const svg = (d: string) =>
    `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const TOOLS: ([string, string, string] | null)[] = [
    ["h2", "عنوان (## ثم مسافة)", "<b>عنوان</b>"],
    ["h3", "عنوان فرعي (### ثم مسافة)", "<span>فرعي</span>"],
    null,
    ["bold", "غامق (Ctrl+B)", svg('<path d="M6 4h8a4 4 0 0 1 0 8H6zM6 12h9a4 4 0 0 1 0 8H6z"/>')],
    ["italic", "مائل (Ctrl+I)", svg('<path d="M19 4h-9M14 20H5M15 4 9 20"/>')],
    ["strikeThrough", "يتوسطه خط", svg('<path d="M16 4H9a3 3 0 0 0-2.83 4M14 12a4 4 0 0 1 0 8H6M4 12h16"/>')],
    null,
    ["quote", "اقتباس (> ثم مسافة)", svg('<path d="M10 6H4v7h5c0 3-2 4-4 4M20 6h-6v7h5c0 3-2 4-4 4"/>')],
    ["insertUnorderedList", "قائمة نقطية (- ثم مسافة)", svg('<path d="M3 6h13M3 12h13M3 18h13M21 6h.01M21 12h.01M21 18h.01"/>')],
    ["insertOrderedList", "قائمة مرقّمة (1. ثم مسافة)", svg('<path d="M3 6h11M3 12h11M3 18h11M19 4h1v5M18 14h3l-3 5h3"/>')],
    null,
    ["link", "رابط (Ctrl+K)", svg('<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>')],
    ["mention", "أشر إلى كتاب أو شخصية", svg('<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>')],
    ["image", "صورة", svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>')],
    ["divider", "فاصل (---)", svg('<path d="M4 12h16"/>')],
    null,
    ["undo", "تراجع (Ctrl+Z)", svg('<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>')],
    ["redo", "إعادة", svg('<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>')],
];

let abort: AbortController | null = null;

/** Fills `host` with the toolbar and body. Only one is alive at a time. */
export function mountRich(host: HTMLElement, o: RichOptions): Rich {
    abort?.abort();
    abort = new AbortController();
    const signal = abort.signal;
    host.innerHTML = `<div class="rt-bar"><div class="rt-tools" role="toolbar" aria-label="تنسيق">${TOOLS.map((t) => (t ? `<button type="button" data-cmd="${t[0]}" title="${t[1]}" aria-label="${t[1]}">${t[2]}</button>` : "<i></i>")).join("")}</div>
        <div class="rt-pop" hidden></div></div>
        <div class="rt-body prose" contenteditable="true" dir="rtl" role="textbox" aria-multiline="true" aria-label="النص" data-placeholder="${escapeHtml(o.placeholder)}"></div>
        ${o.outline ? `<button type="button" class="rt-outline">ابدأ بهيكل جاهز: ${o.outline.map(escapeHtml).join("، ")}</button>` : ""}
        <input type="file" accept="image/*" hidden>`;
    const q = <T extends HTMLElement>(s: string) => host.querySelector<T>(s)!;
    const editor = q(".rt-body");
    const pop = q(".rt-pop");
    const tools = q(".rt-tools");
    const file = q<HTMLInputElement>("input[type=file]");
    const outline = host.querySelector<HTMLElement>(".rt-outline");
    const on = (t: EventTarget, type: string, fn: (e: any) => void) => t.addEventListener(type, fn, { signal });

    document.execCommand("defaultParagraphSeparator", false, "p");
    document.execCommand("styleWithCSS", false, "false");
    editor.innerHTML = sanitize(o.html);

    // ---- selection ----
    let range: Range | null = null;
    let figure: HTMLElement | null = null;
    const sel = () => getSelection()!;
    const inside = () => !!sel().rangeCount && editor.contains(sel().anchorNode);
    const select = (r: Range) => {
        sel().removeAllRanges();
        sel().addRange(r);
    };
    const caret = (node: Node, end = false) => {
        const r = document.createRange();
        r.selectNodeContents(node);
        r.collapse(!end);
        select(r);
        range = r.cloneRange();
    };
    const restore = () => {
        editor.focus({ preventScroll: true });
        if (range && editor.contains(range.startContainer)) select(range);
        else caret(editor.lastElementChild ?? editor, true);
    };
    const block = (): HTMLElement | null => {
        let n: Node | null = inside() ? sel().anchorNode : null;
        while (n && n.parentNode !== editor) n = n.parentNode;
        return n instanceof HTMLElement ? n : null;
    };
    const anchor = () => {
        const n = sel().anchorNode;
        return n instanceof Element ? n : (n?.parentElement ?? null);
    };
    const linkAt = () => (inside() ? (anchor()?.closest("a") ?? null) : null);
    const isEmpty = () => !editor.textContent!.trim() && !editor.querySelector("img");

    // ---- keeping the document tidy ----
    /** Chrome nests lists, quotes and pictures inside the <p> they came from: unwrap them. */
    function normalize() {
        const at = inside() ? ([sel().anchorNode!, sel().anchorOffset] as const) : null;
        const collapsed = sel().isCollapsed;
        let moved = false;
        let p: Element | null;
        while ((p = editor.querySelector(":scope > p:has(> ul, > ol, > p, > blockquote, > h2, > h3, > hr, > figure)"))) {
            const out: Node[] = [];
            let run: HTMLParagraphElement | null = null;
            for (const k of [...p.childNodes]) {
                if (k instanceof HTMLElement && BLOCK.test(k.tagName)) {
                    run = null;
                    out.push(k);
                } else if (k.nodeType !== Node.TEXT_NODE || k.textContent!.trim()) {
                    if (!run) out.push((run = document.createElement("p")));
                    run.append(k);
                }
            }
            p.replaceWith(...out);
            moved = true;
        }
        editor.querySelectorAll(":scope > div").forEach((d) => {
            const np = document.createElement("p");
            np.append(...d.childNodes);
            d.replaceWith(np);
            moved = true;
        });
        if (moved && at && collapsed && editor.contains(at[0])) sel().collapse(at[0], at[1]);
    }
    function refresh() {
        const b = block();
        tools.querySelectorAll<HTMLElement>("[data-cmd]").forEach((t) => {
            const c = t.dataset.cmd!;
            if (/^(mention|divider|undo|redo)$/.test(c)) return;
            const pressed =
                c === "h2" || c === "h3" ? b?.tagName === c.toUpperCase()
                : c === "quote" ? !!b && !!anchor()?.closest("blockquote")
                : c === "link" ? !!linkAt()
                : c === "image" ? !!figure
                : !!b && document.queryCommandState(c);
            t.setAttribute("aria-pressed", String(pressed));
        });
    }
    function changed() {
        normalize();
        if (!editor.firstElementChild) {
            editor.innerHTML = "<p><br></p>";
            if (document.activeElement === editor) caret(editor.firstElementChild!);
        }
        const blank = isEmpty() && editor.children.length === 1 && editor.firstElementChild!.tagName === "P";
        editor.toggleAttribute("data-empty", blank);
        if (outline) outline.hidden = !blank;
        refresh();
        o.onChange();
    }
    const exec = (cmd: string, value?: string) => {
        restore();
        document.execCommand(cmd, false, value);
        if (inside()) range = sel().getRangeAt(0).cloneRange();
        changed();
    };

    // ---- pictures ----
    function selectFigure(f: HTMLElement | null) {
        figure?.classList.remove("on");
        figure = f;
        f?.classList.add("on");
        refresh();
    }
    function removeFigure() {
        if (!figure) return;
        const r = document.createRange();
        r.selectNode(figure);
        figure = null;
        editor.focus({ preventScroll: true });
        select(r);
        document.execCommand("delete");
        changed();
    }
    function insertImage(src: string) {
        restore();
        const b = block();
        if (b?.tagName === "P" && !b.textContent!.trim() && !b.querySelector("img")) {
            const r = document.createRange();
            r.selectNode(b);
            select(r);
        }
        exec2(`<figure contenteditable="false"><img src="${escapeHtml(src)}" alt=""></figure><p><br></p>`);
    }
    const exec2 = (html: string) => {
        document.execCommand("insertHTML", false, html);
        if (inside()) range = sel().getRangeAt(0).cloneRange();
        changed();
    };
    const insertFiles = (files: Iterable<File>) => {
        const pics = [...files].filter((f) => f.type.startsWith("image/"));
        pics.forEach((f) => insertImage(URL.createObjectURL(f)));
        return pics.length > 0;
    };

    // ---- the small panel under the toolbar: link / image / mention ----
    let mode = "";
    function closePop(back = true) {
        pop.hidden = true;
        mode = "";
        if (back) restore();
    }
    function openPop(m: string) {
        if (mode === m) return closePop();
        mode = m;
        const a = linkAt();
        const field = (label: string, value = "") => `<input dir="${m === "mention" ? "rtl" : "ltr"}" placeholder="${label}" aria-label="${label}" value="${escapeHtml(value)}">`;
        pop.innerHTML =
            m === "link" ? `${field("https://…", a?.getAttribute("href") ?? "")}<button type="button" data-ok>إضافة</button>${a ? '<button type="button" data-unlink>إزالة الرابط</button>' : ""}`
            : m === "image" ? `<button type="button" data-upload>ارفع من جهازك</button>${field("أو ألصق رابط صورة https://…")}<button type="button" data-ok>إضافة</button>`
            : `${field("اكتب اسم كتاب أو شخصية")}<div class="rt-hits"></div>`;
        pop.hidden = false;
        if (m === "mention") hits("");
        pop.querySelector("input")!.focus();
    }
    let found: Mention[] = [];
    function hits(term: string) {
        found = o.mentions.filter((x) => x.label.includes(term.trim())).slice(0, 8);
        pop.querySelector(".rt-hits")!.innerHTML = found.map((x, i) => `<button type="button" data-hit="${i}">${escapeHtml(x.label)} <small>${x.kind}</small></button>`).join("") || "<small>لا نتائج.</small>";
    }
    function mention(x?: Mention) {
        if (!x) return;
        closePop();
        const { anchorNode: n, anchorOffset: at } = sel();
        const glued = n?.nodeType === Node.TEXT_NODE && /\S/.test(n.textContent![at - 1] ?? " ");
        if (sel().isCollapsed) exec2(`${glued ? "&nbsp;" : ""}<a href="${escapeHtml(x.href)}">${escapeHtml(x.label)}</a>&nbsp;`);
        else exec("createLink", x.href);
    }
    function confirmPop() {
        if (mode === "mention") return mention(found[0]);
        const raw = pop.querySelector("input")!.value.trim();
        const url = raw && !/^[a-z]+:|^#/i.test(raw) ? `https://${raw}` : raw;
        if (mode === "image") {
            if (!/^https:\/\/\S+$/.test(url)) return o.toast("ألصق رابطاً يبدأ بـ https://");
            const probe = new Image();
            probe.onload = () => {
                if (signal.aborted) return;
                closePop();
                insertImage(url);
            };
            probe.onerror = () => o.toast("هذا الرابط لا يفتح صورة");
            probe.src = url;
            return;
        }
        if (!/^https?:\/\/[^\s/]+\.\S+$/.test(url) && !HREF_INTERNAL.test(url)) return o.toast("اكتب رابطاً صحيحاً");
        closePop();
        const a = linkAt();
        if (a) {
            a.setAttribute("href", url);
            changed();
        } else if (sel().isCollapsed) exec2(`<a href="${escapeHtml(url)}">الرابط</a>&nbsp;`); // the address itself isn't Arabic (arabic-only.ts)
        else exec("createLink", url);
    }
    on(pop, "input", (e) => mode === "mention" && hits(e.target.value));
    on(pop, "keydown", (e: KeyboardEvent) => {
        if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            closePop();
        } else if (e.key === "Enter" && !e.isComposing && (e.target as Element).tagName === "INPUT") {
            e.preventDefault();
            confirmPop();
        }
    });
    on(pop, "click", (e) => {
        const b = (e.target as Element).closest("button");
        if (!b) return;
        if (b.dataset.hit) mention(found[Number(b.dataset.hit)]);
        else if ("upload" in b.dataset) file.click();
        else if ("ok" in b.dataset) confirmPop();
        else if ("unlink" in b.dataset) {
            closePop();
            const a = linkAt();
            if (!a) return;
            const r = document.createRange();
            r.selectNodeContents(a);
            select(r);
            range = r.cloneRange();
            exec("unlink");
        }
    });
    on(file, "change", () => {
        const files = [...(file.files ?? [])];
        file.value = "";
        if (mode) closePop();
        insertFiles(files);
    });

    // ---- toolbar ----
    // Buttons never take focus, so the selection survives the click.
    on(tools, "mousedown", (e: MouseEvent) => e.preventDefault());
    on(tools, "click", (e) => {
        const c = (e.target as Element).closest<HTMLElement>("[data-cmd]")?.dataset.cmd;
        if (!c) return;
        if (c === "image" && figure) return removeFigure();
        if (c === "link" || c === "image" || c === "mention") return openPop(c);
        if (mode) closePop();
        if (c === "h2" || c === "h3" || c === "quote") {
            restore();
            const tag = c === "quote" ? "blockquote" : c;
            const isOn = c === "quote" ? !!anchor()?.closest("blockquote") : block()?.tagName === c.toUpperCase();
            exec("formatBlock", isOn ? "p" : tag);
        } else if (c === "divider") exec("insertHTML", "<hr><p><br></p>");
        else exec(c);
    });
    if (outline)
        on(outline, "click", () => {
            editor.innerHTML = o.outline!.map((h) => `<h2>${escapeHtml(h)}</h2><p><br></p>`).join("");
            editor.focus();
            caret(editor.children[1]!);
            changed();
        });

    // ---- typing ----
    on(document, "selectionchange", () => {
        if (!inside()) return;
        range = sel().getRangeAt(0).cloneRange();
        refresh();
    });
    on(editor, "click", (e) => selectFigure((e.target as Element).closest("figure")));
    on(editor, "input", (e: InputEvent) => {
        normalize();
        const b = block();
        const first = b?.firstChild;
        if (b?.tagName === "P" && e.inputType === "insertText" && first?.nodeType === Node.TEXT_NODE) {
            const text = b.textContent!.replace(/\u00a0/g, " ");
            const m = e.data === " " ? text.match(/^(###|##|[-*]|1[.)]|>) /) : text === "---" ? ["---", "---"] : null;
            if (m) {
                const r = document.createRange();
                r.setStart(first, 0);
                r.setEnd(first, Math.min(m[0]!.length, first.textContent!.length));
                select(r);
                document.execCommand("delete");
                const k = m[1]!;
                if (k === "##") document.execCommand("formatBlock", false, "h2");
                else if (k === "###") document.execCommand("formatBlock", false, "h3");
                else if (k === ">") document.execCommand("formatBlock", false, "blockquote");
                else if (k === "---") document.execCommand("insertHTML", false, "<hr><p><br></p>");
                else document.execCommand(k[0] === "1" ? "insertOrderedList" : "insertUnorderedList");
            }
        }
        changed();
    });
    on(editor, "keydown", (e: KeyboardEvent) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
            e.preventDefault();
            return openPop("link");
        }
        if (figure && (e.key === "Backspace" || e.key === "Delete")) {
            e.preventDefault();
            return removeFigure();
        }
        if (figure) selectFigure(null);
        if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
        const b = block();
        if (b?.tagName === "BLOCKQUOTE") {
            const line = anchor()?.closest("p, div");
            if ((line && line !== editor && editor.contains(line) && !line.textContent!.trim()) || !b.textContent!.trim()) {
                e.preventDefault();
                document.execCommand("formatBlock", false, "p");
                changed();
            }
        } else if (b && /^H[23]$/.test(b.tagName)) {
            const r = sel().getRangeAt(0);
            const tail = document.createRange();
            tail.selectNodeContents(b);
            tail.setStart(r.endContainer, r.endOffset);
            if (tail.toString()) return;
            e.preventDefault();
            const p = document.createElement("p");
            p.innerHTML = "<br>";
            b.after(p);
            caret(p);
            changed();
        }
    });
    on(editor, "paste", (e: ClipboardEvent) => {
        const data = e.clipboardData;
        if (!data) return;
        e.preventDefault();
        const plain = data.getData("text/plain");
        const html = data.getData("text/html");
        if (!plain && !html) return void insertFiles(data.files);
        let md = plain;
        if (html) {
            const d = new DOMParser().parseFromString(html, "text/html");
            d.querySelectorAll("script,style,meta,link,title,noscript").forEach((n) => n.remove());
            md = htmlToMd(d.body);
        }
        md = md.trim();
        if (!/\n|[*~[]/.test(md) && !/^(#|>|[-*] |\d+[.)] )/.test(md)) document.execCommand("insertText", false, plain.replace(/\s+/g, " "));
        else document.execCommand("insertHTML", false, sanitize(mdToHtml(md)));
        changed();
    });
    on(editor, "drop", (e: DragEvent) => {
        if (!e.dataTransfer?.files.length) return;
        e.preventDefault();
        const at = (document as any).caretRangeFromPoint?.(e.clientX, e.clientY) as Range | undefined;
        if (at && editor.contains(at.startContainer)) range = at;
        insertFiles(e.dataTransfer.files);
    });

    changed();
    return {
        html: () => sanitize(editor.innerHTML, true),
        draft: () => sanitize(editor.innerHTML),
        text: () => editor.innerText.trim(),
        // Headings alone (an untouched outline) are not a text yet.
        isEmpty: () => !sanitize(editor.innerHTML, true),
        focus: () => {
            editor.focus();
            caret(editor.firstElementChild!);
        },
    };
}
