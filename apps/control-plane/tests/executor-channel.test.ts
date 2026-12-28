import { expect, it, vi } from "vitest";
import { z } from "zod";
import { createExecutorChannel } from "../src/lib/server/executor-channel.ts";

const credential = "runtime_" + crypto.randomUUID();

const authorize = async (token: string) => token === credential;

const poll = (signal?: AbortSignal, token = credential, version = "0.8.0") =>
  new Request("http://control/api/v1/agent/management", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "x-widefleet-runtime-version": version },
    signal: signal ?? null,
  });

const reply = (id: string, status = 200) =>
  new Request(poll(), { method: "PUT", body: JSON.stringify({ id, status, body: "{}" }) });

const call = z.object({ id: z.uuid(), path: z.string() });

it("delivers requests only to the executor and correlates out-of-order replies", async () => {
  const { dispatch, exchange } = createExecutorChannel(authorize);
  const waiting = exchange(poll());
  const first = dispatch("/sign-in", "PUT", "private");
  const second = dispatch("/connections", "POST");
  expect((await exchange(poll(undefined, crypto.randomUUID()))).status).toBe(401);
  const a = call.parse(await (await waiting).json());
  const b = call.parse(await (await exchange(poll())).json());
  expect([a.path, b.path]).toEqual(["/sign-in", "/connections"]);
  expect((await exchange(reply(b.id, 409))).status).toBe(204);
  expect((await second).status).toBe(409);
  expect((await exchange(reply(a.id, 204))).status).toBe(204);
  expect((await first).status).toBe(204);
  expect((await exchange(reply(a.id))).status).toBe(404);
});

it("discards disconnected polls, canceled calls and late replies without replay", async () => {
  const { dispatch, exchange, ready } = createExecutorChannel(authorize);
  const disconnect = new AbortController();
  const waiting = exchange(poll(disconnect.signal));
  await ready;
  disconnect.abort();
  expect((await waiting).status).toBe(204);
  const stop = new AbortController();
  const canceled = dispatch("/canceled", "GET", null, stop.signal);
  stop.abort();
  await expect(canceled).rejects.toThrow("aborted");
  const active = new AbortController();
  const pending = dispatch("/login", "POST", "code", active.signal);
  const login = call.parse(await (await exchange(poll())).json());
  expect(login.path).toBe("/login");
  active.abort();
  await expect(pending).rejects.toThrow("aborted");
  expect((await exchange(reply(login.id))).status).toBe(404);
  const next = dispatch("/new", "GET");
  const received = call.parse(await (await exchange(poll())).json());
  expect(received.path).toBe("/new");
  await exchange(reply(received.id));
  expect(await (await next).json()).toEqual({});
});

it("keeps replicas waiting independently and reports mixed images during a rollout", async () => {
  const channel = createExecutorChannel(authorize);
  const second = new AbortController();
  const a = channel.exchange(poll());
  const b = channel.exchange(poll(second.signal, credential, "0.9.0"));
  await channel.ready;
  expect(channel.versions()).toEqual(["0.8.0", "0.9.0"]);
  const pending = channel.dispatch("/sign-in", "GET");
  const first = call.parse(await (await a).json());
  expect(channel.versions()).toEqual(["0.8.0", "0.9.0"]);
  await channel.exchange(reply(first.id));
  expect((await pending).status).toBe(200);
  expect(channel.versions()).toEqual(["0.8.0", "0.9.0"]);
  second.abort();
  expect((await b).status).toBe(204);
});

it("expires only versions that stopped polling", async () => {
  const now = Date.now();
  using clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const channel = createExecutorChannel(authorize);
  const stop = new AbortController();
  const old = channel.exchange(poll(stop.signal));
  const current = channel.exchange(poll(stop.signal, credential, "0.9.0"));
  await channel.ready;
  stop.abort();
  await Promise.all([old, current]);
  clock.mockReturnValue(now + 25_000);
  expect(channel.versions()).toEqual(["0.8.0", "0.9.0"]);
  const next = channel.exchange(poll(undefined, credential, "0.9.0"));
  const update = channel.dispatch("/update", "GET");
  const received = call.parse(await (await next).json());
  await channel.exchange(reply(received.id));
  await update;
  clock.mockReturnValue(now + 50_000);
  expect(channel.versions()).toEqual(["0.9.0"]);
  clock.mockReturnValue(now + 75_000);
  expect(channel.versions()).toEqual([]);
});

it("checks revocation before handing work to a waiting replica and accepting replies", async () => {
  let enabled = true;
  const channel = createExecutorChannel(async (token) => enabled && token === credential);
  const waiting = channel.exchange(poll());
  await channel.ready;
  enabled = false;
  const blocked = channel.dispatch("/sign-in", "PUT", "private");
  expect((await waiting).status).toBe(401);
  expect((await blocked).status).toBe(503);
  expect((await channel.exchange(poll())).status).toBe(401);

  enabled = true;
  const stop = new AbortController();
  const pending = channel.dispatch("/login", "POST", null, stop.signal);
  const sent = call.parse(await (await channel.exchange(poll())).json());
  enabled = false;
  expect((await channel.exchange(reply(sent.id))).status).toBe(401);
  stop.abort();
  await expect(pending).rejects.toThrow("aborted");
});
