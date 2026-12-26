/**
 * Ready-made profile pictures for the community version (public/avatars/<key>.svg):
 * what an account shows until its owner picks one or uploads their own.
 * Shared by the page and the Worker (workers/community/). Pure code.
 */
export const AVATARS: Record<string, string> = {
    // People come second: an account is never given one, only its owner picks one.
    fanous: 'فانوس',
    dallah: 'دلّة قهوة',
    oud: 'عود',
    palm: 'نخلة',
    zellige: 'زليج',
    tent: 'خيمة',
    qalam: 'قلم ودواة',
    mashrabiya: 'مشربية',
    shemagh: 'رجل بشماغ أحمر',
    ghutra: 'رجل بغترة بيضاء',
    tarboosh: 'رجل بطربوش',
    imama: 'شيخ بعمامة',
    taqiyah: 'شاب بطاقية',
    hijab: 'امرأة بحجاب',
    tatreez: 'امرأة بثوب مطرّز',
    curls: 'امرأة بشعر مجعّد',
};
const GIVEN = Object.keys(AVATARS).slice(0, 8);
export const avatarUrl = (key: string) => `/avatars/${key}.svg`;
export const isAvatar = (url: string) => Object.keys(AVATARS).some((k) => avatarUrl(k) === url);
/** The one an account without a picture gets: always the same for the same id. */
export const avatarFor = (id: string) => avatarUrl(GIVEN[[...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % GIVEN.length]!);
