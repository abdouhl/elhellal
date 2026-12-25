/**
 * Requests Ezoic ads for the placeholders on the page. Loaded only when
 * AD_PROVIDER is 'ezoic' (src/components/EzoicHead.astro).
 */
interface EzStandalone {
    cmd: (() => void)[];
    showAds: (...ids: number[]) => void;
    destroyPlaceholders: (...ids: number[]) => void;
}

declare global {
    interface Window {
        ezstandalone: EzStandalone;
        __elhellalEzoic?: () => void;
    }
}

const PREFIX = 'ezoic-pub-ad-placeholder-';
const shown = new Set<number>();
let queued = false;

const wrapperOf = (el: Element) =>
    el.closest('.masonry-cell') ?? el.closest('.top-ad, .adsense-slot, .ad-card') ?? el.closest('.ad-unit');

function request() {
    queued = false;
    // Thin (noindex) pages carry no ads; the CSS in Layout.astro hides the slots.
    const robots = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    const noAds = !!robots && /noindex/i.test(robots.content);
    document.documentElement.toggleAttribute('data-no-ads', noAds);
    if (noAds) return;

    const ids = Array.from(document.querySelectorAll(`[id^="${PREFIX}"]`), (el) => Number(el.id.slice(PREFIX.length)))
        .filter((id) => id && !shown.has(id));
    if (!ids.length) return;
    ids.forEach((id) => shown.add(id));
    window.ezstandalone.cmd.push(() => window.ezstandalone.showAds(...ids));
}

/** Feed cards mount one by one: gather them into a single showAds() call. */
function schedule() {
    if (queued) return;
    queued = true;
    setTimeout(request, 0);
}

window.__elhellalEzoic = schedule;
document.addEventListener('astro:page-load', schedule);

// View transitions replace the page without a reload, and the same IDs come
// back on the next one: release them first.
document.addEventListener('astro:before-swap', () => {
    if (!shown.size) return;
    const ids = [...shown];
    shown.clear();
    window.ezstandalone.cmd.push(() => window.ezstandalone.destroyPlaceholders(...ids));
});

// No fill: drop the whole box instead of leaving an empty "إعلان" frame.
document.addEventListener('ezSlotComplete', (event) => {
    const { placeholderId, filled } = (event as CustomEvent<{ placeholderId: number; filled: boolean }>).detail;
    const el = document.getElementById(PREFIX + placeholderId);
    if (el) wrapperOf(el)?.toggleAttribute('data-ad-unfilled', !filled);
});

export {};
