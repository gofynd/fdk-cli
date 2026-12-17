#!/usr/bin/env node

'use strict';

const chalk = require('chalk');

const currentNodeVersion = process.versions.node;
const [major, minor] = currentNodeVersion.split('.').map(Number);
const minCompatibleMajor = 22;
const minCompatibleMinor = 15;
const minCompatibleVersion = `${minCompatibleMajor}.${minCompatibleMinor}.0`;

const bootstrap = async () => {
    const { init, parseCommands } = require('../dist/fdk');
    const program = await init('fdk');
    parseCommands();
    return program;
};
if (
    major < minCompatibleMajor ||
    (major === minCompatibleMajor && minor < minCompatibleMinor)
) {
    console.error(
        chalk.red(
            `It looks like you're using an older version of Node.js ${currentNodeVersion}. Please upgrade to version ${minCompatibleVersion} or higher to use this tool.`,
        ),
    );
    process.exit(1);
}

bootstrap();
