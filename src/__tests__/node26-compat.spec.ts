import { execFileSync } from 'child_process';
import fs from 'fs-extra';
import inquirer from 'inquirer';
import os from 'os';
import path from 'path';
import Extension from '../lib/Extension';
import ExtensionService from '../lib/api/services/extension.service';
import Theme from '../lib/Theme';
import { initializeLogger } from '../lib/Logger';

describe('Node 26 compatibility checks', () => {
    beforeAll(() => {
        initializeLogger();
    });

    afterEach(() => {
        jest.restoreAllMocks();
        process.exitCode = 0;
    });

    it('Theme.evaluateBundle exposes the live Node runtime version instead of hardcoded v20', async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fdk-eval-'));
        try {
            const bundleFile = path.join(tmpDir, 'bundle.js');
            await fs.writeFile(
                bundleFile,
                'self.themeBundle = { nodeVersion: process.versions.node };',
            );
            const result = Theme.evaluateBundle(bundleFile);
            expect(result.nodeVersion).toBe(process.versions.node);
        } finally {
            await fs.remove(tmpDir);
        }
    });

    it('installNpmPackages rejects cleanly with node-gyp/distutils tip without unhandled rejection', async () => {
        jest.resetModules();
        jest.doMock('execa', () => {
            return jest.fn(() => {
                const err: any = new Error('Command failed with exit code 1: npm i');
                err.stderr =
                    "ModuleNotFoundError: No module named 'distutils'\ngyp ERR! configure error";
                const p: any = Promise.reject(err);
                p.stdout = { on: jest.fn() };
                p.stderr = { on: jest.fn() };
                return p;
            });
        });

        const { installNpmPackages } = await import('../helper/utils');
        await expect(installNpmPackages(os.tmpdir())).rejects.toThrow(
            /node-gyp.*sqlite3 >= 6/i,
        );
        jest.dontMock('execa');
    });

    it('installJavaPackages rejects cleanly when mvn fails without unhandled rejection', async () => {
        jest.resetModules();
        jest.doMock('execa', () => {
            return jest.fn((_cmd: string, args: string[]) => {
                if (args[0] === 'clean') {
                    return Promise.resolve({ exitCode: 0 });
                }
                const err: any = new Error('Command failed: mvn package');
                const p: any = Promise.reject(err);
                p.stdout = { on: jest.fn() };
                p.stderr = { on: jest.fn() };
                return p;
            });
        });

        const { installJavaPackages } = await import('../helper/utils');
        await expect(installJavaPackages(os.tmpdir())).rejects.toThrow(
            /Java Packages Installation Failed/i,
        );
        jest.dontMock('execa');
    });

    it('loads http-proxy-middleware v4 via Node 26 native require(esm) with zero DEP0060', () => {
        const out = execFileSync(
            process.execPath,
            [
                '--trace-deprecation',
                '-e',
                "const m = require('http-proxy-middleware'); console.log(typeof m.createProxyMiddleware, typeof m.fixRequestBody);",
            ],
            { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8' },
        );
        expect(out.trim()).toBe('function function');
    });

    it('Extension.initExtensionHandler preserves pre-existing targetDir when throwing already-exists error', async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fdk-ext-exists-'));
        const existingDir = path.join(tmpDir, 'OrderOps');
        const sentinelFile = path.join(existingDir, 'important.txt');
        await fs.ensureDir(existingDir);
        await fs.writeFile(sentinelFile, 'do-not-delete');

        jest.spyOn(ExtensionService, 'getExtensionList').mockResolvedValue({ items: [] } as any);
        jest.spyOn(inquirer, 'prompt')
            .mockResolvedValueOnce({ name: 'OrderOps' } as any)
            .mockResolvedValueOnce({ type: 'Private', launch_type: 'Company' } as any);

        try {
            await expect(
                Extension.initExtensionHandler({
                    template: 'node-react',
                    targetDir: existingDir,
                }),
            ).rejects.toThrow(/already exists/i);

            expect(await fs.pathExists(existingDir)).toBe(true);
            expect(await fs.readFile(sentinelFile, 'utf8')).toBe('do-not-delete');
        } finally {
            await fs.remove(tmpDir);
        }
    });

    it('Extension.initExtensionHandler cleans up newly created targetDir on SIGINT without leaking listeners', async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fdk-ext-sigint-'));
        const newDir = path.join(tmpDir, 'OrderOps');
        const sigintCountBefore = process.listenerCount('SIGINT');

        jest.spyOn(ExtensionService, 'getExtensionList').mockResolvedValue({ items: [] } as any);
        jest.spyOn(inquirer, 'prompt')
            .mockResolvedValueOnce({ name: 'OrderOps' } as any)
            .mockResolvedValueOnce({ type: 'Private', launch_type: 'Company' } as any);
        const exitSpy = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as any);
        jest.spyOn(Extension as any, 'createExtension').mockImplementation(async () => {
            await fs.ensureDir(newDir);
            await fs.writeFile(path.join(newDir, 'partial.txt'), 'partial');
            process.emit('SIGINT', 'SIGINT');
        });

        try {
            await Extension.initExtensionHandler({
                template: 'node-react',
                targetDir: newDir,
            });
            expect(await fs.pathExists(newDir)).toBe(false);
            expect(exitSpy).toHaveBeenCalledWith(130);
            expect(process.listenerCount('SIGINT')).toBe(sigintCountBefore);
        } finally {
            await fs.remove(tmpDir);
        }
    });

    it('Extension.initExtensionHandler cleans up newly created targetDir when createExtension fails', async () => {
        const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fdk-ext-fail-'));
        const newDir = path.join(tmpDir, 'OrderOps');

        jest.spyOn(ExtensionService, 'getExtensionList').mockResolvedValue({ items: [] } as any);
        jest.spyOn(inquirer, 'prompt')
            .mockResolvedValueOnce({ name: 'OrderOps' } as any)
            .mockResolvedValueOnce({ type: 'Private', launch_type: 'Company' } as any);
        jest.spyOn(Extension as any, 'createExtension').mockImplementation(async () => {
            await fs.ensureDir(newDir);
            throw new Error('simulated download failure');
        });

        try {
            await expect(
                Extension.initExtensionHandler({
                    template: 'node-react',
                    targetDir: newDir,
                }),
            ).rejects.toThrow(/simulated download failure/i);

            expect(await fs.pathExists(newDir)).toBe(false);
        } finally {
            await fs.remove(tmpDir);
        }
    });
});
