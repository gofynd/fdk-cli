import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream/promises';
import archiver from 'archiver';
import yauzl, { Entry, ZipFile } from 'yauzl';
import { createDirectory } from './file.utils';
import { ZIP_FILE_MODES, ZIP_MACOS_METADATA_PREFIX } from './constants';
import Logger from '../lib/Logger';

function openZip(zipPath: string): Promise<ZipFile> {
    return new Promise((resolve, reject) => {
        yauzl.open(zipPath, { lazyEntries: true, autoClose: true }, (err, zipfile) => {
            if (err || !zipfile) {
                return reject(err || new Error(`Failed to open ZIP file: ${zipPath}`));
            }
            resolve(zipfile);
        });
    });
}

function openEntryReadStream(zipfile: ZipFile, entry: Entry): Promise<NodeJS.ReadableStream> {
    return new Promise((resolve, reject) => {
        zipfile.openReadStream(entry, (err, readStream) => {
            if (err || !readStream) {
                return reject(err || new Error(`Failed to open stream for entry: ${entry.fileName}`));
            }
            resolve(readStream);
        });
    });
}

function readStreamToString(readStream: NodeJS.ReadableStream): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        readStream.on('data', (chunk) => {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        readStream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        readStream.on('error', reject);
    });
}

function isWithinDirectory(baseDir: string, targetPath: string): boolean {
    const relative = path.relative(baseDir, targetPath);
    return (
        relative === '' ||
        (!relative.startsWith('..') && !path.isAbsolute(relative))
    );
}

function getExtractedMode(entryMode: number, isDir: boolean): number {
    let mode = entryMode;
    if (mode === 0) {
        mode = isDir ? ZIP_FILE_MODES.DEFAULT_DIR_MODE : ZIP_FILE_MODES.DEFAULT_FILE_MODE;
    }
    return mode & ZIP_FILE_MODES.PERMISSION_MASK;
}

export async function extractZip(zipPath: string, targetDir: string): Promise<void> {
    const absTargetDir = path.isAbsolute(targetDir) ? targetDir : path.resolve(targetDir);
    await fs.promises.mkdir(absTargetDir, { recursive: true });
    const canonicalTargetDir = await fs.promises.realpath(absTargetDir);

    const zipfile = await openZip(zipPath);

    return new Promise<void>((resolve, reject) => {
        let settled = false;
        const finishError = (err: Error) => {
            if (settled) return;
            settled = true;
            try {
                if (zipfile.isOpen) zipfile.close();
            } catch (_) {
                // ignore close errors during cleanup
            }
            reject(err);
        };
        const finishSuccess = () => {
            if (settled) return;
            settled = true;
            resolve();
        };

        zipfile.on('error', finishError);
        zipfile.on('close', finishSuccess);
        zipfile.on('end', () => {
            if (!zipfile.isOpen) {
                finishSuccess();
            }
        });

        zipfile.on('entry', async (entry: Entry) => {
            if (settled) return;

            if (entry.fileName.startsWith(ZIP_MACOS_METADATA_PREFIX)) {
                zipfile.readEntry();
                return;
            }

            try {
                const destPath = path.resolve(canonicalTargetDir, entry.fileName);
                if (!isWithinDirectory(canonicalTargetDir, destPath)) {
                    throw new Error(
                        `Out of bound path "${destPath}" found while processing file ${entry.fileName}`,
                    );
                }

                const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
                const isSymlink = (mode & ZIP_FILE_MODES.IFMT) === ZIP_FILE_MODES.IFLNK;
                const madeBy = entry.versionMadeBy >>> 8;
                const isDir =
                    (mode & ZIP_FILE_MODES.IFMT) === ZIP_FILE_MODES.IFDIR ||
                    entry.fileName.endsWith('/') ||
                    (madeBy === 0 && entry.externalFileAttributes === 16);

                const procMode = getExtractedMode(mode, isDir);
                const parentDir = isDir ? destPath : path.dirname(destPath);

                await fs.promises.mkdir(parentDir, {
                    recursive: true,
                    ...(isDir ? { mode: procMode } : {}),
                });

                const canonicalParentDir = await fs.promises.realpath(parentDir);
                if (!isWithinDirectory(canonicalTargetDir, canonicalParentDir)) {
                    throw new Error(
                        `Out of bound path "${canonicalParentDir}" found while processing file ${entry.fileName}`,
                    );
                }

                if (isDir) {
                    zipfile.readEntry();
                    return;
                }

                const readStream = await openEntryReadStream(zipfile, entry);
                if (isSymlink) {
                    const linkTarget = await readStreamToString(readStream);
                    const resolvedLinkTarget = path.resolve(path.dirname(destPath), linkTarget);
                    if (!isWithinDirectory(canonicalTargetDir, resolvedLinkTarget)) {
                        throw new Error(
                            `Out of bound symlink target "${linkTarget}" found while processing file ${entry.fileName}`,
                        );
                    }
                    await fs.promises.symlink(linkTarget, destPath);
                } else {
                    await pipeline(
                        readStream,
                        fs.createWriteStream(destPath, { mode: procMode }),
                    );
                }

                zipfile.readEntry();
            } catch (err) {
                finishError(err as Error);
            }
        });

        zipfile.readEntry();
    });
}
export function archiveFolder({ srcFolder, destFolder, zipFileName }) {
    return new Promise((resolve, reject) => {
        let filePath = path.resolve(process.cwd(), destFolder, zipFileName);
        // clear previous build archive
        const archiveExists = fs.existsSync(filePath);

        if (archiveExists) {
            fs.unlinkSync(filePath);
        }

        if (!fs.existsSync(path.resolve(process.cwd(), destFolder))) {
            fs.mkdirSync(path.resolve(process.cwd(), destFolder));
        }

        const output = fs.createWriteStream(filePath);
        const archive = archiver('zip', {
            zlib: { level: 9 }, // Sets the compression level.
        });

        archive.on('warning', function (err) {
            console.log(err);
            Logger.warn(err.message);
            if (err.code === 'ENOENT') {
                // log warning
            } else {
                // throw error
                throw err;
            }
        });

        output.on('close', function () {
            resolve(true);
        });

        archive.on('error', function (err) {
            Logger.error(err.message);
            reject(err);
        });

        archive.pipe(output);
        archive.directory(path.resolve(process.cwd(), srcFolder), false);
        archive.finalize();
    });
}

export async function extractArchive({ zipPath, destFolderPath }) {
    try {
        createDirectory(destFolderPath, false);
        await extractZip(zipPath, destFolderPath);
        return true;
    } catch (e) {
        Logger.error(e.message);
        throw e;
    }
}
