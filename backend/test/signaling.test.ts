// 가짜 채널로 로비 메시지 주고받기와 로그 저장을 시험한다.

import type { RealtimeChannel } from "@supabase/supabase-js";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { LogStore, type LogRow } from "../src/log-store.ts";
import type { OfferRequest } from "../src/punch-server.ts";
import { Signaling, toOfferMessage, type Lobby } from "../src/signaling.ts";

interface Sent {
  event: string;
  payload: Record<string, unknown>;
}

interface FakeChannel {
  channel: RealtimeChannel;
  sent: Sent[];
  tracked: unknown[];
  receive: (payload: unknown) => void;
  setStatus: (status: string) => void;
}

function fakeChannel(): FakeChannel {
  const sent: Sent[] = [];
  const tracked: unknown[] = [];
  let onMessage: (event: { payload: unknown }) => void = (): void => undefined;
  let onStatus: (status: string) => void = (): void => undefined;
  const channel: unknown = {
    on: (_type: string, _filter: unknown, handler: (event: { payload: unknown }) => void): void => {
      onMessage = handler;
    },
    subscribe: (handler: (status: string) => void): void => {
      onStatus = handler;
    },
    track: async (meta: unknown): Promise<string> => (tracked.push(meta), "ok"),
    send: async (message: Sent): Promise<string> => (sent.push(message), "ok"),
  };
  return {
    channel: channel as RealtimeChannel,
    sent,
    tracked,
    receive: (payload: unknown): void => onMessage({ payload }),
    setStatus: (status: string): void => onStatus(status),
  };
}

const settle = (): Promise<void> => new Promise<void>((resolve: () => void): void => void setImmediate(resolve));

test("내 앞으로 온 offer만 받는다", (): void => {
  const offer: Record<string, unknown> = { from: "c", to: "me", sid: "s", type: "offer", connection: "tcp", sdp: "v=0" };
  assert.ok(toOfferMessage(offer, "me"));
  assert.equal(toOfferMessage({ ...offer, to: "other" }, "me"), null);
  assert.equal(toOfferMessage({ ...offer, type: "answer" }, "me"), null);
  assert.equal(toOfferMessage({ ...offer, sdp: "x".repeat(60001) }, "me"), null);
  assert.equal(toOfferMessage(null, "me"), null);
});

test("접속하면 목록에 알리고, offer에 answer를, 확인 뒤에 결과를 보낸다", async (): Promise<void> => {
  const fake: FakeChannel = fakeChannel();
  const lobby: Lobby = { createChannel: (): RealtimeChannel => fake.channel, disconnect: async (): Promise<void> => undefined };
  const signaling: Signaling = new Signaling(lobby, {
    me: "me",
    name: "Backend 서버",
    publicIp: "203.0.113.1",
    answer: async (_request: OfferRequest): Promise<string> => "answer-sdp",
    log: (): void => undefined,
  });
  signaling.start();
  fake.setStatus("SUBSCRIBED");
  assert.deepEqual(fake.tracked, [{ id: "me", name: "Backend 서버", device: "서버", ip: "203.0.113.1" }]);

  fake.receive({ from: "c", to: "me", sid: "s", type: "offer", connection: "tcp", sdp: "v=0" });
  await settle();
  await signaling.sendResult({ clientId: "c", sid: "s", ok: true, reason: "확인" });
  assert.deepEqual(
    fake.sent.map((m: Sent): unknown => [m.event, m.payload]),
    [
      ["signal", { from: "me", to: "c", sid: "s", connection: "tcp", type: "answer", sdp: "answer-sdp", local: false }],
      ["punch-result", { from: "me", to: "c", sid: "s", ok: true, reason: "확인" }],
    ],
  );
});

test("로비가 닫히면 1분마다 새 채널로 다시 접속하고, 종료한 뒤에는 접속하지 않는다", async (context: TestContext): Promise<void> => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const fakes: FakeChannel[] = [];
  let disconnects: number = 0;
  const lobby: Lobby = {
    createChannel: (): RealtimeChannel => {
      const fake: FakeChannel = fakeChannel();
      fakes.push(fake);
      return fake.channel;
    },
    disconnect: async (): Promise<void> => void disconnects++,
  };
  const signaling: Signaling = new Signaling(lobby, {
    me: "me",
    name: "Backend 서버",
    publicIp: "203.0.113.1",
    answer: async (_request: OfferRequest): Promise<string> => "answer-sdp",
    log: (): void => undefined,
  });
  const wait = async (ms: number): Promise<void> => {
    context.mock.timers.tick(ms);
    await settle();
  };
  signaling.start();

  // CHANNEL_ERROR는 라이브러리에 맡긴다
  fakes[0].setStatus("CHANNEL_ERROR");
  await wait(60_000);
  assert.equal(fakes.length, 1);

  fakes[0].setStatus("CLOSED");
  await wait(59_999);
  assert.equal(fakes.length, 1);
  await wait(1);
  assert.equal(fakes.length, 2);
  assert.equal(disconnects, 1);

  // 다시 실패해도 간격은 1분 그대로
  fakes[1].setStatus("CLOSED");
  await wait(59_999);
  assert.equal(fakes.length, 2);
  await wait(1);
  assert.equal(fakes.length, 3);

  fakes[2].setStatus("SUBSCRIBED");
  assert.equal(fakes[2].tracked.length, 1);
  fakes[2].receive({ from: "c", to: "me", sid: "s", type: "offer", connection: "udp", sdp: "v=0" });
  await settle();
  assert.equal(fakes[2].sent.length, 1);

  // 예약된 재접속은 취소하고, 종료하면서 오는 CLOSED는 무시한다
  fakes[2].setStatus("CLOSED");
  signaling.stop();
  fakes[2].setStatus("CLOSED");
  await wait(60_000);
  assert.equal(fakes.length, 3);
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
