import chalk from 'chalk';
import ConfigStore, { CONFIG_KEYS } from './Config';
import CommandError, { ErrorCodes } from './CommandError';
import { COMMON_LOG_MESSAGES } from './Logger';
import Logger from './Logger';
import { successBox } from '../helper/formatter';
import GraphqlService from './api/services/graphql.service';

export const INTROSPECTION_HEADER = 'x-fp-introspection-token';

type TokenOptions = {
    raw?: boolean;
    json?: boolean;
};

export default class Graphql {
    private static isLoggedIn(): boolean {
        const authToken = ConfigStore.get(CONFIG_KEYS.AUTH_TOKEN);
        if (!authToken || !authToken.access_token) return false;
        const now = Math.floor(Date.now() / 1000);
        return !authToken.expiry_time || now <= authToken.expiry_time;
    }

    /**
     * Prints a short-lived (1h) token that allows GraphQL schema introspection
     * on the storefront GraphQL API. Send it as the x-fp-introspection-token header.
     * The token only grants introspection; it is not a login token.
     */
    static async getIntrospectionToken(
        options: TokenOptions = {},
    ): Promise<void> {
        if (
            !Graphql.isLoggedIn() ||
            !ConfigStore.get(CONFIG_KEYS.ORGANIZATION)
        ) {
            throw new CommandError(COMMON_LOG_MESSAGES.RequireAuth, '401');
        }

        const data = await GraphqlService.getIntrospectionToken();
        if (!data || typeof data.token !== 'string' || !data.token) {
            throw new CommandError(
                'Could not get an introspection token. Please try again.',
                ErrorCodes.API_ERROR.code,
            );
        }

        if (options.raw) {
            process.stdout.write(`${data.token}\n`);
            return;
        }
        if (options.json) {
            process.stdout.write(
                `${JSON.stringify({ token: data.token, expires_at: data.expires_at })}\n`,
            );
            return;
        }

        const text = [
            chalk.bold('GraphQL introspection token'),
            '',
            data.token,
            '',
            `Expires at: ${data.expires_at}`,
            `Send it as the ${chalk.cyan(INTROSPECTION_HEADER)} header, along with your usual Authorization header.`,
            `Scripts: ${chalk.cyan('fdk graphql introspection-token --raw')} prints only the token.`,
        ].join('\n');
        Logger.info(successBox({ text }));
    }
}
