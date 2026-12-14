jest.mock('../lib/api/ApiClient', () => ({ __esModule: true, default: { post: jest.fn() } }));
jest.mock('../lib/api/services/url', () => ({ getBaseURL: () => 'https://api.example.com' }));
jest.mock('../lib/api/services/utils', () => ({ getCommonHeaderOptions: () => ({ headers: {} }) }));
jest.mock('../lib/Logger', () => ({ __esModule: true, default: { warn: jest.fn() } }));

import ApiClient from '../lib/api/ApiClient';
import ThemePreviewService from '../lib/api/services/theme-preview.service';

const post = ApiClient.post as jest.Mock;
const inOneHour = () => Date.now() + 60 * 60 * 1000;

describe('ThemePreviewService.getPreviewSecret', () => {
    beforeEach(() => {
        post.mockReset();
        ThemePreviewService._clearCache();
    });

    it('calls the partner `authorization` mint path for the application', async () => {
        post.mockResolvedValue({ data: { secret: 's1', kid: 'k1k1k1k1', expires_at: inOneHour() } });
        await ThemePreviewService.getPreviewSecret('app1');
        expect(post.mock.calls[0][0]).toBe(
            'https://api.example.com/service/partner/authorization/v1.0/application/app1/preview-secret',
        );
    });

    it('returns the secret and the session kid', async () => {
        post.mockResolvedValue({ data: { secret: 's1', kid: 'k1k1k1k1', expires_at: inOneHour() } });
        await expect(ThemePreviewService.getPreviewSecret('app1'))
            .resolves.toEqual({ secret: 's1', kid: 'k1k1k1k1' });
    });

    it('reuses the cached credentials for the same app until near expiry', async () => {
        post.mockResolvedValue({ data: { secret: 's1', kid: 'k1k1k1k1', expires_at: inOneHour() } });
        await ThemePreviewService.getPreviewSecret('app1');
        await ThemePreviewService.getPreviewSecret('app1');
        expect(post).toHaveBeenCalledTimes(1);
    });

    it('re-mints for a different application', async () => {
        post.mockResolvedValueOnce({ data: { secret: 's1', kid: 'k1k1k1k1', expires_at: inOneHour() } })
            .mockResolvedValueOnce({ data: { secret: 's2', kid: 'k2k2k2k2', expires_at: inOneHour() } });
        await ThemePreviewService.getPreviewSecret('app1');
        await expect(ThemePreviewService.getPreviewSecret('app2'))
            .resolves.toEqual({ secret: 's2', kid: 'k2k2k2k2' });
    });

    it('kid is null against a skywarp that predates kid (legacy key path)', async () => {
        post.mockResolvedValue({ data: { secret: 's1', expires_at: inOneHour() } });
        await expect(ThemePreviewService.getPreviewSecret('app1'))
            .resolves.toEqual({ secret: 's1', kid: null });
    });

    it('fails open to null when the mint call errors', async () => {
        post.mockRejectedValue(new Error('403'));
        await expect(ThemePreviewService.getPreviewSecret('app1')).resolves.toBeNull();
    });

    it('returns null without calling skywarp when there is no application id', async () => {
        await expect(ThemePreviewService.getPreviewSecret('')).resolves.toBeNull();
        expect(post).not.toHaveBeenCalled();
    });
});
