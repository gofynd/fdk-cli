import ApiClient from '../ApiClient';
import { URLS } from './url';
import { getCommonHeaderOptions } from './utils';

export type IntrospectionToken = {
    token: string;
    expires_at: string;
};

export default {
    // POST because every call issues a new short-lived token (skywarp partner route).
    getIntrospectionToken: async (): Promise<IntrospectionToken> => {
        const axiosOption = Object.assign({}, getCommonHeaderOptions());
        const res = await ApiClient.post(
            URLS.GRAPHQL_INTROSPECTION_TOKEN(),
            axiosOption,
        );
        return res.data;
    },
};
