import assert from "node:assert/strict";
import { test } from "node:test";
import { keepTokenFresh, REFRESH_MARGIN_MS } from "./keep-token-fresh.ts";

const HOUR = 60 * 60 * 1000;

function fakeClient(clock: { now: number }) {
    const state = { logins: 0, calls: 0, token: "", validUntil: 0 };
    const client = {
        loginClientCredentialsGrant: async () => {
            state.logins++;
            state.token = `token-${state.logins}`;
            state.validUntil = clock.now + HOUR;
            return { tokenExpiryTime: state.validUntil };
        },
        callApi: async (path: unknown) => {
            state.calls++;
            if (clock.now >= state.validUntil) {
                // The SDK rejects with the response body
                throw { status: 401, code: "bad.credentials" };
            }
            if (path === "/missing") {
                throw { status: 404, code: "not.found" };
            }
            return `${String(path)} with ${state.token}`;
        },
    };
    return { client, state };
}

test("logs in once at startup and reuses the token", async () => {
    const clock = { now: 0 };
    const { client, state } = fakeClient(clock);
    await keepTokenFresh(client, "id", "secret", () => clock.now);

    assert.equal(await client.callApi("/a"), "/a with token-1");
    assert.equal(await client.callApi("/b"), "/b with token-1");
    assert.equal(state.logins, 1);
});

test("re-logs in before the token expires", async () => {
    const clock = { now: 0 };
    const { client, state } = fakeClient(clock);
    await keepTokenFresh(client, "id", "secret", () => clock.now);

    clock.now = HOUR - REFRESH_MARGIN_MS;
    assert.equal(await client.callApi("/a"), "/a with token-2");
    assert.equal(state.logins, 2);
    assert.equal(state.calls, 1);
});

test("re-logs in and retries once on 401", async () => {
    const clock = { now: 0 };
    const { client, state } = fakeClient(clock);
    await keepTokenFresh(client, "id", "secret", () => clock.now);

    // Token revoked early: the server rejects it although it has not expired
    state.validUntil = 0;
    assert.equal(await client.callApi("/a"), "/a with token-2");
    assert.equal(state.logins, 2);
    assert.equal(state.calls, 2);
});

test("passes through errors other than 401 without re-login", async () => {
    const clock = { now: 0 };
    const { client, state } = fakeClient(clock);
    await keepTokenFresh(client, "id", "secret", () => clock.now);

    await assert.rejects(client.callApi("/missing"), {
        status: 404,
        code: "not.found",
    });
    assert.equal(state.logins, 1);
    assert.equal(state.calls, 1);
});

test("concurrent calls share one re-login", async () => {
    const clock = { now: 0 };
    const { client, state } = fakeClient(clock);
    await keepTokenFresh(client, "id", "secret", () => clock.now);

    clock.now = HOUR;
    const results = await Promise.all([
        client.callApi("/a"),
        client.callApi("/b"),
        client.callApi("/c"),
    ]);
    assert.deepEqual(results, [
        "/a with token-2",
        "/b with token-2",
        "/c with token-2",
    ]);
    assert.equal(state.logins, 2);
});
