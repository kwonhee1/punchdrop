// UDP 포트를 열어 두고, offer가 오면 answer를 만들어 STUN으로 펀칭을 확인하는 자동 응답기.
// Supabase를 모른다. offer는 handleOffer로 받고, 결과는 onResult로 알린다.

import { randomBytes } from "node:crypto";
import { createSocket, type RemoteInfo, type Socket } from "node:dgram";
import { endpointKey, isPublicIPv4, type Endpoint } from "./address.ts";
import { buildAnswer, newIceCredentials, parseOffer, type IceCredentials, type OfferInfo } from "./sdp.ts";
import {
  ATTR,
  BINDING,
  decodeStun,
  decodeXorAddress,
  describeStun,
  encodeStun,
  encodeXorAddress,
  getAttribute,
  newTransactionId,
  uint32,
  verifyFingerprint,
  verifyIntegrity,
  type StunMessage,
} from "./stun.ts";

export interface Timings {
  /** answer를 보내기 전에, 먼저 보낸 패킷의 응답을 기다리는 시간 */
  probeWaitMs: number;
  /** answer를 만든 뒤 이 시간 안에 확인되지 않으면 실패. client의 시간 초과(20초)보다 짧아야 한다. */
  resultTimeoutMs: number;
  /** 왕복은 됐는데 포트가 다를 때, 맞는 후보가 늦게 오는지 더 기다리는 시간 */
  mismatchGraceMs: number;
  /** 결과를 낸 뒤에도 client의 확인에 응답하도록 세션을 남겨 두는 시간 */
  sessionTtlMs: number;
}

const DEFAULT_TIMINGS: Timings = { probeWaitMs: 1000, resultTimeoutMs: 10_000, mismatchGraceMs: 1000, sessionTtlMs: 30_000 };

/** 먼저 보내기를 되풀이하는 시각 */
const PROBE_AT_MS: readonly number[] = [0, 200, 500];
/** peer reflexive 후보의 ICE 우선순위 */
const CHECK_PRIORITY: number = 1_862_270_975;
/** 같은 주소로 확인 요청을 다시 보내기까지의 최소 간격 */
const CHECK_INTERVAL_MS: number = 200;

// 로비는 누구나 쓸 수 있으므로, 남의 주소를 적은 offer로 패킷을 쏟아내지 못하게 막는다
const MAX_SESSIONS: number = 50;
const MAX_SESSIONS_PER_ADDRESS_PER_MINUTE: number = 10;
const MAX_CHECKS_PER_SESSION: number = 10;
const MAX_RESPONSES_PER_SESSION: number = 200;
const MAX_LOG_LINES_PER_SESSION: number = 300;
/** 어느 세션에도 속하지 않는 패킷의 로그 한도 (1분당) */
const MAX_STRAY_LOGS_PER_MINUTE: number = 20;

export interface LogContext {
  clientId: string;
  sid: string;
}

export type Log = (message: string, context: LogContext | null) => void;

export interface OfferRequest {
  clientId: string;
  sid: string;
  sdp: string;
}

export interface PunchResult {
  clientId: string;
  sid: string;
  ok: boolean;
  reason: string;
}

export interface PunchServerOptions {
  /** answer에 적는 서버의 공인 IP */
  publicIp: string;
  /** 열어 둘 UDP 포트. 0이면 빈 포트를 고른다(시험용). */
  ports: readonly number[];
  bindAddress?: string;
  /** true면 사설 주소에도 패킷을 보낸다 (로컬 시험용) */
  allowPrivateTargets: boolean;
  logPacketHex?: boolean;
  timings?: Partial<Timings>;
  log: Log;
  onResult: (result: PunchResult) => void;
}

interface Port {
  number: number;
  socket: Socket;
}

interface Session {
  context: LogContext;
  port: Port;
  local: IceCredentials;
  remote: IceCredentials;
  /** offer에 적힌 client의 후보 */
  offered: Endpoint[];
  tieBreaker: Buffer;
  phase: "probing" | "checking" | "done";
  probeReplied: boolean;
  endProbe: () => void;
  /** client의 인증된 요청이 온 주소 */
  requestsFrom: Set<string>;
  /** 서버의 요청에 응답이 온 주소 */
  confirmed: Set<string>;
  lastCheckAt: Map<string, number>;
  transactions: Set<string>;
  checksSent: number;
  responsesSent: number;
  logLines: number;
  warnedAddress: boolean;
  deadline: NodeJS.Timeout | null;
  mismatch: NodeJS.Timeout | null;
  expiry: NodeJS.Timeout | null;
}

interface Transaction {
  session: Session;
  to: Endpoint;
  probe: boolean;
}

export class PunchServer {
  private readonly options: PunchServerOptions;
  private readonly timings: Timings;
  private ports: Port[] = [];
  private nextPort: number = 0;
  /** 키는 서버의 ufrag */
  private readonly sessions: Map<string, Session> = new Map<string, Session>();
  private readonly transactions: Map<string, Transaction> = new Map<string, Transaction>();
  /** 대상 IP → 최근 1분 동안 세션을 만든 시각 */
  private readonly recent: Map<string, number[]> = new Map<string, number[]>();
  private strayWindowStart: number = 0;
  private strayCount: number = 0;

  constructor(options: PunchServerOptions) {
    this.options = options;
    this.timings = { ...DEFAULT_TIMINGS, ...options.timings };
  }

  async start(): Promise<void> {
    for (const port of this.options.ports) this.ports.push(await this.bind(port));
  }

  /** 실제로 열린 포트 */
  get listening(): number[] {
    return this.ports.map((p: Port): number => p.number);
  }

  async stop(): Promise<void> {
    for (const session of [...this.sessions.values()]) this.remove(session);
    const ports: Port[] = this.ports;
    this.ports = [];
    await Promise.all(ports.map((p: Port): Promise<void> => new Promise<void>((resolve: () => void): void => void p.socket.close(resolve))));
  }

  /** offer를 받아 answer SDP를 돌려준다. 받아들일 수 없으면 실패 결과를 알리고 null. */
  async handleOffer(request: OfferRequest): Promise<string | null> {
    const context: LogContext = { clientId: request.clientId, sid: request.sid };
    const previous: Session | undefined = [...this.sessions.values()].find((s: Session): boolean => s.context.clientId === request.clientId);
    if (previous?.context.sid === request.sid) return null; // 같은 offer가 두 번 온 것
    if (previous) this.remove(previous);

    let offer: OfferInfo;
    try {
      offer = parseOffer(request.sdp);
    } catch (e) {
      return this.reject(context, e instanceof Error ? e.message : String(e));
    }
    this.options.log(`offer 받음: 후보 ${offer.candidates.map(endpointKey).join(", ") || "없음"}`, context);

    const targets: Endpoint[] = offer.candidates.filter((c: Endpoint): boolean => this.allowed(c.address));
    if (targets.length === 0) return this.reject(context, "offer에 보낼 수 있는 공인 IPv4 후보가 없음");
    if (this.sessions.size >= MAX_SESSIONS) return this.reject(context, "서버가 바쁨 (동시 요청 한도)");
    if (!this.admit(targets)) return this.reject(context, "같은 주소의 요청이 너무 잦음");

    const port: Port = this.ports[this.nextPort++ % this.ports.length];
    const session: Session = {
      context,
      port,
      local: newIceCredentials(),
      remote: { ufrag: offer.ufrag, pwd: offer.pwd },
      offered: offer.candidates,
      tieBreaker: randomBytes(8),
      phase: "probing",
      probeReplied: false,
      endProbe: (): void => undefined,
      requestsFrom: new Set<string>(),
      confirmed: new Set<string>(),
      lastCheckAt: new Map<string, number>(),
      transactions: new Set<string>(),
      checksSent: 0,
      responsesSent: 0,
      logLines: 0,
      warnedAddress: false,
      deadline: null,
      mismatch: null,
      expiry: null,
    };
    this.sessions.set(session.local.ufrag, session);
    session.expiry = setTimeout((): void => this.remove(session), this.timings.sessionTtlMs);

    await this.probe(session, targets);
    if (this.sessions.get(session.local.ufrag) !== session) return null; // 기다리는 동안 새 offer로 바뀜

    session.phase = "checking";
    session.deadline = setTimeout((): void => this.expire(session), this.timings.resultTimeoutMs);
    this.note(session, `answer 만듦: 후보 ${this.options.publicIp}:${port.number}, 먼저 보낸 패킷: ${probeText(session)}`);
    return buildAnswer({ ...session.local, mid: offer.mid, address: this.options.publicIp, port: port.number });
  }

  private bind(number: number): Promise<Port> {
    return new Promise<Port>((resolve: (port: Port) => void, reject: (error: Error) => void): void => {
      const socket: Socket = createSocket("udp4");
      socket.once("error", reject);
      socket.bind(number, this.options.bindAddress ?? "0.0.0.0", (): void => {
        socket.removeListener("error", reject);
        const port: Port = { number: socket.address().port, socket };
        socket.on("error", (error: Error): void => this.options.log(`UDP 소켓 오류 (port ${port.number}): ${error.message}`, null));
        socket.on("message", (data: Buffer, remote: RemoteInfo): void => {
          try {
            this.receive(port, data, { address: remote.address, port: remote.port });
          } catch (e) {
            this.stray(`패킷 처리 실패: ${e instanceof Error ? e.message : String(e)}`);
          }
        });
        resolve(port);
      });
    });
  }

  /** answer를 보내기 전에 client에게 먼저 패킷을 보낸다. 응답이 오거나 시간이 지나면 끝난다. */
  private async probe(session: Session, targets: Endpoint[]): Promise<void> {
    const checks: { to: Endpoint; transactionId: Buffer }[] = targets.map((to: Endpoint): { to: Endpoint; transactionId: Buffer } => ({
      to,
      transactionId: newTransactionId(),
    }));
    const timers: NodeJS.Timeout[] = PROBE_AT_MS.filter((at: number): boolean => at < this.timings.probeWaitMs).map(
      (at: number): NodeJS.Timeout =>
        setTimeout((): void => {
          for (const check of checks) this.sendCheck(session, check.to, check.transactionId, true);
        }, at),
    );
    await new Promise<void>((resolve: () => void): void => {
      session.endProbe = resolve;
      timers.push(setTimeout(resolve, this.timings.probeWaitMs));
    });
    for (const timer of timers) clearTimeout(timer);
  }

  private sendCheck(session: Session, to: Endpoint, transactionId: Buffer, probe: boolean): void {
    const id: string = transactionId.toString("hex");
    this.transactions.set(id, { session, to, probe });
    session.transactions.add(id);
    const packet: Buffer = encodeStun({
      cls: "request",
      transactionId,
      attributes: [
        [ATTR.username, Buffer.from(`${session.remote.ufrag}:${session.local.ufrag}`)],
        [ATTR.iceControlled, session.tieBreaker],
        [ATTR.priority, uint32(CHECK_PRIORITY)],
      ],
      password: session.remote.pwd,
    });
    this.send(session, session.port, packet, to, probe ? "먼저 보내기" : "확인");
  }

  private send(session: Session, port: Port, packet: Buffer, to: Endpoint, label: string): void {
    const message: StunMessage | null = decodeStun(packet);
    this.note(session, `→ ${endpointKey(to)} (port ${port.number}) ${label}: ${message ? describeStun(message) : `${packet.length}B`}`);
    if (this.options.logPacketHex) this.note(session, `→ hex ${packet.toString("hex")}`);
    port.socket.send(packet, to.port, to.address, (error: Error | null): void => {
      if (error) this.note(session, `보내기 실패 ${endpointKey(to)}: ${error.message}`);
    });
  }

  private receive(port: Port, data: Buffer, from: Endpoint): void {
    const message: StunMessage | null = decodeStun(data);
    if (!message) {
      this.stray(`← ${endpointKey(from)} STUN이 아닌 패킷 ${data.length}B (첫 바이트 0x${data.subarray(0, 1).toString("hex")})`);
    } else if (message.method !== BINDING || !verifyFingerprint(message)) {
      this.stray(`← ${endpointKey(from)} 처리하지 않는 STUN: ${describeStun(message)}`);
    } else if (message.cls === "request") {
      this.onRequest(port, message, from);
    } else if (message.cls === "success" || message.cls === "error") {
      this.onResponse(port, message, from);
    }
  }

  private onRequest(port: Port, message: StunMessage, from: Endpoint): void {
    const username: string = getAttribute(message, ATTR.username)?.toString("utf8") ?? "";
    const [localUfrag, remoteUfrag]: string[] = username.split(":");
    const session: Session | undefined = this.sessions.get(localUfrag);
    if (!session || session.remote.ufrag !== remoteUfrag) {
      this.stray(`← ${endpointKey(from)} 알 수 없는 요청: ${describeStun(message)}`);
      return;
    }
    const line: string = `← ${endpointKey(from)} (port ${port.number}) ${describeStun(message)}`;
    if (!verifyIntegrity(message, session.local.pwd)) {
      this.note(session, `${line} 인증 실패, 응답하지 않음`);
      return;
    }
    this.note(session, line);
    if (this.options.logPacketHex) this.note(session, `← hex ${message.raw.toString("hex")}`);
    if (session.responsesSent >= MAX_RESPONSES_PER_SESSION) return;
    session.responsesSent++;
    session.requestsFrom.add(endpointKey(from));

    const response: Buffer = encodeStun({
      cls: "success",
      transactionId: message.transactionId,
      attributes: [[ATTR.xorMappedAddress, encodeXorAddress(from)]],
      password: session.local.pwd,
    });
    this.send(session, port, response, from, "응답");
    this.checkBack(session, from);
    this.evaluate(session);
  }

  /** client의 요청이 온 주소로 서버도 확인 요청을 보낸다 (이미 확인된 주소는 제외) */
  private checkBack(session: Session, to: Endpoint): void {
    const key: string = endpointKey(to);
    if (session.confirmed.has(key) || !this.allowed(to.address) || session.checksSent >= MAX_CHECKS_PER_SESSION) return;
    const now: number = performance.now();
    if (now - (session.lastCheckAt.get(key) ?? -CHECK_INTERVAL_MS) < CHECK_INTERVAL_MS) return;
    session.lastCheckAt.set(key, now);
    session.checksSent++;
    this.sendCheck(session, to, newTransactionId(), false);
  }

  private onResponse(port: Port, message: StunMessage, from: Endpoint): void {
    const transaction: Transaction | undefined = this.transactions.get(message.transactionId.toString("hex"));
    if (!transaction) {
      this.stray(`← ${endpointKey(from)} 보낸 적 없는 요청의 응답: ${describeStun(message)}`);
      return;
    }
    const { session, to, probe }: Transaction = transaction;
    const line: string = `← ${endpointKey(from)} (port ${port.number}) ${describeStun(message)}`;
    if (endpointKey(from) !== endpointKey(to) || !verifyIntegrity(message, session.remote.pwd)) {
      this.note(session, `${line} 보낸 곳과 다르거나 인증 실패, 무시`);
      return;
    }
    this.note(session, line);
    if (this.options.logPacketHex) this.note(session, `← hex ${message.raw.toString("hex")}`);
    if (message.cls === "error") return;

    this.warnIfRemapped(session, message);
    if (probe && session.phase === "probing") {
      session.probeReplied = true;
      session.endProbe();
    }
    session.confirmed.add(endpointKey(to));
    this.evaluate(session);
  }

  /** client가 본 서버 주소가 answer에 적은 것과 다르면, 서버 앞의 NAT나 Docker가 포트를 바꾸는 것이다 */
  private warnIfRemapped(session: Session, message: StunMessage): void {
    const value: Buffer | undefined = getAttribute(message, ATTR.xorMappedAddress);
    const seen: Endpoint | null = value ? decodeXorAddress(value) : null;
    if (!seen || session.warnedAddress) return;
    if (seen.address === this.options.publicIp && seen.port === session.port.number) return;
    session.warnedAddress = true;
    this.note(session, `경고: client가 본 서버 주소 ${endpointKey(seen)}가 설정 ${this.options.publicIp}:${session.port.number}와 다름 (PUBLIC_IP, 서버 앞의 NAT, Docker 네트워크를 확인)`);
  }

  private evaluate(session: Session): void {
    if (session.phase !== "checking") return;
    const both: string[] = [...session.requestsFrom].filter((key: string): boolean => session.confirmed.has(key));
    if (both.length === 0) return;
    const offered: Set<string> = new Set<string>(session.offered.map(endpointKey));
    if (both.some((key: string): boolean => offered.has(key))) {
      this.finish(session, true, "UDP 왕복 확인, 포트 일치");
      return;
    }
    session.mismatch ??= setTimeout(
      (): void => this.finish(session, false, "UDP 왕복은 됐지만 서버가 받은 주소·포트가 offer와 다름"),
      this.timings.mismatchGraceMs,
    );
  }

  private expire(session: Session): void {
    if (session.mismatch) return; // 곧 "포트가 다름"으로 끝난다
    const reason: string =
      session.requestsFrom.size === 0 ? "client의 STUN 요청이 서버에 도착하지 않음" : "client의 요청은 왔지만 서버의 확인에 응답이 없음";
    this.finish(session, false, reason);
  }

  private finish(session: Session, ok: boolean, reason: string): void {
    if (session.phase === "done") return;
    session.phase = "done";
    if (session.deadline) clearTimeout(session.deadline);
    if (session.mismatch) clearTimeout(session.mismatch);
    const full: string = `${reason} (먼저 보낸 패킷: ${probeText(session)})`;
    this.note(session, `결과: ${ok ? "성공" : "실패"} - ${full}`);
    this.options.onResult({ ...session.context, ok, reason: full });
  }

  private reject(context: LogContext, reason: string): null {
    this.options.log(`결과: 실패 - ${reason}`, context);
    this.options.onResult({ ...context, ok: false, reason });
    return null;
  }

  private remove(session: Session): void {
    for (const timer of [session.deadline, session.mismatch, session.expiry]) if (timer) clearTimeout(timer);
    for (const id of session.transactions) this.transactions.delete(id);
    if (this.sessions.get(session.local.ufrag) === session) this.sessions.delete(session.local.ufrag);
    session.endProbe();
  }

  private allowed(address: string): boolean {
    return this.options.allowPrivateTargets || isPublicIPv4(address);
  }

  /** 같은 대상 IP로 세션을 너무 자주 만들지 않게 한다 */
  private admit(targets: Endpoint[]): boolean {
    const now: number = Date.now();
    for (const [address, times] of this.recent) {
      const alive: number[] = times.filter((t: number): boolean => now - t < 60_000);
      if (alive.length > 0) this.recent.set(address, alive);
      else this.recent.delete(address);
    }
    const addresses: string[] = [...new Set<string>(targets.map((t: Endpoint): string => t.address))];
    if (addresses.some((a: string): boolean => (this.recent.get(a)?.length ?? 0) >= MAX_SESSIONS_PER_ADDRESS_PER_MINUTE)) return false;
    for (const address of addresses) this.recent.set(address, [...(this.recent.get(address) ?? []), now]);
    return true;
  }

  private note(session: Session, message: string): void {
    session.logLines++;
    if (session.logLines > MAX_LOG_LINES_PER_SESSION) return;
    this.options.log(session.logLines === MAX_LOG_LINES_PER_SESSION ? "이 세션의 로그 한도에 도달" : message, session.context);
  }

  private stray(message: string): void {
    const now: number = Date.now();
    if (now - this.strayWindowStart >= 60_000) {
      this.strayWindowStart = now;
      this.strayCount = 0;
    }
    if (this.strayCount++ < MAX_STRAY_LOGS_PER_MINUTE) this.options.log(message, null);
  }
}

const probeText = (session: Session): string => (session.probeReplied ? "도착" : "응답 없음");
