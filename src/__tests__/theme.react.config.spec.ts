import createBaseWebpackConfig from '../helper/theme.react.config';

const themeWebpackConfig = (output = {}) => () => ({
    entry: { themeBundle: ['./theme/index.jsx'] },
    output,
});

const getConfig = (NODE_ENV: string, themeOutput = {}) =>
    createBaseWebpackConfig(
        {
            NODE_ENV,
            buildPath: '/tmp/fdk-test-build',
            assetBasePath: 'https://cdn.example.com/assets',
            imageCdnUrl: 'https://cdn.example.com/images',
            isHMREnabled: false,
        },
        themeWebpackConfig(themeOutput),
    )[0];

describe('React theme webpack config: unique asset names', () => {
    it('sets a new hashSalt on every production build', () => {
        const first = getConfig('production').output.hashSalt;
        const second = getConfig('production').output.hashSalt;
        expect(typeof first).toBe('string');
        expect(first.length).toBeGreaterThan(0);
        expect(first).not.toBe(second);
    });

    it('keeps the file name patterns unchanged', () => {
        const { output } = getConfig('production');
        expect(output.filename).toBe('themeBundle.[contenthash].umd.js');
        expect(output.chunkFilename).toBe(
            '[name].themeBundle.[contenthash].umd.js',
        );
        expect(output.assetModuleFilename).toBe('[contenthash][ext]');
    });

    it('overrides a hashSalt set in the theme webpack config', () => {
        const { output } = getConfig('production', { hashSalt: 'fixed' });
        expect(output.hashSalt).not.toBe('fixed');
    });

    it('does not salt local (serve) builds', () => {
        expect(getConfig('development').output.hashSalt).toBeUndefined();
    });
});
