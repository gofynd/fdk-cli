import { getActiveContext } from '../../../helper/utils';
import ApiClient, { uninterceptedApiClient } from '../ApiClient';
import { URLS } from './url';
import { getCommonHeaderOptions } from './utils';
import fs from 'fs-extra';
import path from 'path';
import mime from 'mime';
import { nanoid } from 'nanoid';
import Spinner from '../../../helper/spinner';

/**
 * Builds a collision-free `file_name` for an upload. The storage bucket does not
 * allow two files with the same name, so fixed names (sample-upload.*, archive.zip,
 * user-id based dev files) must be made unique per upload.
 *
 * Only use this where the CDN URL is read back from the upload response (or only
 * its directory is used). Do NOT use it for files that are referenced at build time
 * as `<cdn-base>/<file-name>` (theme images, fonts, webpack chunks): renaming those
 * at upload time breaks the references baked into the bundle.
 */
export const getUniqueFileName = (filepath: string, prefix?: string): string => {
    const uniqueName = `${nanoid(9)}-${path.basename(filepath)}`;
    return prefix ? `${prefix}-${uniqueName}` : uniqueName;
};

export default {

    uploadFile: async (filepath, namespace, file_name = null, mimeType = null) => {
        let spinner
        if(process.env.DEBUG == 'fdk') {
            spinner = new Spinner();
        }
        let textMessage;
        try {
            let stats = fs.statSync(filepath);
            textMessage = `Uploading file ${path.basename(
                filepath,
            )}  [${Math.round(stats.size / 1024)} KB]`;
            spinner && spinner.start(textMessage);
            let contentType = mimeType || mime.getType(path.extname(filepath));

            if (contentType === 'image/jpg') {
                contentType = 'image/jpeg';
            }
            const startData = {
                file_name: file_name || path.basename(filepath),
                content_type: contentType,
                size: stats.size,
            };
            let axiosOption = Object.assign(
                {},
                {
                    data: startData,
                },
                getCommonHeaderOptions(),
            );
            const res1 = await ApiClient.post(
                URLS.START_UPLOAD_FILE(namespace),
                axiosOption,
            );
            const startResponse = res1 ? res1.data : res1;

            let s3Url = startResponse.upload.url;

            // upload file to s3
            // using uninterceptedApiClient to skip curl
            const res2 = await uninterceptedApiClient.put(s3Url, {
                data: fs.readFileSync(filepath),
                headers: { 'Content-Type': contentType },
            });
            let uploadResponse = res2 ? res2.data : res2;

            // complete
            axiosOption = Object.assign(
                {},
                {
                    data: {
                        response: startResponse,
                        ...startData,
                    },
                },
                getCommonHeaderOptions(),
            );
            const res3 = await ApiClient.post(
                URLS.COMPLETE_UPLOAD_FILE(namespace),
                axiosOption,
            );
            let completeResponse = res3 ? res3.data : res3;
            spinner && spinner.succeed(textMessage);
            return {
                start: startResponse,
                upload: uploadResponse,
                complete: completeResponse,
            };
        } catch (error) {
            spinner && spinner.fail(textMessage);
            throw error;
        } finally {
            spinner && spinner.stop();
        }
    },
};
