import { useEffect, useState } from 'react';
import { EZOIC, EZOIC_FEED_PLACEMENTS, ezoicPlaceholderId } from '../lib/ads';

declare global {
    interface Window {
        __elhellalLoadAds?: () => void;
        adsbygoogle?: unknown[];
    }
}

// Layout.astro's global scanner fills any waiting slot; call it directly here
// since infinite-scroll cards mount outside the astro:page-load cycle.
const loadAds = () => window.__elhellalLoadAds?.();

/** Feed placeholders held by a mounted card. */
const taken = new Set<number>();

function EzoicAdCard() {
    const [id, setId] = useState<number | null>(null);

    useEffect(() => {
        const free = EZOIC_FEED_PLACEMENTS.find((p) => !taken.has(p));
        if (free === undefined) return;
        taken.add(free);
        setId(free);
        return () => {
            taken.delete(free);
        };
    }, []);

    useEffect(() => {
        if (id !== null) loadAds();
    }, [id]);

    // Without a free placeholder the card stays hidden.
    return (
        <li className="link-card ad-card" aria-label="إعلان" hidden={id === null} style={id === null ? { display: 'none' } : undefined}>
            <span className="ad-card-label">إعلان</span>
            {id !== null && <div id={ezoicPlaceholderId(id)}></div>}
        </li>
    );
}

function AdSenseCard() {
    useEffect(() => {
        loadAds();
    }, []);

    return (
        <li className="link-card ad-card" aria-label="إعلان">
            <span className="ad-card-label">إعلان</span>
            <ins
                className="adsbygoogle"
                style={{ display: 'block' }}
                data-ad-client="ca-pub-3610150616518651"
                data-ad-slot="5264595655"
                data-ad-format="fluid"
                data-ad-layout-key="-6s+d0-1b+7l+2b"
            ></ins>
        </li>
    );
}

export default EZOIC ? EzoicAdCard : AdSenseCard;
