// 가짜 채널로 로비 메시지 주고받기와 로그 저장을 시험한다.

import type { RealtimeChannel } from "@supabase/supabase-js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { LogStore, type LogRow } from "../src/log-store.ts";
import type { OfferRequest } from "../src/punch-server.ts";
import { Signaling, toOfferMessage } from "../src/signaling.ts";

interface Sent {
  event: string;
  payload: Record<string, unknown>;
}

test("내 앞으로 온 offer만 받는다", (): void => {
  const offer: Record<string, unknown> = { from: "c", to: "me", sid: "s", type: "offer", connection: "tcp", sdp: "v=0" };
  assert.ok(toOfferMessage(offer, "me"));
  assert.equal(toOfferMessage({ ...offer, to: "other" }, "me"), null);
  assert.equal(toOfferMessage({ ...offer, type: "answer" }, "me"), null);
  assert.equal(toOfferMessage({ ...offer, sdp: "x".repeat(60001) }, "me"), null);
  assert.equal(toOfferMessage(null, "me"), null);
});

test("접속하면 목록에 알리고, offer에 answer를, 확인 뒤에 결과를 보낸다", async (): Promise<void> => {
  const sent: Sent[] = [];
  const tracked: unknown[] = [];
  let receive: (event: { payload: unknown }) => void = (): void => undefined;
  const channel: unknown = {
    on: (_type: string, _filter: unknown, handler: (event: { payload: unknown }) => void): void => {
      receive = handler;
    },
    subscribe: (handler: (status: string) => void): void => handler("SUBSCRIBED"),
    track: async (meta: unknown): Promise<string> => (tracked.push(meta), "ok"),
    send: async (message: Sent): Promise<string> => (sent.push(message), "ok"),
  };
  const signaling: Signaling = new Signaling(channel as RealtimeChannel, {
    me: "me",
    name: "Backend 서버",
    publicIp: "203.0.113.1",
    answer: async (_request: OfferRequest): Promise<string> => "answer-sdp",
    log: (): void => undefined,
  });
  signaling.start();
  assert.deepEqual(tracked, [{ id: "me", name: "Backend 서버", device: "서버", ip: "203.0.113.1" }]);

  receive({ payload: { from: "c", to: "me", sid: "s", type: "offer", connection: "tcp", sdp: "v=0" } });
  await new Promise<void>((resolve: () => void): void => void setImmediate(resolve));
  await signaling.sendResult({ clientId: "c", sid: "s", ok: true, reason: "확인" });
  assert.deepEqual(
    sent.map((m: Sent): unknown => [m.event, m.payload]),
    [
      ["signal", { from: "me", to: "c", sid: "s", connection: "tcp", type: "answer", sdp: "answer-sdp", local: false }],
      ["punch-result", { from: "me", to: "c", sid: "s", ok: true, reason: "확인" }],
    ],
  );
});

test("로그는 모아서 넣고, 제어 문자를 지우며, 실패해도 멈추지 않는다", async (): Promise<void> => {
  const inserted: LogRow[][] = [];
  const printed: string[] = [];
  let fail: boolean = false;
  const store: LogStore = new LogStore(
    async (rows: LogRow[]): Promise<string | null> => (fail ? "table missing" : (inserted.push(rows), null)),
    { flushMs: 10_000, print: (line: string): void => void printed.push(line) },
  );
  store.add("a\u0000b", { clientId: "c", sid: "s" });
  store.add("x".repeat(3000), null);
  await store.flush();
  assert.equal(inserted[0].length, 2);
  assert.equal(inserted[0][0].message, "a b");
  assert.equal(inserted[0][0].client_id, "c");
  assert.equal(inserted[0][1].message.length, 2000);

  fail = true;
  store.add("lost", null);
  await store.stop();
  assert.ok(printed.some((line: string): boolean => line.includes("DB 로그 저장 실패")));
});
