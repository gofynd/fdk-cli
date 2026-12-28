/**
 * Some commands print output that scripts capture, for example
 * `TOKEN=$(fdk graphql introspection-token --raw)`.
 *
 * fdk prints notices before every command (new-version box, CA file and SSL
 * notes). With --raw or --json those notices go to stderr, so the captured
 * stdout holds only the command's own output. They still show in the terminal.
 */
export function isMachineReadableOutput(argv: string[] = process.argv): boolean {
    const args = argv.slice(2);
    return args.includes('--raw') || args.includes('--json');
}

export function writeNotice(
    message: string,
    print: (message: string) => void,
    argv: string[] = process.argv,
): void {
    if (isMachineReadableOutput(argv)) {
        process.stderr.write(`${message}\n`);
        return;
    }
    print(message);
}
