/**
 * AdSense in the community version, loaded the way src/layouts/Layout.astro does:
 * consent first (Funding Choices), nothing before the first scroll or tap, and a
 * slot only asks for an ad when it comes near the screen.
 * Never called while developing: the preview shows boxes instead.
 */
const CLIENT = 'ca-pub-3610150616518651';
const inject = (src: string, cors: boolean, done: (ok: boolean) => void) => {
    const s = document.createElement('script');
    s.async = true;
    s.src = src;
    if (cors) s.crossOrigin = 'anonymous';
    s.onload = () => done(true);
    s.onerror = () => done(false);
    document.head.append(s);
};

/** Fills every `[data-ad]` box that appears inside `root`; `asked` hears about each one filled, `empty` about each Google had no ad for. */
export function runAds(root: Element, slot: string, asked: (key: string) => void, empty: (box: HTMLElement) => void) {
    let near: IntersectionObserver | undefined;
    const fill = (box: HTMLElement) => {
        asked(box.dataset.ad!);
        const ins = document.createElement('ins');
        ins.className = 'adsbygoogle';
        ins.style.cssText = `display:inline-block;width:${box.clientWidth}px;height:${box.clientHeight}px`;
        ins.dataset.adClient = CLIENT;
        ins.dataset.adSlot = slot;
        box.replaceChildren(ins);
        const answer = new MutationObserver(() => {
            if (!ins.dataset.adStatus) return;
            answer.disconnect();
            if (ins.dataset.adStatus === 'unfilled' && box.isConnected) empty(box);
        });
        answer.observe(ins, { attributeFilter: ['data-ad-status'] });
        const w = window as unknown as { adsbygoogle?: unknown[] };
        // Throws on a box without a size; one bad box must not stop the rest.
        try {
            (w.adsbygoogle = w.adsbygoogle || []).push({});
        } catch {}
    };
    const scan = () =>
        root.querySelectorAll<HTMLElement>('[data-ad]:not([data-watched])').forEach((box) => {
            box.dataset.watched = '';
            near!.observe(box);
        });
    const events = ['scroll', 'pointerdown', 'keydown', 'touchstart'];
    const start = () => {
        events.forEach((e) => removeEventListener(e, start));
        if (near) return;
        near = new IntersectionObserver((seen) => {
            for (const x of seen) {
                if (!x.isIntersecting) continue;
                near!.unobserve(x.target);
                if (x.target.isConnected) fill(x.target as HTMLElement);
            }
        }, { rootMargin: '300px 0px' });
        inject('https://fundingchoicesmessages.google.com/i/pub-3610150616518651?ers=1', false, () =>
            inject(`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${CLIENT}`, true, (ok) => {
                // Blocked: no box can fill, so none keeps its space.
                if (!ok) return document.documentElement.setAttribute('data-ads-blocked', '');
                scan();
                new MutationObserver(scan).observe(root, { childList: true, subtree: true });
            })
        );
    };
    events.forEach((e) => addEventListener(e, start, { passive: true }));
    addEventListener('load', () => setTimeout(start, 3000));
}
