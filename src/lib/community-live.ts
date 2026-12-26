/**
 * Whether this build has the community version in it: always while developing,
 * and in builds made with COMMUNITY_DATA=1. The policies only describe
 * accounts, posts and reports once they exist. Build-time only.
 */
export const COMMUNITY_LIVE = import.meta.env.DEV || process.env.COMMUNITY_DATA === '1';
/** When the policies began to cover it. Set to the launch day. */
export const COMMUNITY_POLICY_DATE = '٢٥ ديسمبر ٢٠٢٦';
