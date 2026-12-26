// 가짜 client(UDP 소켓)로 루프백에서 서버의 흐름을 시험한다.

import assert from "node:assert/strict";
import { createSocket, type RemoteInfo, type Socket } from "node:dgram";
import { test, type TestContext } from "node:test";
import { PunchServer, type PunchResult, type PunchServerOptions } from "../src/punch-server.ts";
import { parseOffer, type OfferInfo } from "../src/sdp.ts";
import { ATTR, decodeStun, encodeStun, encodeXorAddress, newTransactionId, type StunMessage } from "../src/stun.ts";

const UFRAG: string = "clnt";
const PWD: string = "clientPasswordClientPass";

const offerFor = (port: number, address: string = "127.0.0.1"): string =>
  [
    "v=0",
    "o=- 1 2 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
    `a=candidate:1 1 udp 2122260223 ${address} ${port} typ srflx raddr 0.0.0.0 rport 0`,
    `a=ice-ufrag:${UFRAG}`,
    `a=ice-pwd:${PWD}`,
    "a=mid:0",
    "",
  ].join("\r\n");

interface FakeClient {
  socket: Socket;
  port: number;
  received: number;
  /** false면 서버의 요청에 응답하지 않는다 (먼저 들어오는 패킷을 버리는 공유기) */
  answering: boolean;
}

async function fakeClient(t: TestContext): Promise<FakeClient> {
  const socket: Socket = createSocket("udp4");
  await new Promise<void>((resolve: () => void): void => void socket.bind(0, "127.0.0.1", resolve));
  t.after((): void => void socket.close());
  const client: FakeClient = { socket, port: socket.address().port, received: 0, answering: true };
  socket.on("message", (data: Buffer, from: RemoteInfo): void => {
    client.received++;
    const message: StunMessage | null = decodeStun(data);
    if (!client.answering || message?.cls !== "request") return;
    const response: Buffer = encodeStun({
      cls: "success",
      transactionId: message.transactionId,
      attributes: [[ATTR.xorMappedAddress, encodeXorAddress({ address: from.address, port: from.port })]],
      password: PWD,
    });
    socket.send(response, from.port, from.address);
  });
  return client;
}

interface Started {
  server: PunchServer;
  result: Promise<PunchResult>;
  logs: string[];
}

async function startServer(t: TestContext, overrides: Partial<PunchServerOptions> = {}): Promise<Started> {
  const logs: string[] = [];
  let resolve: (result: PunchResult) => void = (): void => undefined;
  const result: Promise<PunchResult> = new Promise<PunchResult>((r: (value: PunchResult) => void): void => {
    resolve = r;
  });
  const server: PunchServer = new PunchServer({
    publicIp: "127.0.0.1",
    ports: [0],
    bindAddress: "127.0.0.1",
    allowPrivateTargets: true,
    timings: { probeWaitMs: 300, resultTimeoutMs: 600, mismatchGraceMs: 100, sessionTtlMs: 2000 },
    log: (message: string): void => void logs.push(message),
    onResult: (value: PunchResult): void => resolve(value),
    ...overrides,
  });
  await server.start();
  t.after((): Promise<void> => server.stop());
  return { server, result, logs };
}

/** 브라우저가 answer를 받은 뒤 보내는 연결 확인 */
function sendCheck(client: FakeClient, answer: OfferInfo, password: string = answer.pwd): void {
  const request: Buffer = encodeStun({
    cls: "request",
    transactionId: newTransactionId(),
    attributes: [[ATTR.username, Buffer.from(`${answer.ufrag}:${UFRAG}`)]],
    password,
  });
  client.socket.send(request, answer.candidates[0].port, "127.0.0.1");
}

test("왕복이 되고 포트가 같으면 성공", async (t: TestContext): Promise<void> => {
  const { server, result }: Started = await startServer(t);
  const client: FakeClient = await fakeClient(t);
  const answer: string | null = await server.handleOffer({ clientId: "a", sid: "1", sdp: offerFor(client.port) });
  assert.ok(answer);
  sendCheck(client, parseOffer(answer));
  const value: PunchResult = await result;
  assert.equal(value.ok, true, value.reason);
  assert.match(value.reason, /포트 일치 \(먼저 보낸 패킷: 도착\)/);
});

test("먼저 보낸 패킷에 응답이 없어도, 이후 왕복이 되면 성공", async (t: TestContext): Promise<void> => {
  const { server, result }: Started = await startServer(t);
  const client: FakeClient = await fakeClient(t);
  client.answering = false;
  const answer: string | null = await server.handleOffer({ clientId: "a", sid: "1", sdp: offerFor(client.port) });
  assert.ok(answer);
  client.answering = true;
  sendCheck(client, parseOffer(answer));
  const value: PunchResult = await result;
  assert.equal(value.ok, true, value.reason);
  assert.match(value.reason, /먼저 보낸 패킷: 응답 없음/);
});

test("offer에 적힌 포트와 다른 포트에서 오면 실패", async (t: TestContext): Promise<void> => {
  const { server, result }: Started = await startServer(t);
  const advertised: FakeClient = await fakeClient(t);
  advertised.answering = false;
  const actual: FakeClient = await fakeClient(t);
  const answer: string | null = await server.handleOffer({ clientId: "a", sid: "1", sdp: offerFor(advertised.port) });
  assert.ok(answer);
  sendCheck(actual, parseOffer(answer));
  const value: PunchResult = await result;
  assert.equal(value.ok, false);
  assert.match(value.reason, /offer와 다름/);
});

test("client의 요청이 오지 않으면 실패", async (t: TestContext): Promise<void> => {
  const { server, result }: Started = await startServer(t);
  const client: FakeClient = await fakeClient(t);
  assert.ok(await server.handleOffer({ clientId: "a", sid: "1", sdp: offerFor(client.port) }));
  const value: PunchResult = await result;
  assert.equal(value.ok, false);
  assert.match(value.reason, /도착하지 않음/);
});

test("비밀번호가 틀린 요청에는 응답하지 않는다", async (t: TestContext): Promise<void> => {
  const { server, result }: Started = await startServer(t);
  const client: FakeClient = await fakeClient(t);
  client.answering = false;
  const answer: string | null = await server.handleOffer({ clientId: "a", sid: "1", sdp: offerFor(client.port) });
  assert.ok(answer);
  const before: number = client.received;
  sendCheck(client, parseOffer(answer), "wrongPasswordWrongPassword");
  assert.equal((await result).ok, false);
  assert.equal(client.received, before);
});

test("사설 주소를 적은 offer에는 패킷을 보내지 않는다", async (t: TestContext): Promise<void> => {
  const { server, result }: Started = await startServer(t, { allowPrivateTargets: false });
  const client: FakeClient = await fakeClient(t);
  assert.equal(await server.handleOffer({ clientId: "a", sid: "1", sdp: offerFor(client.port) }), null);
  assert.match((await result).reason, /공인 IPv4 후보가 없음/);
  assert.equal(client.received, 0);
});

test("영상 offer는 거절한다", async (t: TestContext): Promise<void> => {
  const { server, result }: Started = await startServer(t);
  const sdp: string = `${offerFor(5000)}m=video 9 UDP/TLS/RTP/SAVPF 96\r\n`;
  assert.equal(await server.handleOffer({ clientId: "a", sid: "1", sdp }), null);
  assert.match((await result).reason, /지원하지 않는 offer/);
});
