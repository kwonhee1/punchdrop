// 네트워크 검증과 펀칭 시험. Backend 서버는 lobby 채널에만 있으므로 연결용 코드 채널과 따로 둔다.
// lobby는 서버를 보고 신호를 주고받는 데만 쓴다. track하지 않으므로 다른 사용자에게는 보이지 않는다.

import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { Handshake } from "./connection";
import { ConnectionFactory } from "./connection-factory";
import type { DataPunchConnection } from "./data-punch-connection";
import { newId } from "./identity";
import { describeReport, runNetworkTest, type NetworkReport } from "./network-test";
import { toPeerInfo } from "./pairing";
import type { PeerInfo } from "./peer-manager";
import { RESULT_EVENT, toPunchResult, type PunchResult } from "./punch-result";
import { toRelayMessage, type RelayMessage, type Route } from "./relay";
import { SIGNAL_EVENT, SupabaseRelay } from "./supabase-relay";

const LOBBY_TOPIC: string = "lobby";
/** Backend 서버가 로비에 알리는 device 값 (backend/src/signaling.ts) */
const SERVER_DEVICE: string = "서버";

/** 시험의 상태. 화면에서는 불 색으로 보여 준다. */
export type TestStatus = "idle" | "running" | "ok" | "fail";

export interface TestState {
  status: TestStatus;
  /** 실패한 이유. status가 fail일 때만 있다. */
  reason?: string;
}

/** Backend 서버가 로비에 있는지. checking: 목록을 아직 받지 못함 */
export type ServerStatus = "checking" | "online" | "offline";

export class PunchTester {
  networkCheck: TestState = { status: "idle" };
  punchTest: TestState = { status: "idle" };
  private channel: RealtimeChannel | null = null;
  private relay: SupabaseRelay | null = null;
  /** 마지막 펀칭 시험. 서버의 결과가 이 시험의 것인지 확인하는 데 쓴다. */
  private punchRun: { serverId: string; sid: string } | null = null;
  /** 결과를 받아 그만둔 연결의 sid. 남은 진행 로그를 버린다. */
  private readonly mutedSids: Set<string> = new Set<string>();
  private synced: boolean = false;

  constructor(
    private readonly db: SupabaseClient,
    private readonly me: PeerInfo,
    private readonly changed: () => void,
    private readonly log: (message: string, sid?: string | null) => void,
  ) {}

  get server(): ServerStatus {
    return !this.synced ? "checking" : this.findServer() ? "online" : "offline";
  }

  start(): void {
    const channel: RealtimeChannel = this.db.channel(LOBBY_TOPIC, {
      config: { presence: { key: this.me.id }, broadcast: { self: false } },
    });
    this.channel = channel;
    this.relay = new SupabaseRelay(channel, this.me.id);

    channel.on("presence", { event: "sync" }, (): void => {
      if (this.channel !== channel) return;
      this.synced = true;
      this.changed();
    });
    channel.on("broadcast", { event: SIGNAL_EVENT }, (event: { [key: string]: unknown }): void => {
      const message: RelayMessage | null = toRelayMessage(event.payload);
      if (this.channel !== channel || !message || message.to !== this.me.id) return;
      if (message.type !== "answer" || message.from !== this.punchRun?.serverId) return;
      this.log("[펀칭 시험] answer 수신", message.sid);
      this.relay?.deliver(message);
    });
    channel.on("broadcast", { event: RESULT_EVENT }, (event: { [key: string]: unknown }): void => {
      const result: PunchResult | null = toPunchResult(event.payload);
      if (this.channel === channel && result && result.to === this.me.id) this.onPunchResult(result);
    });
    channel.subscribe((status: string): void => {
      if (this.channel === channel && status !== "SUBSCRIBED") this.log(`lobby 상태: ${status}`);
    });
  }

  stop(): void {
    const channel: RealtimeChannel | null = this.channel;
    this.channel = null;
    this.relay?.close();
    this.relay = null;
    this.punchRun = null;
    if (channel) void this.db.removeChannel(channel);
  }

  /** 네트워크 검증: UDP가 열려 있고 공인 포트가 일정하면 성공. 결과는 로그에도 남긴다. */
  testNetwork(): void {
    if (this.networkCheck.status === "running") return;
    this.networkCheck = { status: "running" };
    this.log("[네트워크 검증] 시작 (공개 STUN 서버 3곳)");
    void runNetworkTest().then(
      (report: NetworkReport): void => {
        for (const line of describeReport(report)) this.log(`[네트워크 검증] ${line}`);
        this.finishNetworkCheck(report.verdict === "same", report.conclusion);
      },
      (e: unknown): void => this.finishNetworkCheck(false, e instanceof Error ? e.message : String(e)),
    );
  }

  /** 펀칭 시험: Backend 서버에 연결을 걸고, 서버가 알려 주는 결과로 성공과 실패를 정한다. */
  testPunch(): void {
    const server: PeerInfo | undefined = this.findServer();
    const relay: SupabaseRelay | null = this.relay;
    if (!server || !relay || this.punchTest.status === "running") return;
    const sid: string = newId();
    const current: { serverId: string; sid: string } = { serverId: server.id, sid };
    this.punchRun = current;
    this.punchTest = { status: "running" };
    this.log("[펀칭 시험] 시작", sid);

    const route: Route = { peer: server.id, connection: "tcp", sid };
    const handshake: Handshake = { relay, route, isCaller: true };
    const local: boolean = Boolean(this.me.ip && server.ip === this.me.ip);
    const note = (message: string): void => {
      if (!this.mutedSids.has(sid)) this.log(`[펀칭 시험] ${message}`, sid);
    };
    /** 연결 시도가 끝날 때까지 서버의 결과가 오지 않은 경우 */
    const giveUp = (cause: string): void => {
      if (this.punchRun === current && this.punchTest.status === "running") this.finishPunchTest(false, `서버의 결과를 받지 못함${cause}`, sid);
    };
    void ConnectionFactory.creators.tcp(handshake, local, note).then(
      (connection: DataPunchConnection): void => {
        connection.connection.close();
        giveUp("");
      },
      (e: unknown): void => giveUp(`: ${e instanceof Error ? e.message : String(e)}`),
    );
  }

  /** 서버의 펀칭 확인 결과. 내가 건 시험의 것만 받는다 (로비는 누구나 보낼 수 있다). */
  private onPunchResult(result: PunchResult): void {
    const run: { serverId: string; sid: string } | null = this.punchRun;
    if (!run || run.serverId !== result.from || run.sid !== result.sid) return;
    if (result.ok) {
      // 서버와는 DataChannel이 열리지 않는다. 두면 "시간 초과" 로그가 뒤따르므로 그만둔다
      this.mutedSids.add(run.sid);
      this.relay?.cancel({ peer: run.serverId, connection: "tcp", sid: run.sid });
    }
    this.finishPunchTest(result.ok, result.reason, result.sid);
  }

  private findServer(): PeerInfo | undefined {
    for (const [key, metas] of Object.entries(this.channel?.presenceState() ?? {})) {
      if (metas.length === 0) continue;
      const info: PeerInfo = toPeerInfo(key, metas[metas.length - 1]);
      if (info.device === SERVER_DEVICE) return info;
    }
    return undefined;
  }

  private finishNetworkCheck(ok: boolean, reason: string): void {
    this.networkCheck = ok ? { status: "ok" } : { status: "fail", reason };
    this.log(ok ? "[네트워크 검증] 성공" : `[네트워크 검증] 실패 - ${reason}`);
  }

  private finishPunchTest(ok: boolean, reason: string, sid: string): void {
    this.punchTest = ok ? { status: "ok" } : { status: "fail", reason };
    this.log(`[펀칭 시험] ${ok ? "성공" : "실패"} - ${reason}`, sid);
  }
}
