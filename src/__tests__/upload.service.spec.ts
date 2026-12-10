import path from 'path';
import { getUniqueFileName } from '../lib/api/services/upload.service';

describe('getUniqueFileName', () => {
    it('keeps the original base name and extension', () => {
        const name = getUniqueFileName(
            path.join('some', 'dir', 'sample-upload.jpeg'),
        );
        expect(name).toMatch(/^[A-Za-z0-9_-]{9}-sample-upload\.jpeg$/);
    });

    it('applies the prefix when provided', () => {
        const name = getUniqueFileName('themeBundle.umd.js', 'user123');
        expect(name).toMatch(/^user123-[A-Za-z0-9_-]{9}-themeBundle\.umd\.js$/);
    });

    it('never introduces a path separator (keeps file in same CDN directory)', () => {
        const name = getUniqueFileName(path.join('a', 'b', 'archive.zip'));
        expect(name).not.toContain('/');
        expect(name).not.toContain('\\');
    });

    it('returns a different name on every call', () => {
        const names = new Set(
            Array.from({ length: 50 }, () => getUniqueFileName('archive.zip')),
        );
        expect(names.size).toBe(50);
    });
});
