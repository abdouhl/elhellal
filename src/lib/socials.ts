/**
 * The social accounts a reader can put on their page in the community version.
 * People type "@name" or paste a link; what is stored is the account's address,
 * always on the network's own site, so a button never leads anywhere else.
 * Shared by the page and the Worker (workers/community/). Pure code.
 */
interface Network {
    name: string;
    hosts: string[];
    /** An account's path, its name in the first group. */
    path: RegExp;
    /** Its address, up to the name. */
    base: string;
    /** The logo, in a 256 box (Phosphor). */
    icon: string;
}
export const NETWORKS: Record<string, Network> = {
    x: { name: 'X', hosts: ['x.com', 'twitter.com'], path: /^\/@?(\w{1,15})$/, base: 'https://x.com/', icon: 'M215,219.85a8,8,0,0,1-7,4.15H160a8,8,0,0,1-6.75-3.71l-40.49-63.63L53.92,221.38a8,8,0,0,1-11.84-10.76l61.77-68L41.25,44.3A8,8,0,0,1,48,32H96a8,8,0,0,1,6.75,3.71l40.49,63.63,58.84-64.72a8,8,0,0,1,11.84,10.76l-61.77,67.95,62.6,98.38A8,8,0,0,1,215,219.85Z' },
    instagram: { name: 'Instagram', hosts: ['instagram.com'], path: /^\/@?([\w.]{1,30})$/, base: 'https://www.instagram.com/', icon: 'M176,24H80A56.06,56.06,0,0,0,24,80v96a56.06,56.06,0,0,0,56,56h96a56.06,56.06,0,0,0,56-56V80A56.06,56.06,0,0,0,176,24ZM128,176a48,48,0,1,1,48-48A48.05,48.05,0,0,1,128,176Zm60-96a12,12,0,1,1,12-12A12,12,0,0,1,188,80Zm-28,48a32,32,0,1,1-32-32A32,32,0,0,1,160,128Z' },
    tiktok: { name: 'TikTok', hosts: ['tiktok.com'], path: /^\/@?([\w.]{2,24})$/, base: 'https://www.tiktok.com/@', icon: 'M232,80v40a8,8,0,0,1-8,8,103.25,103.25,0,0,1-48-11.71V156a76,76,0,0,1-152,0c0-36.9,26.91-69.52,62.6-75.88A8,8,0,0,1,96,88v42.69a8,8,0,0,1-4.57,7.23A20,20,0,1,0,120,156V24a8,8,0,0,1,8-8h40a8,8,0,0,1,8,8,48.05,48.05,0,0,0,48,48A8,8,0,0,1,232,80Z' },
    youtube: { name: 'YouTube', hosts: ['youtube.com'], path: /^\/@?([\p{L}\p{M}\p{N}_.·-]{3,30})$/u, base: 'https://www.youtube.com/@', icon: 'M234.33,69.52a24,24,0,0,0-14.49-16.4C185.56,39.88,131,40,128,40s-57.56-.12-91.84,13.12a24,24,0,0,0-14.49,16.4C19.08,79.5,16,97.74,16,128s3.08,48.5,5.67,58.48a24,24,0,0,0,14.49,16.41C69,215.56,120.4,216,127.34,216h1.32c6.94,0,58.37-.44,91.18-13.11a24,24,0,0,0,14.49-16.41c2.59-10,5.67-28.22,5.67-58.48S236.92,79.5,234.33,69.52Zm-73.74,65-40,28A8,8,0,0,1,108,156V100a8,8,0,0,1,12.59-6.55l40,28a8,8,0,0,1,0,13.1Z' },
    facebook: { name: 'Facebook', hosts: ['facebook.com', 'fb.com'], path: /^\/([\w.-]{2,60})$/, base: 'https://www.facebook.com/', icon: 'M232,128a104.16,104.16,0,0,1-91.55,103.26,4,4,0,0,1-4.45-4V152h24a8,8,0,0,0,8-8.53,8.17,8.17,0,0,0-8.25-7.47H136V112a16,16,0,0,1,16-16h16a8,8,0,0,0,8-8.53A8.17,8.17,0,0,0,167.73,80H152a32,32,0,0,0-32,32v24H96a8,8,0,0,0-8,8.53A8.17,8.17,0,0,0,96.27,152H120v75.28a4,4,0,0,1-4.44,4A104.15,104.15,0,0,1,24.07,124.09c2-54,45.74-97.9,99.78-100A104.12,104.12,0,0,1,232,128Z' },
    snapchat: { name: 'Snapchat', hosts: ['snapchat.com'], path: /^\/(?:add\/|@)?([\w.-]{3,15})$/, base: 'https://www.snapchat.com/add/', icon: 'M245.47,189.74c-7.1,6.67-17.67,7.71-27.88,8.72-6.31.62-12.83,1.27-16.39,3.23-3.37,1.86-6.85,6.62-10.21,11.22-5.4,7.41-11.53,15.8-21.23,18.28h0a26.35,26.35,0,0,1-6.64.81c-6.88,0-13.7-2.32-19.9-4.43-5.55-1.89-10.8-3.68-15.21-3.68s-9.66,1.79-15.21,3.68c-8.19,2.79-17.47,6-26.54,3.62-9.71-2.48-15.84-10.87-21.24-18.28-3.36-4.6-6.84-9.36-10.21-11.22-3.56-2-10.08-2.61-16.38-3.23-10.22-1-20.79-2.05-27.89-8.72a8,8,0,0,1,2.77-13.36c.09,0,12.84-4.86,25.36-19a94,94,0,0,0,17.74-30.2L37,119.43A8,8,0,1,1,43,104.57l17.85,7.15A151.24,151.24,0,0,0,64,80a64,64,0,0,1,128,0,149,149,0,0,0,3.21,31.73L213,104.57A8,8,0,1,1,219,119.43l-19.3,7.72c14.08,38.35,42.64,49.09,43,49.23a8,8,0,0,1,2.77,13.36Z' },
    telegram: { name: 'Telegram', hosts: ['t.me', 'telegram.me'], path: /^\/@?(\w{4,32})$/, base: 'https://t.me/', icon: 'M228.88,26.19a9,9,0,0,0-9.16-1.57L17.06,103.93a14.22,14.22,0,0,0,2.43,27.21L72,141.45V200a15.92,15.92,0,0,0,10,14.83,15.91,15.91,0,0,0,17.51-3.73l25.32-26.26L165,220a15.88,15.88,0,0,0,10.51,4,16.3,16.3,0,0,0,5-.79,15.85,15.85,0,0,0,10.67-11.63L231.77,35A9,9,0,0,0,228.88,26.19ZM175.53,208,92.85,135.5l119-85.29Z' },
    linkedin: { name: 'LinkedIn', hosts: ['linkedin.com'], path: /^\/(?:in\/)?([\p{L}\p{M}\p{N}_-]{3,100})$/u, base: 'https://www.linkedin.com/in/', icon: 'M216,24H40A16,16,0,0,0,24,40V216a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V40A16,16,0,0,0,216,24ZM96,176a8,8,0,0,1-16,0V112a8,8,0,0,1,16,0ZM88,96a12,12,0,1,1,12-12A12,12,0,0,1,88,96Zm96,80a8,8,0,0,1-16,0V140a20,20,0,0,0-40,0v36a8,8,0,0,1-16,0V112a8,8,0,0,1,15.79-1.78A36,36,0,0,1,184,140Z' },
    substack: { name: 'Substack', hosts: ['substack.com'], path: /^\/@?([\w-]{1,64})$/, base: 'https://substack.com/@', icon: 'M40 32h176v24H40zM40 80h176v24H40zM40 128h176v104l-88-50-88 50z' },
};

/** The address of the account `value` names on network `key`; "" if empty, null if it isn't one. */
export function socialUrl(key: string, value: unknown): string | null {
    const net = Object.hasOwn(NETWORKS, key) ? NETWORKS[key]! : null;
    const s = typeof value === 'string' ? value.replace(/[\s\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '') : '';
    if (!net || s.length > 300) return null;
    if (!s) return '';
    let path = `/${s}`;
    if (s.includes('/')) {
        try {
            const url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
            const host = url.hostname.replace(/^(www|m|mobile|web)\./, '');
            // Links that name the account elsewhere than in the path.
            if (key === 'facebook' && net.hosts.includes(host) && url.pathname === '/profile.php') {
                const id = url.searchParams.get('id') ?? '';
                return /^\d{5,20}$/.test(id) ? `${net.base}profile.php?id=${id}` : null;
            }
            if (key === 'youtube' && net.hosts.includes(host) && /^\/channel\/UC[\w-]{22}\/?$/.test(url.pathname)) return `https://www.youtube.com${url.pathname.replace(/\/$/, '')}`;
            if (key === 'substack' && /^[a-z0-9-]+\.substack\.com$/.test(host)) return `https://${host}`;
            if (!net.hosts.includes(host)) return null;
            path = decodeURIComponent(url.pathname).replace(/(.)\/$/, '$1');
        } catch {
            return null;
        }
    } else if (key === 'substack' && /^[a-z0-9-]+\.substack\.com$/i.test(s)) return `https://${s.toLowerCase()}`;
    else if (net.hosts.includes(s.toLowerCase().replace(/^www\./, ''))) return null;
    const name = path.match(net.path)?.[1];
    return name && /[^._-]/.test(name) ? net.base + encodeURIComponent(name) : null;
}
/** The name in a stored address, as shown to people. */
export const socialName = (url: string) => {
    const u = new URL(url);
    const last = u.pathname.split('/').pop();
    return u.searchParams.get('id') ?? (last ? `@${decodeURIComponent(last).replace(/^@/, '')}` : u.hostname);
};
