// CommandError constructor sets process.exitCode = 1 for CLI exits.
// Under Jest --runInBand, tests that assert a CommandError is thrown must not
// leave process.exitCode = 1 behind and fail an otherwise passing test run.
afterEach(() => {
    process.exitCode = 0;
});
