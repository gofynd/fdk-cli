const mockStore: Record<string, any> = {};

jest.mock('../lib/Config', () => {
    const actual =
        jest.requireActual<typeof import('../lib/Config')>('../lib/Config');
    return {
        __esModule: true,
        default: {
            get: (key: string) => mockStore[key],
            set: (key: string, value: any) => {
                mockStore[key] = value;
            },
            delete: (key: string) => {
                delete mockStore[key];
            },
        },
        CONFIG_KEYS: actual.CONFIG_KEYS,
    };
});

import axios from 'axios';
import MockAdapter from 'axios-mock-adapter';
import { CONFIG_KEYS } from '../lib/Config';
import { URLS } from '../lib/api/services/url';
import Graphql, { INTROSPECTION_HEADER } from '../lib/Graphql';
import Logger from '../lib/Logger';

const ORG_ID = '610d178e2ab8f356aa98481b';
const ACCESS_TOKEN = 'partner-access-token';
const ISSUED = {
    token: 'header.payload.signature',
    expires_at: '2026-12-08T13:00:00.000Z',
};

function loggedIn({ expiry = Math.floor(Date.now() / 1000) + 3600 } = {}) {
    mockStore[CONFIG_KEYS.API_VERSION] = '1.0';
    mockStore[CONFIG_KEYS.CURRENT_ENV_VALUE] = 'api.test.example.com';
    mockStore[CONFIG_KEYS.ORGANIZATION] = ORG_ID;
    mockStore[CONFIG_KEYS.AUTH_TOKEN] = {
        access_token: ACCESS_TOKEN,
        expiry_time: expiry,
    };
}

describe('fdk graphql introspection-token', () => {
    let mock: MockAdapter;
    let stdout: jest.SpyInstance;
    let loggerInfo: jest.SpyInstance;

    beforeEach(() => {
        Object.keys(mockStore).forEach((k) => delete mockStore[k]);
        mock = new MockAdapter(axios);
        stdout = jest
            .spyOn(process.stdout, 'write')
            .mockImplementation(() => true);
        loggerInfo = jest
            .spyOn(Logger, 'info')
            .mockImplementation(() => undefined);
    });

    afterEach(() => {
        mock.restore();
        jest.restoreAllMocks();
    });

    it('builds the skywarp partner introspection-token URL for the active organization', () => {
        loggedIn();
        expect(URLS.GRAPHQL_INTROSPECTION_TOKEN()).toBe(
            `https://api.test.example.com/service/partner/authorization/v1.0/organization/${ORG_ID}/graphql/introspection-token`,
        );
    });

    it('POSTs with the partner login token and prints the introspection token', async () => {
        loggedIn();
        mock.onPost(URLS.GRAPHQL_INTROSPECTION_TOKEN()).reply(201, ISSUED);

        await Graphql.getIntrospectionToken({});

        expect(mock.history.post).toHaveLength(1);
        expect(mock.history.post[0].headers.Authorization).toBe(
            `Bearer ${ACCESS_TOKEN}`,
        );
        expect(mock.history.post[0].headers['x-fp-cli']).toBeDefined();
        const printed = loggerInfo.mock.calls
            .map((c) => String(c[0]))
            .join('\n');
        expect(printed).toContain(ISSUED.token);
        expect(printed).toContain(ISSUED.expires_at);
        expect(printed).toContain(INTROSPECTION_HEADER);
    });

    it('--raw prints only the token', async () => {
        loggedIn();
        mock.onPost(URLS.GRAPHQL_INTROSPECTION_TOKEN()).reply(201, ISSUED);

        await Graphql.getIntrospectionToken({ raw: true });

        expect(stdout).toHaveBeenCalledWith(`${ISSUED.token}\n`);
        expect(loggerInfo).not.toHaveBeenCalled();
    });

    it('--json prints token and expiry as JSON', async () => {
        loggedIn();
        mock.onPost(URLS.GRAPHQL_INTROSPECTION_TOKEN()).reply(201, ISSUED);

        await Graphql.getIntrospectionToken({ json: true });

        expect(JSON.parse(String(stdout.mock.calls[0][0]))).toEqual(ISSUED);
    });

    it('asks the user to log in when not logged in, without calling the API', async () => {
        mockStore[CONFIG_KEYS.CURRENT_ENV_VALUE] = 'api.test.example.com';
        await expect(Graphql.getIntrospectionToken({})).rejects.toThrow(
            /login/i,
        );
        expect(mock.history.post).toHaveLength(0);
    });

    it('asks the user to log in when the partner session has expired', async () => {
        loggedIn({ expiry: Math.floor(Date.now() / 1000) - 10 });
        await expect(Graphql.getIntrospectionToken({})).rejects.toThrow(
            /login/i,
        );
        expect(mock.history.post).toHaveLength(0);
    });

    it('asks the user to log in when no organization is selected', async () => {
        loggedIn();
        delete mockStore[CONFIG_KEYS.ORGANIZATION];
        await expect(Graphql.getIntrospectionToken({})).rejects.toThrow(
            /login/i,
        );
        expect(mock.history.post).toHaveLength(0);
    });

    it('shows the server message when skywarp cannot issue tokens (503)', async () => {
        loggedIn();
        mock.onPost(URLS.GRAPHQL_INTROSPECTION_TOKEN()).reply(503, {
            message: 'Introspection token service unavailable',
        });
        await expect(Graphql.getIntrospectionToken({})).rejects.toThrow(
            'Introspection token service unavailable',
        );
    });

    it('fails clearly when the response has no token', async () => {
        loggedIn();
        mock.onPost(URLS.GRAPHQL_INTROSPECTION_TOKEN()).reply(201, {});
        await expect(Graphql.getIntrospectionToken({})).rejects.toThrow(
            /Could not get an introspection token/,
        );
    });
});
