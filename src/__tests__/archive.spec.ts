import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { archiveFolder, extractArchive, extractZip } from '../helper/archive';

/**
 * Builds a minimal valid raw ZIP buffer containing a single stored entry with
 * an arbitrary unsanitized fileName (e.g. "../../escaped.txt") and optional Unix mode.
 */
function buildRawZipBuffer(
    entryName: string,
    content: Buffer | string,
    unixMode: number = 0o100644,
): Buffer {
    const nameBuf = Buffer.from(entryName, 'utf8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const crc = zlib.crc32(dataBuf) >>> 0;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(0, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(dataBuf.length, 18);
    lfh.writeUInt32LE(dataBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    const localRecord = Buffer.concat([lfh, nameBuf, dataBuf]);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE((3 << 8) | 20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0, 8);
    cdh.writeUInt16LE(0, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(dataBuf.length, 20);
    cdh.writeUInt32LE(dataBuf.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE((unixMode << 16) >>> 0, 38);
    cdh.writeUInt32LE(0, 42);

    const centralRecord = Buffer.concat([cdh, nameBuf]);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(centralRecord.length, 12);
    eocd.writeUInt32LE(localRecord.length, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([localRecord, centralRecord, eocd]);
}

describe('ZIP extraction on Node 26 (yauzl@3)', () => {
    let tmpDir: string;

    beforeEach(async () => {
        tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fdk-cli-archive-test-'));
    });

    afterEach(async () => {
        await fs.remove(tmpDir);
    });

    it('extracts archives with large compressed entries without deadlocking on Node 26', async () => {
        const fixtureZip = path.resolve(
            __dirname,
            'fixtures/example-extension-javascript-main.zip',
        );
        const dest = path.join(tmpDir, 'extracted');

        await extractZip(fixtureZip, dest);

        const lodashPath = path.join(
            dest,
            'example-extension-javascript-main/node_modules/lodash/lodash.js',
        );
        const stat = await fs.stat(lodashPath);
        expect(stat.size).toBe(544098);
    });

    it('round-trips archiveFolder and extractArchive with large files and nested dotfiles', async () => {
        const src = path.join(tmpDir, 'theme-src');
        const out = path.join(tmpDir, 'out');
        const unpacked = path.join(tmpDir, 'unpacked');
        await fs.ensureDir(path.join(src, 'nested'));
        await fs.writeFile(path.join(src, '.env.sample'), 'KEY=VALUE');
        await fs.writeFile(path.join(src, 'nested', 'bundle.js'), 'A'.repeat(250_000));

        await archiveFolder({
            srcFolder: src,
            destFolder: out,
            zipFileName: 'roundtrip.zip',
        });

        await extractArchive({
            zipPath: path.join(out, 'roundtrip.zip'),
            destFolderPath: unpacked,
        });

        expect(await fs.readFile(path.join(unpacked, '.env.sample'), 'utf8')).toBe('KEY=VALUE');
        expect((await fs.stat(path.join(unpacked, 'nested', 'bundle.js'))).size).toBe(250_000);
    });

    it('rejects zip-slip path traversal entries', async () => {
        const maliciousZip = path.join(tmpDir, 'malicious.zip');
        await fs.writeFile(
            maliciousZip,
            buildRawZipBuffer('../../escaped.txt', 'evil'),
        );

        const dest = path.join(tmpDir, 'safe-dest');
        await expect(extractZip(maliciousZip, dest)).rejects.toThrow();
        expect(await fs.pathExists(path.join(tmpDir, 'escaped.txt'))).toBe(false);
    });

    it('rejects symlinks whose target escapes the extraction directory', async () => {
        const symlinkZip = path.join(tmpDir, 'symlink-escape.zip');
        await fs.writeFile(
            symlinkZip,
            buildRawZipBuffer('bad-link', '../../outside.txt', 0o120777),
        );

        const dest = path.join(tmpDir, 'safe-symlink-dest');
        await expect(extractZip(symlinkZip, dest)).rejects.toThrow(
            /Out of bound symlink target/,
        );
        expect(await fs.pathExists(path.join(dest, 'bad-link'))).toBe(false);
    });

    it('skips __MACOSX metadata entries cleanly', async () => {
        const macZip = path.join(tmpDir, 'macosx.zip');
        await fs.writeFile(
            macZip,
            buildRawZipBuffer('__MACOSX/._hidden', 'appledouble'),
        );

        const dest = path.join(tmpDir, 'mac-dest');
        await extractZip(macZip, dest);
        expect(await fs.pathExists(path.join(dest, '__MACOSX'))).toBe(false);
    });
});
