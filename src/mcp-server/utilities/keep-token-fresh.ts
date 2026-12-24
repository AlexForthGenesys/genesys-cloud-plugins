import { toApiError } from "../../shared/api-error.ts";

/** Re-login this long before the token's stated expiry. */
export const REFRESH_MARGIN_MS = 5 * 60 * 1000;

export interface ClientCredentialsApiClient {
    loginClientCredentialsGrant(
        clientId: string,
        clientSecret: string,
    ): Promise<{ tokenExpiryTime?: number }>;
    callApi(...args: unknown[]): Promise<unknown>;
}

/**
 * Logs in with the client credentials grant and keeps the token valid for the
 * life of the process. The SDK only refreshes tokens obtained through the code
 * authorization grant, so without this every call fails with 401 once the
 * client credentials token expires.
 *
 * Wraps `callApi` on the shared client instance, which every API class calls:
 * it re-logs in shortly before expiry, and re-logs in and retries once when a
 * call is rejected with 401 (e.g. the token was revoked early). Concurrent
 * calls share a single in-flight login.
 */
export async function keepTokenFresh(
    client: ClientCredentialsApiClient,
    clientId: string,
    clientSecret: string,
    now: () => number = Date.now,
): Promise<void> {
    let expiresAt = 0;
    let inFlight: Promise<void> | undefined;

    const login = (): Promise<void> => {
        inFlight ??= client
            .loginClientCredentialsGrant(clientId, clientSecret)
            .then((authData) => {
                // Without a stated expiry, rely on the 401 retry alone
                expiresAt =
                    authData?.tokenExpiryTime ?? Number.POSITIVE_INFINITY;
            })
            .finally(() => {
                inFlight = undefined;
            });
        return inFlight;
    };

    await login();

    const callApi = client.callApi.bind(client);
    client.callApi = async (...args: unknown[]) => {
        if (inFlight || now() >= expiresAt - REFRESH_MARGIN_MS) {
            await login();
        }
        try {
            return await callApi(...args);
        } catch (err) {
            if (toApiError(err).status !== 401) throw err;
            await login();
            return callApi(...args);
        }
    };
}
