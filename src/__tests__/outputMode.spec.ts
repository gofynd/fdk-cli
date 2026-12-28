import { isMachineReadableOutput, writeNotice } from '../helper/outputMode';

const argv = (...args: string[]) => ['node', 'fdk', ...args];

describe('outputMode', () => {
    let stderrSpy: jest.SpyInstance;

    beforeEach(() => {
        stderrSpy = jest
            .spyOn(process.stderr, 'write')
            .mockImplementation(() => true);
    });

    afterEach(() => {
        stderrSpy.mockRestore();
    });

    describe('isMachineReadableOutput', () => {
        it('is true for --raw and --json', () => {
            expect(
                isMachineReadableOutput(
                    argv('graphql', 'introspection-token', '--raw'),
                ),
            ).toBe(true);
            expect(
                isMachineReadableOutput(
                    argv('graphql', 'introspection-token', '--json'),
                ),
            ).toBe(true);
        });

        it('is false for normal commands', () => {
            expect(
                isMachineReadableOutput(argv('graphql', 'introspection-token')),
            ).toBe(false);
            expect(isMachineReadableOutput(argv('theme', 'serve'))).toBe(false);
        });

        it('ignores the node and script paths', () => {
            expect(isMachineReadableOutput(['--raw', '--json'])).toBe(false);
        });
    });

    describe('writeNotice', () => {
        it('writes to stderr, not stdout, with --raw', () => {
            const print = jest.fn();
            writeNotice('A new version is available', print, argv('graphql', 'introspection-token', '--raw'));
            expect(print).not.toHaveBeenCalled();
            expect(stderrSpy).toHaveBeenCalledWith('A new version is available\n');
        });

        it('writes to stderr with --json', () => {
            const print = jest.fn();
            writeNotice('Bypassing SSL verification', print, argv('graphql', 'introspection-token', '--json'));
            expect(print).not.toHaveBeenCalled();
            expect(stderrSpy).toHaveBeenCalledWith('Bypassing SSL verification\n');
        });

        it('uses the normal printer for other commands', () => {
            const print = jest.fn();
            writeNotice('Using CA file from /tmp/ca.pem', print, argv('theme', 'serve'));
            expect(print).toHaveBeenCalledWith('Using CA file from /tmp/ca.pem');
            expect(stderrSpy).not.toHaveBeenCalled();
        });
    });
});
