import axios from 'axios';
const combineURLs = (baseURL, url) => axios.getUri({ baseURL, url });
const isAbsoluteURL = (url) => /^(?:[a-z+]+:)?\/\//i.test(url);
const { sign } = require('@gofynd/fp-signature');
import Debug from '../../Debug';
import CommandError, { ErrorCodes } from '../../CommandError';
import ConfigStore, { CONFIG_KEYS } from '../../Config';
import { MAX_RETRY } from '../../../helper/constants';
import { COMMON_LOG_MESSAGES } from '../../../lib/Logger';
import { transformRequestOptions } from '../../../helper/utils';
import fs from 'fs-extra';
import https from 'https'

const packageJSON = require('../../../../package.json');

function getTransformer(config) {
    const { transformRequest } = config;

    if (transformRequest) {
        if (typeof transformRequest === 'function') {
            return transformRequest;
        } else if (transformRequest.length) {
            return transformRequest[0];
        }
    }

    throw new Error(
        'Could not get default transformRequest function from Axios defaults',
    );
}

function interceptorFn(options) {
    return async (config) => {
        try {
            if (!config.url) {
                throw new Error(
                    'No URL present in request config, unable to sign request',
                );
            }
            let url = config.url;
            if (config.baseURL && !isAbsoluteURL(config.url)) {
                url = combineURLs(config.baseURL, config.url);
            }
            const { host, pathname, search } = new URL(url);
            if (pathname.includes('/service') || pathname.startsWith('/ext')) {
                config.headers = config.headers || {};
                config.headers['x-fp-cli'] = config.headers['x-fp-cli'] || `${packageJSON.version}`;
                const { data, headers, method, params } = config;
                const hasRegionHeader = Object.prototype.hasOwnProperty.call(headers, 'x-region');
                const region = hasRegionHeader ? headers['x-region'] : ConfigStore.get(CONFIG_KEYS.REGION);
                if (region) {
                    headers['x-region'] = region;
                } else if (hasRegionHeader) {
                    delete headers['x-region'];
                }
                // set cookie
                const cookie = ConfigStore.get(CONFIG_KEYS.COOKIE);
                config.headers['Cookie'] = cookie || '';
                if (pathname.startsWith('/service/partner')) {
                    const auth_token = ConfigStore.get(CONFIG_KEYS.AUTH_TOKEN);
                    if (auth_token && auth_token.access_token) {
                        config.headers['Authorization'] =
                            'Bearer ' + auth_token.access_token;
                    }
                }
                let queryParam = '';
                if (params && Object.keys(params).length) {
                    if (search && search.trim() !== '') {
                        queryParam = `&${transformRequestOptions(params)}`;
                    } else {
                        queryParam = `?${transformRequestOptions(params)}`;
                    }
                }
                let transformedData;
                if (method != 'get') {
                    const transformRequest = getTransformer(config);
                    transformedData = transformRequest(data, headers);
                }

                // Remove all the default Axios headers
                const {
                    common,
                    delete: _delete, // 'delete' is a reserved word
                    get,
                    head,
                    post,
                    put,
                    patch,
                    ...headersToSign
                } = headers;
                const signingOptions = {
                    method: method && method.toUpperCase(),
                    host: host,
                    path: pathname + search + queryParam,
                    body: transformedData,
                    headers: headersToSign,
                };
                const signature = sign(signingOptions);
                // console.log(signingOptions);
                // config.headers = signingOptions.headers;
                config.headers['x-fp-date'] = signature['x-fp-date'];
                config.headers['x-fp-signature'] = signature['x-fp-signature'];
            }
            if(process.env.FDK_EXTRA_CA_CERTS){
                // Load the VPN's CA certificate
                const ca = fs.readFileSync(process.env.FDK_EXTRA_CA_CERTS);
                // Create an HTTPS agent with the CA certificate
                const httpsAgent = new https.Agent({ ca });
                config.httpsAgent = httpsAgent;
            }
            return config;
        } catch (error) {
            throw error;
        }
    };
}

export function responseInterceptor() {
    return (response) => {
        Debug(`Response status: ${response.status}`);
        Debug(`Response: ${JSON.stringify(response.data)}`);
        Debug(`Response Headers: ${JSON.stringify(response.headers)}`);
        return response; // IF 2XX then return response.data only
    };
}

function getErrorMessage(error) {
    if (error?.response?.data?.message) return error.response.data.message;
    if (error.response.data) return error.response.data;
    if (error.response.message) return error.response.message;
    if (error.message) return error.message;
    return 'Something went wrong';
}

/**
 * Builds a readable message for errors returned by cloud storage / CDN
 * (signed upload URLs, file downloads). Those respond with XML such as
 * <Error><Code>AccessDenied</Code><Message>..</Message><Details>..</Details></Error>
 */
export function getStorageErrorMessage(error): string {
    const { status, data } = error.response;
    const body = Buffer.isBuffer(data)
        ? data.toString('utf8')
        : typeof data === 'string'
        ? data
        : '';
    const pick = (tag: string) =>
        body.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1]?.trim();
    const detail =
        [pick('Code'), pick('Message'), pick('Details')]
            .filter(Boolean)
            .join(': ') || body.trim().slice(0, 500);
    let file = '';
    try {
        // pathname only: the query string of a signed URL contains the signature
        file = new URL(error.config?.url).pathname;
    } catch (e) {}
    return [
        `Storage request failed with status ${status}`,
        file && `File: ${file}`,
        detail,
    ]
        .filter(Boolean)
        .join('\n');
}

export function responseErrorInterceptor({ isStorageClient = false } = {}) {
    return (error) => {
        // Request made and server responded
        Debug(error);
        if (isStorageClient && error.response) {
            // Signed storage URLs and CDN downloads don't use the CLI login, so a
            // 401/403 here is a storage error (e.g. file name already exists),
            // not an expired session. Don't log the user out.
            throw new CommandError(
                getStorageErrorMessage(error),
                ErrorCodes.API_ERROR.code,
                error.response,
            );
        }
        if (
            error.response &&
            (error.response.status === 401 || error.response.status === 403)
        ) {
            ConfigStore.delete(CONFIG_KEYS.AUTH_TOKEN);
            throw new CommandError(COMMON_LOG_MESSAGES.RequireAuth, error.response.status);
        } else if (error.response) {
            Debug(`Error Response  :  ${JSON.stringify(error.response.data)}`);
            throw new CommandError(
                `${getErrorMessage(error)}`,
                ErrorCodes.API_ERROR.code,
                error?.response,
            );
        } else if (error.request) {
            Debug(error);
            switch (error.code) {
                case 'ERR_FR_MAX_BODY_LENGTH_EXCEEDED': {
                    throw new CommandError(
                        `${ErrorCodes.LARGE_PAYLOAD.message}`,
                        ErrorCodes.LARGE_PAYLOAD.code,
                    );
                }
                case 'SELF_SIGNED_CERT_IN_CHAIN': {
                    throw new CommandError(
                        `${ErrorCodes.VPN_ISSUE.message}`,
                        ErrorCodes.VPN_ISSUE.code,
                    );
                }
                case 'ENOTFOUND': {
                    throw new CommandError(error.message, error.code);
                }
            }
            // Check if axios already tried 3 times and then getting into error interceptor
            // then directly send error network error
            if (error.config?.['axios-retry']?.retryCount === MAX_RETRY) {
                Debug(
                    `\nError => Code: ${error.code} Message: ${error.message} Url: ${error.config.url}\n`,
                );
                throw new Error('Please retry, possibly some network issue!!');
            }

            // If axios haven't tried 3(MAX_RETRY) times, then throw whatever error you got from last API call try
            throw error;
        } else {
            throw new Error(
                'There was an issue in setting up the request, Please raise issue',
            );
        }
    };
}

export { interceptorFn as addSignatureFn };
