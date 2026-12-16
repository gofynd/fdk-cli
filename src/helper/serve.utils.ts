import path from 'path';
import fs from 'fs';
import Logger, { COMMON_LOG_MESSAGES } from '../lib/Logger';
import axios from 'axios';
import * as cheerio from 'cheerio';
import express from 'express';
import _ from 'lodash';
import { SourceMapConsumer } from 'source-map';
import { getActiveContext, parseBundleFilename } from './utils';
import urlJoin from 'url-join';
import { parse as stackTraceParser } from 'stacktrace-parser';
import Theme from '../lib/Theme';
import glob from 'glob';
import detect from 'detect-port';
import chalk from 'chalk';
import cors from 'cors';
import UploadService, {
    getUniqueFileName,
} from '../lib/api/services/upload.service';
import Configstore, { CONFIG_KEYS } from '../lib/Config';
import { addSignatureFn } from '../lib/api/helper/interceptors';
import ThemePreviewService from '../lib/api/services/theme-preview.service';
import { buildPreviewSignatureHeaders } from './preview-signature';
import { dumpPreviewCurl } from './preview-dump'; // TEMP debugging aid
const { transformRequest } = axios.defaults;
import webpackDevMiddleware from 'webpack-dev-middleware';
import webpackHotMiddleware from 'webpack-hot-middleware';
import webpack from 'webpack';
import createBaseWebpackConfig from '../helper/theme.react.config';
import CommandError from '../lib/CommandError';
import Debug from '../lib/Debug';
import { SupportedFrameworks } from '../lib/ExtensionSection';
import https from 'https';
import Tunnel from '../lib/Tunnel';
import { DEFAULT_LOCALE } from './constants';
const packageJSON = require('../../package.json');

const BUILD_FOLDER = './.fdk/dist';
const SERVE_BUILD_FOLDER = './.fdk/distServed';
let port = 5001;
let sockets = [];
let publicCache = {};
// Identifies the request as originating from the CLI. Kept separate from
// `headers` so it can be attached to non-JSON requests (static assets, proxied
// traffic) without forcing a JSON Content-Type/Accept on them.
const cliHeaders = {
    'x-fp-cli': `${packageJSON.version}`,
};
let headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...cliHeaders,
};

export function reload() {
    sockets.forEach((s) => {
        s.emit('reload');
    });
}

export function getLocalBaseUrl() {
    return 'http://127.0.0.1';
}

export function getFullLocalUrl(port) {
    return `${getLocalBaseUrl()}:${port}`;
}

// WS2: build the x-fp-date/x-fp-signature headers for a storefront preview POST so
// the scattershot edge can authenticate it. Fail-open: returns {} (send unsigned) if
// no preview secret is available, so a region without the new skywarp endpoint — or
// an edge still in off/shadow — keeps working. `bodyObj` MUST be the object axios
// serializes (we sign JSON.stringify(bodyObj) to match the wire bytes).
async function previewSignatureHeaders(urlStr, bodyObj, applicationId) {
    try {
        const creds = await ThemePreviewService.getPreviewSecret(applicationId);
        if (!creds) return {};
        const u = new URL(urlStr);
        // Returns x-fp-date + x-fp-signature (+ x-fp-preview-kid when skywarp issued
        // one); both callers spread these into the request headers as-is.
        return buildPreviewSignatureHeaders(creds.secret, {
            method: 'POST',
            host: u.host,
            path: u.pathname + u.search,
            body: JSON.stringify(bodyObj),
            headers: { 'x-fp-cli': `${packageJSON.version}` },
            kid: creds.kid,
        });
    } catch (err) {
        Logger.warn(
            `Preview request will be sent unsigned: ${err && err.message ? err.message : err}`,
        );
        return {};
    }
}

export function getPort(port) {
    return detect(port);
}

function createPreProxyMiddleware(
    currentDomain: string,
    options: any,
    withSignature: boolean,
) {
    return async (req, res, next) => {
        // generating new signature for proxy server
        req.transformRequest = transformRequest;

        // Rewrite `/service` to `/api/service`
        if (req.originalUrl.startsWith('/service')) {
            req.originalUrl = req.originalUrl.replace(
                '/service',
                '/api/service',
            );
        }

        req.url = req.originalUrl;
        req.baseURL = currentDomain;

        // don't send body for GET request
        if (!_.isEmpty(req.body)) {
            req.data = req.body;
        }

        const url = new URL(currentDomain);
        req.headers.host = url.host;
        Object.assign(req.headers, cliHeaders);

        // Add signature headers only if required
        if (withSignature) {
            const config = await addSignatureFn(options)(req);
            req.headers['x-fp-signature'] = config.headers['x-fp-signature'];
            req.headers['x-fp-date'] = config.headers['x-fp-date'];
        } else {
            delete req.headers['x-fp-signature'];
            delete req.headers['x-fp-date'];
        }
        next();
    };
}

function applyProxy(app: any) {
    const { createProxyMiddleware, fixRequestBody } = require('http-proxy-middleware');
    const currentContext = getActiveContext();
    const currentDomain = `https://${currentContext.domain}`;
    let httpsAgent;

    if (process.env.FDK_EXTRA_CA_CERTS) {
        // Load the VPN's CA certificate
        const ca = fs.readFileSync(process.env.FDK_EXTRA_CA_CERTS);
        // Create an HTTPS agent with the CA certificate
        httpsAgent = { ca };
    }
    if (process.env.FDK_SSL_NO_VERIFY == 'true') {
        httpsAgent = { rejectUnauthorized: false };
    }
    if (httpsAgent) {
        httpsAgent = new https.Agent(httpsAgent);
    }
    const options = {
        target: currentDomain, // target host
        changeOrigin: true, // needed for virtual hosted sites
        cookieDomainRewrite: '127.0.0.1', // rewrite cookies to localhost
        on: {
            proxyReq: fixRequestBody,
            error: (error) => Logger.error(error),
        },
        agent: httpsAgent,
    };

    // proxy to solve CORS issue
    const corsProxy = createProxyMiddleware(options);

    // Middleware with signature regeneration
    const withSignatureMiddleware = createPreProxyMiddleware(
        currentDomain,
        options,
        true,
    );
    app.use(['/service', '/ext'], withSignatureMiddleware, corsProxy);

    // Middleware without signature regeneration
    const withoutSignatureMiddleware = createPreProxyMiddleware(
        currentDomain,
        options,
        false,
    );
    app.use(['/cdn'], withoutSignatureMiddleware, corsProxy);
}

async function setupServer({ domain }) {
    const currentContext = getActiveContext();
    const app = express();
    const server = require('http').createServer(app);
    const io = require('socket.io')(server);

    io.on('connection', function (socket) {
        sockets.push(socket);
        socket.on('disconnect', function () {
            sockets = sockets.filter((s) => s !== socket);
        });
    });

    // parse application/x-www-form-urlencoded
    app.use(express.json());

    app.get('/_healthz', (req, res) => {
        res.json({ ok: 'ok' });
    });

    return { currentContext, app, server, io };
}

async function requestToOriginalSource(req, res, domain, themeId) {
    Debug('Requesting to original source...');
    const url = req.path;
    if (publicCache[url]) {
        for (const [key, value] of Object.entries(publicCache[url].headers)) {
            res.header(key, `${value}`);
        }
        return res.send(publicCache[url].body);
    }
    try {
        const networkRes = await axios.get(
            urlJoin(domain, url, `?themeId=${themeId}`),
            { headers: cliHeaders },
        );
        publicCache[url] = publicCache[url] || {};
        publicCache[url].body = networkRes.data;
        publicCache[url].headers = networkRes.headers;
        res.set(publicCache[url].headers);
        return res.send(publicCache[url].body);
    } catch (error) {
        // If there's an error, pass it to the client
        if (error?.response) {
            // If there is a response from the server
            res.status(error?.response?.status).send(error?.response?.data);
        } else if (error?.request) {
            // If the request was made but no response was received
            res.status(500).send('No response from server');
        } else {
            // If an error occurred while setting up the request
            res.status(500).send('Error: ' + error.message);
        }
    }
}

export async function startServer({ domain, host, isSSR, port }) {
    const { currentContext, app, server, io } = await setupServer({ domain });

    applyProxy(app);

    app.use(express.static(path.resolve(process.cwd(), SERVE_BUILD_FOLDER)));
    app.get(['/__webpack_hmr', '/manifest.json'], async (req, res, next) => {
        return res.end();
    });
    app.get('/*', async (req, res) => {
        // If browser is not requesting for html page (it can be file, API call, etc...), then fetch and send requested data directly from source
        const acceptHeader = req.get('Accept');
        if (
            (acceptHeader && !acceptHeader.includes('text/html')) ||
            req.path.includes('/public') ||
            req.path.includes('/cdn')
        ) {
            // while text/html is a commonly included type, it's not a strict requirement for all browsers to include it in their Accept headers for HTML page requests.
            return await requestToOriginalSource(
                req,
                res,
                domain,
                currentContext.theme_id,
            );
        }

        const BUNDLE_PATH = path.join(
            process.cwd(),
            path.join('.fdk', 'distServed', 'themeBundle.common.js'),
        );
        if (!fs.existsSync(BUNDLE_PATH))
            return res.sendFile(
                path.join(__dirname, '../../', '/dist/helper', '/loader.html'),
            );
        if (req.originalUrl == '/favicon.ico' || req.originalUrl == '/.webp') {
            return res.status(404).send('Not found');
        }

        const jetfireUrl = new URL(urlJoin(domain, req.originalUrl));
        jetfireUrl.searchParams.set('themeId', currentContext.theme_id);
        let themeUrl = '';
        try {
            if (isSSR) {
                const BUNDLE_PATH = path.join(
                    process.cwd(),
                    '/.fdk/distServed/themeBundle.common.js',
                );
                const User = Configstore.get(CONFIG_KEYS.AUTH_TOKEN);
                // If AUTH_TOKEN not available then this command won't execute
                // but sometime it may happen that development is going on and auth token gets expired
                // in that case API will give 401 error and AUTH_TOKEN from config will be removed
                // if before code exits, if any request comes here then we need to check if it is exist or not
                if (!User) {
                    throw new CommandError(
                        COMMON_LOG_MESSAGES.RequireAuth,
                        '401',
                    );
                }
                themeUrl = (
                    await UploadService.uploadFile(
                        BUNDLE_PATH,
                        'fdk-cli-dev-files',
                        getUniqueFileName(BUNDLE_PATH, User.current_user._id),
                    )
                ).complete.cdn.url;
            } else {
                jetfireUrl.searchParams.set('__csr', 'true');
            }
            // Bundle directly passed on with POST request body.
            const jetfireBody = {
                theme_url: themeUrl,
                domain: getFullLocalUrl(port),
            };
            const jetfireSig = await previewSignatureHeaders(
                jetfireUrl.toString(), jetfireBody, currentContext.application_id,
            );
            const { data: html }: { data: string } = await axios({
                method: 'POST',
                url: jetfireUrl.toString(),
                headers: { ...headers, ...jetfireSig },
                data: jetfireBody,
            });

            let $ = cheerio.load(html);
            $('head').prepend(`
					<script src="https://cdnjs.cloudflare.com/ajax/libs/socket.io/2.3.0/socket.io.js"></script>
					<script>
					var socket = io();
					console.log('Initialized sockets')
					socket.on('reload',function(){
						location.reload();
					});
					</script>
				`);
            $('head').append(`
					<script>
						if(window.env) {
							window.env.SENTRY_DSN='';
							window.env.SENTRY_ENVIRONMENT='development';
						}
					</script>
				`);

            const umdJsInitial = $('link[data-umdjs-cli-source="initial"]');
            umdJsInitial.after(
                `<script type="text/javascript" src="${urlJoin(
                    getFullLocalUrl(port),
                    'themeBundle.umd.js',
                )}"></script>`,
            );
            const umdJsAssests = glob
                .sync(`${Theme.SERVE_BUILD_FOLDER}/themeBundle.umd.**.js`)
                .filter((x) => !x.includes('.min.'));
            umdJsAssests.forEach((umdJsLink) => {
                umdJsInitial.after(
                    `<script type="text/javascript" src="${urlJoin(
                        getFullLocalUrl(port),
                        umdJsLink.replace('./.fdk/distServed/', ''),
                    )}"></script>`,
                );
            });

            const cssAssests = glob.sync(`${Theme.SERVE_BUILD_FOLDER}/**.css`);
            const cssInitial = $('link[data-css-cli-source="initial"]');
            cssAssests.forEach((cssLink) => {
                cssInitial.after(
                    `<link rel="stylesheet" href="${urlJoin(
                        getFullLocalUrl(port),
                        cssLink.replace('./.fdk/distServed/', ''),
                    )}"></link>`,
                );
            });
            res.send($.html());
        } catch (e) {
            if (e?.response && e?.response?.status == 504) {
                res.redirect(req.originalUrl);
            } else if (e?.response && e?.response?.status == 500) {
                try {
                    Logger.error(e.response.data);
                    let errorString = e.response.data
                        .split('\n')
                        .find((line) => line.trim().length > 0);
                    errorString = `<h3><b>${errorString}</b></h3>`;
                    const mapContent = JSON.parse(
                        fs.readFileSync(
                            `${SERVE_BUILD_FOLDER}/themeBundle.common.js.map`,
                            { encoding: 'utf8', flag: 'r' },
                        ),
                    );
                    const smc = await new SourceMapConsumer(mapContent);
                    const stack = stackTraceParser(e.response.data);
                    stack?.forEach(({ methodName, lineNumber, column }) => {
                        try {
                            if (lineNumber == null || lineNumber < 1) {
                                errorString += `<p>      at  <strong>${
                                    methodName || ''
                                }</strong></p>`;
                            } else {
                                const pos = smc.originalPositionFor({
                                    line: lineNumber,
                                    column,
                                });
                                if (pos && pos.line != null) {
                                    errorString += `<p>      at  <strong>${
                                        methodName || pos.name || ''
                                    }</strong> (${pos.source}:${pos.line}:${
                                        pos.column
                                    })</p>`;
                                }
                            }
                        } catch (err) {
                            console.log(`    at FAILED_TO_PARSE_LINE`);
                        }
                    });
                    res.send(
                        `<div style="padding: 10px;background: #efe2e0;color: #af2626;">${errorString}</div>`,
                    );
                } catch (e) {
                    console.log(e);
                }
            } else {
                Logger.error(e?.request?.path ?? '', e.message);
            }
        }
    });

    await new Promise((resolve, reject) => {
        server.listen(port, (err) => {
            if (err) {
                return reject(err);
            }
            Logger.info(
                `Starting starter at port -- ${port} in ${
                    isSSR ? 'SSR' : 'Non-SSR'
                } mode`,
            );
            Logger.info(`************* Using Debugging build`);
            resolve(true);
        });
    });
}

async function startTunnel(port: number) {
    try {
        const tunnelInstance = new Tunnel({
            port,
        });

        const tunnelUrl = await tunnelInstance.startTunnel();

        Logger.info(`
            Started cloudflare tunnel at ${port}: ${tunnelUrl}`);
        return {
            url: tunnelUrl,
            port,
        };
    } catch (error) {
        Logger.error(
            'Error during starting cloudflare tunnel: ' + error.message,
        );
        return;
    }
}

export async function startReactServer({ domain, host, isHMREnabled, port }) {
    const { currentContext, app, server, io } = await setupServer({ domain });

    // const { url } = await startTunnel(port);

    if (isHMREnabled) {
        let webpackConfigFromTheme = {};
        const themeWebpackConfigPath = path.join(
            process.cwd(),
            Theme.REACT_CLI_CONFIG_PATH,
        );

        if (fs.existsSync(themeWebpackConfigPath)) {
            ({ default: webpackConfigFromTheme } = await import(
                themeWebpackConfigPath
            ));
        }

        const ctx = {
            buildPath: path.resolve(process.cwd(), Theme.SERVE_BUILD_FOLDER),
            NODE_ENV: 'development',
            localThemePort: port,
            context: process.cwd(),
            isHMREnabled,
        };
        const [baseWebpackConfig] = createBaseWebpackConfig(
            ctx,
            webpackConfigFromTheme,
        );

        const compiler = webpack(baseWebpackConfig);

        app.use(
            webpackDevMiddleware(compiler, {
                publicPath: baseWebpackConfig.output.publicPath,
                serverSideRender: true,
                writeToDisk: true,
                stats: 'none',
            }),
        );

        app.use(webpackHotMiddleware(compiler));
    }
    app.use(express.static(path.resolve(process.cwd(), SERVE_BUILD_FOLDER)));

    applyProxy(app);

    app.use((request, response, next) => {
        // Filtering so that HMR file requests are not routed to skyfire pods
        if (request.url.indexOf('.hot-update.json') !== -1) {
            return response.json({ c: ['themeBundle'], r: [], m: [] });
        }
        if (request.url.indexOf('.hot-update.js') !== -1) {
            return response.send('');
        }
        if (/\.\w+$/.test(request.url) && !/^\/public/.test(request.url)) {
            return response.send('');
        }
        next();
    });

    const uploadedFiles = {};

    app.get('/translate-ui-labels', (req, res) => {
        const locale = req.query.locale || DEFAULT_LOCALE;
        const localesFolder: string = path.join(
            process.cwd(),
            'theme',
            'locales',
        );
        if (!fs.existsSync(localesFolder)) {
            Logger.debug(`Locales folder not found: ${localesFolder}`);
            return res.json({ items: [] });
        }
        const locales = fs
            .readdirSync(localesFolder)
            .filter(
                (file) =>
                    !file.endsWith('.schema.json') &&
                    file.split('.')[0] === locale,
            );
        const localesArray = [];

        // Read content of each locale file
        locales.forEach((locale) => {
            const filePath = path.join(localesFolder, locale);
            try {
                const content = fs.readFileSync(filePath, 'utf8');
                localesArray.push({
                    locale: locale.replace('.json', ''),
                    resource: JSON.parse(content),
                });
            } catch (error) {
                Logger.error(
                    `Error reading locale file ${locale}: ${error.message}`,
                );
            }
        });

        res.json({ items: localesArray });
    });

    app.get('/*', async (req, res) => {
        try {
            // If browser is not requesting for html page (it can be file, API call, etc...), then fetch and send requested data directly from source
            const acceptHeader = req.get('Accept');
            if (
                (acceptHeader && !acceptHeader.includes('text/html')) ||
                req.path.includes('/public') ||
                req.path.includes('/cdn')
            ) {
                // while text/html is a commonly included type, it's not a strict requirement for all browsers to include it in their Accept headers for HTML page requests.
                return await requestToOriginalSource(
                    req,
                    res,
                    domain,
                    currentContext.theme_id,
                );
            }
            const BUNDLE_DIR = path.join(
                process.cwd(),
                path.join('.fdk', 'distServed'),
            );
            if (
                req.originalUrl == '/favicon.ico' ||
                req.originalUrl == '/.webp'
            ) {
                return res.status(404).send('Not found');
            }
            // While build is not complete
            if (!fs.existsSync(path.join(BUNDLE_DIR, 'themeBundle.umd.js'))) {
                return res.sendFile(
                    path.join(
                        __dirname,
                        '../../',
                        '/dist/helper',
                        '/loader.html',
                    ),
                );
            }
            const skyfireUrl = new URL(urlJoin(domain, req.originalUrl));
            const reqChunkUrl = new URL(urlJoin(domain, '__required_chunks'));
            skyfireUrl.searchParams.set('themeId', currentContext.theme_id);
            reqChunkUrl.searchParams.set('themeId', currentContext.theme_id);
            reqChunkUrl.searchParams.set('url', req.originalUrl);
            const response = await axios.get(reqChunkUrl.toString(), {
                headers: cliHeaders,
            });
            const requiredFiles = ['themeBundle', ...(response.data || [])];

            const User = Configstore.get(CONFIG_KEYS.AUTH_TOKEN);
            const buildFiles = fs.readdirSync(BUNDLE_DIR);

            const promises = [];
            const themeURLs: any = {};
            for (let fileName of buildFiles) {
                const { extension, componentName } =
                    parseBundleFilename(fileName);
                if (
                    ['js', 'css'].includes(extension) &&
                    requiredFiles.indexOf(componentName) !== -1 &&
                    fileName.indexOf('hot-update') === -1
                ) {
                    const promise = UploadService.uploadFile(
                        path.join(BUNDLE_DIR, fileName),
                        'fdk-cli-dev-files',
                        getUniqueFileName(fileName, User.current_user._id),
                    ).then((response) => {
                        const url = response.complete.cdn.url;
                        themeURLs[componentName] =
                            themeURLs[componentName] || {};
                        themeURLs[componentName][extension] = url;
                    });
                    promises.push(promise);
                }
            }

            await Promise.all(promises);

            const skyfireBody = {
                themeURLs,
                cliMeta: {
                    port,
                    domain: getFullLocalUrl(port),
                    // tunnelUrl: url,
                },
            };
            const skyfireSig = await previewSignatureHeaders(
                skyfireUrl.toString(), skyfireBody, currentContext.application_id,
            );
            // TEMP (remove before publish): FDK_DUMP_PREVIEW_CURL=1 dumps this exact POST.
            dumpPreviewCurl(skyfireUrl.toString(), { ...headers, ...skyfireSig }, skyfireBody);
            const { data: html } = await axios
                .post(
                    skyfireUrl.toString(),
                    skyfireBody,
                    {
                        headers: {
                            ...headers,
                            ...skyfireSig,
                            cookie: req.headers.cookie,
                        },
                    },
                )
                .catch((error) => {
                    return { data: error.message };
                });
            let $ = cheerio.load(html);
            $('head').prepend(`
				<script src="https://cdnjs.cloudflare.com/ajax/libs/socket.io/2.3.0/socket.io.js"></script>
				<script>
				var socket = io();
				socket.on('reload',function(){
					${
                        isHMREnabled
                            ? `
						try {
							window.APP_DATA.themeBundleUMDURL = '/themeBundle.umd.js';
							window.APP_DATA.isServerRendered = false;
							window.APP_DATA.forceRender = true;
							window.webpackChunkthemeBundle = [];
							// document.getElementById('app').innerHTML='';
							if (window.fpi) {
								window.APP_DATA.reduxData = window.fpi.store.getState();
							}
							window.loadApp().catch(console.log);
						} catch(e) { console.log( e );}
					`
                            : `
						window.location.reload();
					`
                    }

				});
				</script>
			`);
            const finalHTML = $.html();
            res.send(finalHTML);
        } catch (error) {
            Logger.debug(error);
            res.send(error);
        }
    });

    return new Promise((resolve, reject) => {
        server.listen(port, (err) => {
            if (err) {
                return reject(err);
            }
            Logger.info(`Starting server at port -- ${port}`);
            Logger.info(`************* Using Debugging build`);
            resolve(true);
        });
    });
}

type ExtensionServerOptions = {
    bundleDist: string;
    port: number;
    framework: SupportedFrameworks;
};
export async function startExtensionServer(options: ExtensionServerOptions) {
    const { bundleDist, port, framework } = options;
    const app = express();
    const server = require('http').createServer(app);

    if (framework === 'react') {
        const io = require('socket.io')(server);

        io.on('connection', function (socket) {
            sockets.push(socket);
            socket.on('disconnect', function () {
                sockets = sockets.filter((s) => s !== socket);
            });
        });
    }
    app.use(cors());
    // parse application/x-www-form-urlencoded
    app.use(express.json());

    app.use(express.static(bundleDist));

    return new Promise((resolve, reject) => {
        server.listen(port, (err) => {
            if (err) {
                return reject(err);
            }
            Logger.info(`Starting server at port -- ${port}`);
            resolve(true);
        });
    });
}
