import MockAdapter from 'axios-mock-adapter';
import { uninterceptedApiClient } from '../lib/api/ApiClient';
import { responseErrorInterceptor } from '../lib/api/helper/interceptors';
import ConfigStore, { CONFIG_KEYS } from '../lib/Config';
import { COMMON_LOG_MESSAGES } from '../lib/Logger';

const GCS_403_BODY =
    "<?xml version='1.0' encoding='UTF-8'?><Error><Code>AccessDenied</Code>" +
    '<Message>Access denied.</Message><Details>grindor does not have ' +
    'storage.objects.delete access to fynd-staging-assets/theme/assets/a.png.' +
    '</Details></Error>';

describe('Storage request errors', () => {
    let deleteSpy: jest.SpyInstance;
    let mock: MockAdapter;

    beforeEach(() => {
        // never touch the real saved login while testing
        deleteSpy = jest
            .spyOn(ConfigStore, 'delete')
            .mockImplementation(() => undefined);
        mock = new MockAdapter(uninterceptedApiClient.axiosInstance);
    });

    afterEach(() => {
        mock.restore();
        jest.restoreAllMocks();
    });

    it('reports the storage error on a 403 and keeps the user logged in', async () => {
        mock.onPut(/storage\.googleapis\.com/).reply(403, GCS_403_BODY);

        const error = await uninterceptedApiClient
            .put(
                'https://storage.googleapis.com/fynd-staging-assets/theme/assets/a.png?X-Goog-Signature=secret-signature',
                { data: Buffer.from('file-content') },
            )
            .catch((e) => e);

        expect(error.message).toContain('Storage request failed with status 403');
        expect(error.message).toContain(
            'File: /fynd-staging-assets/theme/assets/a.png',
        );
        expect(error.message).toContain('AccessDenied: Access denied.');
        expect(error.message).toContain('storage.objects.delete');
        expect(error.message).not.toContain('secret-signature');
        expect(error.message).not.toContain(COMMON_LOG_MESSAGES.RequireAuth);
        expect(deleteSpy).not.toHaveBeenCalledWith(CONFIG_KEYS.AUTH_TOKEN);
    });

    it('still logs the user out on a 403 from Fynd APIs', () => {
        const interceptor = responseErrorInterceptor();
        const apiError = {
            config: { url: 'https://api.fynd.com/service/partner/x' },
            response: { status: 403, data: { message: 'Forbidden' } },
        };

        expect(() => interceptor(apiError)).toThrow(
            COMMON_LOG_MESSAGES.RequireAuth,
        );
        expect(deleteSpy).toHaveBeenCalledWith(CONFIG_KEYS.AUTH_TOKEN);
    });
});
