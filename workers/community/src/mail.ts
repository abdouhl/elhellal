/** The one email this Worker sends: a sign-in code. */
import { HttpError, type Env } from './core';

export function codeMail(code: string, add: boolean) {
    const what = add ? 'رمز إضافة هذا البريد إلى حسابك في الهلال' : 'رمز الدخول إلى الهلال';
    const life = 'يصلح 10 دقائق ولمرة واحدة.';
    const warn = 'لا تعطِ هذا الرمز لأحد. إن لم تطلبه فتجاهل هذه الرسالة، ولن يحدث شيء.';
    return {
        // The code first, so it shows in a phone's notification.
        subject: `${code} ${what}`,
        text: `${what}:\n\n${code}\n\n${life}\n${warn}\n\nالهلال\nhttps://elhellal.com`,
        html: `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="margin:0;background:#f4f2ee;padding:32px 16px;font-family:Tahoma,Arial,sans-serif;color:#1a1a1a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#ffffff;border-radius:12px" dir="rtl"><tr><td style="padding:32px;text-align:right;line-height:1.8;font-size:15px">
<p style="margin:0 0 20px;font-size:20px;font-weight:bold">الهلال</p>
<p style="margin:0 0 12px">${what}:</p>
<p dir="ltr" style="margin:0 0 12px;text-align:center;font-family:Menlo,Consolas,monospace;font-size:34px;font-weight:bold;letter-spacing:8px;background:#fff4e5;border-radius:8px;padding:14px 0">${code}</p>
<p style="margin:0 0 20px;color:#555555">${life}</p>
<p style="margin:0;font-size:13px;color:#777777">${warn}</p>
</td></tr></table></td></tr></table></body></html>`,
    };
}

/** The address itself is at fault: asking again won't help. */
const REFUSED = new Set(['E_VALIDATION_ERROR', 'E_RECIPIENT_SUPPRESSED', 'E_DELIVERY_FAILED']);

export async function mailCode(env: Env, to: string, code: string, add: boolean) {
    if (!env.EMAIL || !env.MAIL_FROM) throw new HttpError(503, 'not ready');
    try {
        await env.EMAIL.send({ from: { email: env.MAIL_FROM, name: 'الهلال' }, to, ...codeMail(code, add) });
    } catch (e) {
        const why = (e as { code?: string }).code ?? '';
        // Never the address or the code: logs are kept.
        console.error('sign-in email failed:', why || (e as Error).name);
        if (REFUSED.has(why)) throw new HttpError(400, 'mail refused');
        throw why === 'E_DAILY_LIMIT_EXCEEDED' ? new HttpError(429, 'mail limit') : new HttpError(503, 'mail failed');
    }
}
