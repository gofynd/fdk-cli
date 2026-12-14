import ApiClient from '../ApiClient';
import { getBaseURL } from './url';
import { getCommonHeaderOptions } from './utils';
import Logger from '../../Logger';

// WS2: fetch the short-lived, app-scoped preview secret that skywarp mints. Used to
// HMAC-sign the storefront preview POST so the scattershot edge can authenticate it.
//
// FAIL-OPEN BY DESIGN on the CLI side: if the secret can't be fetched (skywarp
// unreachable, not yet deployed in this region, partner not authorised), this returns
// null and the caller sends the preview request UNSIGNED. An edge in off/shadow still
// renders it; an edge in enforce (the default) answers 403, which is the intended
// outcome for a caller that cannot obtain a secret.

// Partner app-type is exposed through the gateway with the service-slug
// `authorization` (NOT `authentication` — that slug only exists under the
// `panel` app-type). The ingress rewrites /service/partner/authorization/$2
// -> /v1.0/..., which matches skywarp's partner router mount
// (server/routes/partner/index.js -> /v1.0/application/:application_id/preview-secret).
const PREVIEW_SECRET_PATH = (applicationId: string) =>
    `${getBaseURL()}/service/partner/authorization/v1.0/application/${applicationId}/preview-secret`;

// `kid` identifies THIS serve session's secret (skywarp stores it under
// preview_secret:{app}:{kid}); it is sent as the signed x-fp-preview-kid header so
// concurrent serves of the same app don't overwrite each other. null when talking to
// a skywarp that predates kid -> the CLI signs without it and the edge uses the
// legacy app-wide key.
export type PreviewCredentials = { secret: string; kid: string | null };

let cached: (PreviewCredentials & { applicationId: string; expiresAt: number }) | null = null;

export default {
    getPreviewSecret: async (applicationId: string): Promise<PreviewCredentials | null> => {
        try {
            if (!applicationId) return null;
            const now = Date.now();
            if (cached && cached.applicationId === applicationId && cached.expiresAt > now + 5000) {
                return { secret: cached.secret, kid: cached.kid };
            }
            const axiosOption: any = Object.assign({}, getCommonHeaderOptions());
            axiosOption.data = {};
            const res = await ApiClient.post(PREVIEW_SECRET_PATH(applicationId), axiosOption);
            const data = (res && (res as any).data) || res;
            const secret = data && data.secret;
            if (!secret) return null;
            const kid = typeof data.kid === 'string' && data.kid ? data.kid : null;
            const expiresAt = data.expires_at
                ? new Date(data.expires_at).getTime()
                : now + 5 * 60 * 1000;
            cached = { applicationId, secret, kid, expiresAt };
            return { secret, kid };
        } catch (error) {
            Logger.warn(
                `Could not fetch theme preview secret; sending preview request unsigned. (${error && error.message ? error.message : error})`,
            );
            return null;
        }
    },

    // test seam
    _clearCache: () => { cached = null; },
};
