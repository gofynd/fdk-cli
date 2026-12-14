import fs from 'fs';
import os from 'os';
import path from 'path';
import Logger from '../lib/Logger';

/**
 * TEMPORARY debugging aid (WS2) — remove before publishing the CLI.
 *
 * When FDK_DUMP_PREVIEW_CURL is set, writes the exact signed storefront preview POST
 * as a curl command (importable into Postman) plus the raw body, to
 *   <os.tmpdir()>/fdk-preview-dump/
 * The body is JSON.stringify(body): the same bytes the CLI signs and axios sends.
 *
 * Replay rules (enforced by the scattershot edge):
 *  - x-fp-date must be within PREVIEW_SIG_SKEW_SECONDS (default 300s) of the edge clock.
 *  - Any change to method, path, query, host, x-fp-* headers or body => `mismatch`.
 * `cookie` is omitted: it is not part of the signature and holds browser session cookies.
 */
const OMIT_HEADERS = new Set(['cookie']);
const SKEW_SECONDS = 300;

// A debugging aid must never break `fdk theme serve`, even if logging itself throws.
const safeLog = (level: 'info' | 'warn', msg: string): void => {
    try { Logger[level](msg); } catch (e) { /* ignore */ }
};

// POSIX single-quote: safe for any byte except NUL; Postman's curl importer accepts it.
const shq = (s: string): string => `'${String(s).replace(/'/g, `'\\''`)}'`;

function validUntil(fpDate?: string): string {
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(fpDate || '');
    if (!m) return 'unknown (no x-fp-date: request is unsigned)';
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + SKEW_SECONDS * 1000;
    return new Date(t).toISOString();
}

export function dumpPreviewCurl(
    url: string,
    headers: Record<string, any>,
    body: unknown,
): string | null {
    if (!process.env.FDK_DUMP_PREVIEW_CURL) return null;
    try {
        const dir = path.join(os.tmpdir(), 'fdk-preview-dump');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const raw = JSON.stringify(body);
        const sent = Object.entries(headers).filter(
            ([k, v]) => v !== undefined && v !== null && v !== '' && !OMIT_HEADERS.has(k.toLowerCase()),
        );
        const until = validUntil(headers['x-fp-date']);
        const cmd = [
            `# fdk theme serve preview POST — signature valid until ${until}`,
            '# Postman: Import > Raw text > paste the curl below. Do not edit body/headers.',
            [
                `curl --include --request POST ${shq(url)}`,
                ...sent.map(([k, v]) => `  --header ${shq(`${k}: ${v}`)}`),
                `  --data-raw ${shq(raw)}`,
            ].join(' \\\n'),
            '',
        ].join('\n');

        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const write = (name: string, data: string) =>
            fs.writeFileSync(path.join(dir, name), data, { mode: 0o600 });
        write(`preview-${stamp}.curl.sh`, cmd);
        write(`preview-${stamp}.body.json`, raw);
        write('latest.curl.sh', cmd);
        write('latest.body.json', raw);

        const file = path.join(dir, 'latest.curl.sh');
        safeLog('info', `[preview-dump] ${file} (${raw.length} bytes body, signature valid until ${until})`);
        return file;
    } catch (error) {
        safeLog('warn', `[preview-dump] could not write dump: ${error && error.message ? error.message : error}`);
        return null;
    }
}
