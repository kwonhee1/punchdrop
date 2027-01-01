// 한 번에 상대 한 명과의 연결을 관리한다.
// - 상대 찾기: 숫자 코드 하나로 두 기기가 만난다 (Pairing)
// - 연결 맺기: 그 채널로 offer/answer를 주고받고, 펀칭이 끝난 연결을 보관한다.
// - 보낸 것과 받은 것은 TransferBox, 네트워크 검증과 펀칭 시험은 PunchTester가 맡는다.
// React에 의존하지 않는다. subscribe / getSnapshot으로 화면에 상태를 넘긴다.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { CONNECTION_TYPES, type ConnectionType, type ConnectionTypes, type Handshake } from "./connection";
import { ConnectionFactory } from "./connection-factory";
import type { DataPunchConnection } from "./data-punch-connection";
import type { VideoPunchConnection } from "./video-punch-connection";
import { deviceLabel, guestId, newId, randomName } from "./identity";
import { probePublicIp } from "./ice";
import { LogStore } from "./log-store";
import { Message } from "./message";
import { MessageTransfer } from "./message-transfer";
import { isCode, Pairing, type PairingState } from "./pairing";
import { PunchTester, type ServerStatus, type TestState } from "./punch-tester";
import { toRelayMessage, type RelayMessage } from "./relay";
import { TransferBox, type ReceivedItem, type SentItem } from "./transfer-box";
import { UsageTracker } from "./usage-tracker";

const MAX_LOGS = 1500;
/** 연결이 살아 있는지 확인하는 간격 */
const WATCH_INTERVAL_MS = 1000;
/**
 * 연결이 disconnected 등으로 바뀌어도 이 시간 안에 다시 connected가 되면 그대로 쓴다.
 * disconnected는 일시적일 수 있다(모바일 데이터 등). 이 시간이 지나거나 failed, closed가 되면 끊긴 것으로 본다.
 */
const DISCONNECT_GRACE_MS = 30_000;
/** 화면 공유를 멈췄다는 알림 (tcp로 보내는 Message.notice) */
const SCREEN_OFF = "screen:off";
/** 연결을 끊는다는 알림 */
const BYE: string = "bye";
/** 끊는다는 알림이 나갈 때까지 기다리는 시간 */
const BYE_WAIT_MS: number = 300;
const IDLE_TEST: TestState = { status: "idle" };

/** 연결을 맺는 중인 시도 한 건. 같은 종류에서는 하나만 진행한다. */
interface Attempt {
  route: { peer: string; connection: ConnectionType; sid: string };
  isCaller: boolean;
  /** 거는 쪽이 answer를 받았는지. 동시에 연결을 눌렀을 때 누구의 offer를 살릴지 정하는 데 쓴다. */
  answered: boolean;
}

export interface PeerInfo {
  id: string;
  name: string;
  device: string;
  ip: string | null;
}

/** 화면에 보여 줄 연결 상태 */
export type PeerState = "connecting" | "connected" | "failed" | "closed";

/** local: 같은 네트워크 방식(LocalConnection) / punch: 공인 주소 방식(UdpPunchConnection) */
export type ConnectionMode = "local" | "punch";

export interface PeerView {
  state: PeerState;
  /** tcp 연결을 맺을 때 쓴 방식 */
  mode?: ConnectionMode;
  reason?: string;
  /** 연결이 일시적으로 끊겨 복구를 기다리는 중 */
  unstable?: boolean;
  /** 마지막 ping의 왕복 시간 (ms) */
  rtt?: number;
  /** 내가 상대에게 화면을 공유하는 중 */
  sharing?: boolean;
  /** 화면 공유 시작·중지 안내 */
  screenNote?: string;
  /** 상대가 공유 중인 화면 */
  remoteScreen?: MediaStream | null;
}

export interface Snapshot {
  me: PeerInfo;
  /** 지금 쓰는 코드. 없으면 null */
  code: string | null;
  /** 내가 코드를 만든 쪽인지 */
  isHost: boolean;
  pairing: PairingState;
  partner: PeerInfo | null;
  link: PeerView | null;
  sent: readonly SentItem[];
  received: readonly ReceivedItem[];
  networkCheck: TestState;
  punchTest: TestState;
  server: ServerStatus;
  logs: readonly string[];
  /** 연결 채널에 접속하지 못한 상태 */
  offline: boolean;
  /** 상대가 '연결 끊기'를 눌러 처음 화면으로 온 상태 */
  partnerLeft: boolean;
}

export interface PeerManagerConfig {
  supabaseUrl: string;
  supabaseKey: string;
}

export class PeerManager {
  private readonly config: PeerManagerConfig;
  private readonly me: PeerInfo;
  private pairing: Pairing | null = null;
  private conns: Partial<ConnectionTypes> = {};
  private db: SupabaseClient | null = null;
  /** 로그를 DB에 넣는다. 시작할 때 만든다. */
  private logStore: LogStore | null = null;
  tester: PunchTester | null = null;
  readonly box: TransferBox;
  private readonly usage: UsageTracker;
  /** tcp 연결 위에서 큰 메시지를 나누고 합치는 객체 */
  private transfer: MessageTransfer | null = null;
  private readonly attempts: Map<ConnectionType, Attempt> = new Map<ConnectionType, Attempt>();
  /** 맺는 중인 영상 연결 */
  private opening: Promise<void> | null = null;
  private view: PeerView | null = null;
  /** 내가 상대에게 보내는 중인 화면 */
  private share: MediaStream | null = null;
  /** 연결이 connected가 아니게 된 시각 (복구를 기다리는 중인 연결) */
  private readonly unstableSince: Map<ConnectionType, number> = new Map<ConnectionType, number>();
  /** 내 공인 IP 확인. 같은 네트워크인지 정하려면 연결 전에 끝나야 한다 */
  private ipReady: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private logs: string[] = [];
  private partnerLeft: boolean = false;
  /** 마지막으로 연결을 걸 때 본 host의 hostStamp. 아직 건 적이 없으면 undefined */
  private dialedStamp: number | null | undefined = undefined;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private gen = 0; // start/stop마다 증가. 이전 start의 늦은 콜백을 무시하는 데 쓴다.
  private snapshot: Snapshot;

  constructor(config: PeerManagerConfig) {
    this.config = config;
    this.me = { id: newId(), name: randomName(), device: deviceLabel(), ip: null };
    this.usage = new UsageTracker((message: string): void => this.log(message));
    this.box = new TransferBox(
      (): void => this.emit(),
      (message: string): void => this.log(`[${this.tag()}] ${message}`),
      (kind: "file" | "text", size: number): void => this.usage.transferDone(kind, size),
    );
    this.snapshot = this.buildSnapshot();
  }

  // ===== 화면에 상태 넘기기 =====

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): Snapshot => this.snapshot;

  // ===== 시작과 끝 =====

  start(): void {
    if (this.db) return;
    const gen: number = ++this.gen;

    if (!this.config.supabaseUrl || !this.config.supabaseKey) {
      this.log("오류: SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY가 비어 있음");
      return;
    }

    // start마다 새 클라이언트를 만든다. 이전 채널이 정리되는 중이어도 섞이지 않는다.
    const db: SupabaseClient = createClient(this.config.supabaseUrl, this.config.supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    this.db = db;
    this.logStore = new LogStore(db, this.me.id, `${this.me.name} · ${this.me.device}`);
    this.tester = new PunchTester(db, this.me, (): void => this.emit(), (message: string, sid?: string | null): void => this.log(message, sid));
    this.tester.start();
    this.usage.visit();
    this.watchdog = setInterval((): void => this.check(), WATCH_INTERVAL_MS);
    document.addEventListener("visibilitychange", this.onVisible);

    this.ipReady = probePublicIp().then(
      (ip: string | null): void => {
        if (gen !== this.gen) return;
        this.me.ip = ip;
        this.log(`내 공인 주소: ${ip ?? "확인 실패"}`);
      },
      (e: unknown): void => this.log(`공인 주소 확인 실패: ${errorMessage(e)}`),
    );
  }

  stop(): void {
    this.gen++;
    this.close();
    this.tester?.stop();
    this.tester = null;
    this.logStore?.stop();
    this.logStore = null;
    const db: SupabaseClient | null = this.db;
    this.db = null;
    if (db) void db.removeAllChannels();
    this.emit();
  }

  /** 타이머와 연결, 공유 중인 화면, 받은 파일 주소를 모두 정리한다 */
  private close(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    document.removeEventListener("visibilitychange", this.onVisible);
    this.leave();
  }

  // ===== 상대 찾기 =====

  /** 코드를 만들고 상대를 기다린다 */
  host(): void {
    this.openPairing(Pairing.newCode(), true);
  }

  /** 상대가 만든 코드로 들어간다. 같은 코드로 다시 부르면 목록은 두고 연결만 다시 건다. */
  join(code: string): void {
    if (!isCode(code)) return;
    const current: Pairing | null = this.pairing;
    if (current && !current.isHost && current.code === code) {
      if (current.state === "paired" && !this.conns.tcp && !this.attempts.has("tcp")) this.run(() => this.open("tcp"));
      return;
    }
    this.openPairing(code, false);
  }

  /** 연결을 끊고(또는 기다리기를 그만두고) 목록을 지운다. 상대에게도 알려 상대 화면도 같이 정리한다. */
  disconnect(): void {
    const transfer: MessageTransfer | null = this.transfer;
    const pairing: Pairing | null = this.pairing;
    this.partnerLeft = false;
    if (!transfer || !this.conns.tcp?.connection.isArrive()) {
      this.leave();
      return;
    }
    this.box.clear();
    this.run(async (): Promise<void> => {
      try {
        await transfer.send(Message.notice(BYE));
        await new Promise<void>((resolve: () => void): void => void setTimeout(resolve, BYE_WAIT_MS));
      } finally {
        if (this.pairing === pairing) this.leave();
      }
    });
  }

  private openPairing(code: string, isHost: boolean): void {
    const db: SupabaseClient | null = this.db;
    if (!db) return;
    this.leave();
    this.partnerLeft = false;
    this.dialedStamp = undefined;
    const selfId: string = isHost ? this.me.id : guestId(code);
    const pairing: Pairing = new Pairing(db, code, isHost, this.me, selfId, (message: string): void => this.log(message));
    this.pairing = pairing;
    this.emit();
    void this.ipReady.then((): void => {
      if (this.pairing !== pairing) return; // 그사이에 그만뒀다
      pairing.start(
        (): void => {
          if (this.pairing !== pairing) return;
          this.dial(pairing);
          this.emit();
        },
        (payload: unknown): void => {
          const message: RelayMessage | null = toRelayMessage(payload);
          // 짝이 보낸 것만 받는다
          if (this.pairing !== pairing || !message || message.to !== pairing.selfId || message.from !== pairing.partner?.id) return;
          this.run(() => this.handleSignal(message));
        },
      );
    });
  }

  /**
   * 연결은 코드를 입력한 쪽이 건다. 처음 짝이 됐을 때 걸고,
   * 만든 쪽이 화면에 돌아와 presence를 새로 올렸는데 연결되어 있지 않으면 다시 건다.
   */
  private dial(pairing: Pairing): void {
    if (this.pairing !== pairing || pairing.isHost || pairing.state !== "paired") return;
    if (pairing.hostStamp === this.dialedStamp) return;
    const conn: DataPunchConnection | undefined = this.get("tcp");
    if (conn) {
      // 연결되어 있을 때 온 알림은 흘려보낸다. 불안정한 동안 온 것은 끊긴 뒤에 쓴다.
      if (conn.connection.isArrive()) this.dialedStamp = pairing.hostStamp;
      return;
    }
    if (this.attempts.get("tcp")?.answered) return; // 이미 펀칭 중이면 끝나기를 기다린다
    this.dialedStamp = pairing.hostStamp;
    this.run(() => this.open("tcp"));
  }

  /** 다른 앱이나 탭에 갔다가 돌아왔다. 상대에게 알리고, 끊겨 있으면 다시 건다. */
  private onVisible = (): void => {
    const pairing: Pairing | null = this.pairing;
    if (!pairing || document.visibilityState !== "visible") return;
    pairing.announce();
    const lost: boolean = this.view?.state === "failed" || this.view?.state === "closed";
    if (lost && !pairing.isHost && pairing.state === "paired" && !this.conns.tcp && !this.attempts.has("tcp")) {
      this.run(() => this.open("tcp"));
    }
  };

  /** 지금의 짝, 연결, 주고받은 목록을 모두 정리한다 */
  private leave(): void {
    this.stopScreenShare();
    this.box.clear();
    const pairing: Pairing | null = this.pairing;
    this.pairing = null;
    if (pairing) for (const attempt of this.attempts.values()) pairing.relay.cancel(attempt.route);
    this.attempts.clear();
    this.opening = null;
    this.dropConn("udp");
    this.dropConn("tcp");
    pairing?.close();
    this.view = null;
    this.emit();
  }

  // ===== 연결 =====

  /** 상대의 공인 IP가 내 것과 같은지 (같으면 같은 네트워크 방식으로 연결한다) */
  isSameNetwork(peer: PeerInfo): boolean {
    return Boolean(this.me.ip && peer.ip && this.me.ip === peer.ip);
  }

  /** 맺어 둔 연결. 없으면 undefined */
  private get<K extends ConnectionType>(type: K): ConnectionTypes[K] | undefined {
    return this.conns[type];
  }

  private ping(): void {
    const transfer: MessageTransfer | null = this.transfer;
    if (transfer) this.run(() => transfer.send(Message.ping(performance.now())));
  }

  /** 연결된 상대에게 내 화면을 공유한다. 버튼 클릭 핸들러 안에서 바로 호출해야 한다. */
  startScreenShare(): void {
    if (!this.get("tcp")?.connection.isArrive() || this.share) return;
    // getDisplayMedia는 사용자 클릭 직후에만 허용되므로, 아래 어떤 await보다 먼저 부른다.
    let capture: Promise<MediaStream>;
    try {
      capture = navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    } catch (e) {
      this.setView({ screenNote: `화면 공유 실패: ${errorMessage(e)}` });
      return;
    }
    this.run(async (): Promise<void> => {
      let stream: MediaStream | null = null;
      try {
        stream = await capture;
        const track: MediaStreamTrack | undefined = stream.getVideoTracks()[0];
        if (!track) throw new Error("영상 트랙이 없음");
        const size: MediaTrackSettings = track.getSettings();
        this.log(`[${this.tag()}] 화면 캡처 시작 (${size.width ?? "?"}x${size.height ?? "?"}) → 영상 연결 확인`);
        this.setView({ screenNote: "영상 연결 중…" });
        const reused: boolean = this.get("udp")?.connection.isArrive() === true;
        const video: VideoPunchConnection = await this.ensureUdp();
        this.log(`[${this.tag()}] 영상 연결 ${reused ? "재사용" : "준비됨"} → 영상 올리는 중`);
        await video.publish(stream);
        this.share = stream;
        track.onended = () => this.stopScreenShare(); // 브라우저의 "공유 중지"
        this.log(`[${this.tag()}] 화면 공유 시작`);
        this.setView({ sharing: true, screenNote: undefined });
      } catch (e) {
        if (stream) stopStream(stream);
        const text: string = e instanceof DOMException && e.name === "NotAllowedError" ? "공유가 취소됨" : errorMessage(e);
        this.log(`[${this.tag()}] 화면 공유 실패: ${text}`);
        this.setView({ sharing: false, screenNote: `화면 공유 실패: ${text}` });
      }
    });
  }

  stopScreenShare(): void {
    const stream: MediaStream | null = this.share;
    if (!stream) return;
    this.share = null;
    stopStream(stream);
    this.setView({ sharing: false });
    this.log(`[${this.tag()}] 화면 공유 중지`);
    // 영상 쪽의 멈춤 알림(mute)은 몇 초 늦게 오므로, tcp로도 바로 알린다
    this.run(async (): Promise<void> => {
      await Promise.allSettled([this.get("udp")?.unpublish(), this.transfer?.send(Message.notice(SCREEN_OFF))]);
    });
  }

  // ===== 연결 맺기 =====

  /** 내가 먼저 거는 쪽으로 연결 한 건을 맺는다 */
  private async open(type: ConnectionType): Promise<void> {
    const partner: PeerInfo | null | undefined = this.pairing?.partner;
    if (!partner) return;
    // 연결 방식은 거는 쪽만 정한다: 상대 공인 IP가 내 공인 IP와 같으면 같은 네트워크 방식
    const local: boolean = this.isSameNetwork(partner);
    const attempt: Attempt = this.newAttempt(type, newId(), true);
    this.log(`[${this.tag()}] ${type} 연결 시도 (${MODE_TEXT[local ? "local" : "punch"]})`, attempt.route.sid);
    if (type === "tcp") this.setView({ state: "connecting", reason: undefined, mode: local ? "local" : "punch" });
    await this.establish(type, attempt, local);
  }

  /** 상대가 보낸 offer/answer/ready를 알맞은 중계에 넘긴다 */
  private async handleSignal(message: RelayMessage): Promise<void> {
    const current: Attempt | undefined = this.attempts.get(message.connection);
    if (message.type === "answer") {
      if (current?.isCaller && current.route.sid === message.sid) {
        this.log(`[${this.tag()}] ${message.connection} answer 수신`);
        current.answered = true;
        this.pairing?.relay.deliver(message);
      }
      return;
    }
    if (message.type === "ready") {
      if (current && !current.isCaller && current.route.sid === message.sid) this.pairing?.relay.deliver(message);
      return;
    }
    // 양쪽이 동시에 건 경우(영상 연결): id가 작은 쪽의 offer만 살린다
    const selfId: string = this.pairing?.selfId ?? this.me.id;
    if (current?.isCaller && !current.answered && selfId < message.from) {
      this.log(`동시 연결 시도: 내 ${message.connection} offer를 유지`);
      return;
    }
    const attempt: Attempt = this.newAttempt(message.connection, message.sid, false);
    // 받는 쪽은 판단하지 않고 거는 쪽이 offer에 실어 보낸 방식을 따른다
    const local: boolean = message.local === true;
    this.log(`[${this.tag()}] ${message.connection} offer 수신 (${MODE_TEXT[local ? "local" : "punch"]}) → answer 생성`);
    if (message.connection === "tcp") this.setView({ state: "connecting", reason: undefined, mode: local ? "local" : "punch" });
    // 받은 offer는 쌓아 두지 않고 연결을 맺는 쪽으로 바로 넘긴다
    await this.establish(message.connection, attempt, local, message.sdp);
  }

  /** 펀칭을 끝내 연결을 보관한다. 실패는 화면 상태에 남긴다. */
  private async establish(type: ConnectionType, attempt: Attempt, local: boolean, offer?: string): Promise<void> {
    const pairing: Pairing | null = this.pairing;
    const superseded = (): boolean => this.attempts.get(type) !== attempt;
    try {
      if (!pairing) throw new Error("연결할 상대가 없음");
      const handshake: Handshake = { relay: pairing.relay, route: attempt.route, isCaller: attempt.isCaller, offer };
      switch (type) {
        case "tcp": {
          const conn: DataPunchConnection = await ConnectionFactory.creators.tcp(handshake, local, this.connLog(type, attempt.route.sid));
          if (superseded()) conn.connection.close();
          else this.attachTcp(conn, attempt.isCaller);
          return;
        }
        case "udp": {
          const conn: VideoPunchConnection = await ConnectionFactory.creators.udp(handshake, local, this.connLog(type, attempt.route.sid));
          if (superseded()) conn.connection.close();
          else this.attachUdp(conn);
          return;
        }
        default: {
          // 새 연결 종류를 추가하고 여기서 빠뜨리면 컴파일 에러가 난다
          const unreachable: never = type;
          throw new Error(`알 수 없는 연결 종류: ${String(unreachable)}`);
        }
      }
    } catch (e) {
      if (superseded()) return; // 새 시도로 바뀌어 중단된 것이므로 알리지 않는다
      const reason: string = errorMessage(e);
      this.log(`[${this.tag()}] ${type} 연결 실패: ${reason}`, attempt.route.sid);
      if (type === "tcp") this.setView({ state: "failed", reason });
      else this.setView({ screenNote: `영상 연결 실패: ${reason}` });
    } finally {
      const latest: boolean = !superseded();
      if (latest) this.attempts.delete(type);
      pairing?.relay.cancel(attempt.route);
      // 펀칭 중에 만든 쪽이 돌아왔다고 알렸으면 실패한 뒤 한 번 더 건다
      if (latest && type === "tcp" && pairing) this.dial(pairing);
    }
  }

  private attachTcp(conn: DataPunchConnection, isCaller: boolean): void {
    this.dropConn("tcp");
    this.conns.tcp = conn;
    const transfer: MessageTransfer = new MessageTransfer(conn);
    transfer.handle((message: Message, id: string | null): void => this.onMessage(message, id));
    this.transfer = transfer;
    this.box.attach(transfer);
    this.log(`[${this.tag()}] tcp 연결됨`);
    this.setView({ state: "connected", reason: undefined, unstable: false });
    if (isCaller) this.ping();
  }

  private attachUdp(conn: VideoPunchConnection): void {
    this.dropConn("udp");
    this.conns.udp = conn;
    conn.onStream((stream: MediaStream | null) => {
      this.log(`[${this.tag()}] 상대 화면 ${stream ? "수신 시작" : "멈춤"} (영상 연결 알림)`);
      this.setView({ remoteScreen: stream });
    });
    this.log(`[${this.tag()}] udp(영상) 연결됨`);
  }

  /** 영상 연결이 있으면 그것을, 없으면 새로 맺어서 돌려준다 */
  private async ensureUdp(): Promise<VideoPunchConnection> {
    const current: VideoPunchConnection | undefined = this.get("udp");
    if (current?.connection.isArrive()) return current;
    this.opening ??= this.open("udp").finally((): void => {
      this.opening = null;
    });
    await this.opening;
    const conn: VideoPunchConnection | undefined = this.get("udp");
    if (!conn) throw new Error("영상 연결 실패");
    return conn;
  }

  private newAttempt(type: ConnectionType, sid: string, isCaller: boolean): Attempt {
    const pairing: Pairing | null = this.pairing;
    if (!pairing?.partner) throw new Error("연결할 상대가 없음");
    const previous: Attempt | undefined = this.attempts.get(type);
    if (previous) pairing.relay.cancel(previous.route); // 같은 종류로 진행 중이던 시도는 중단한다
    const attempt: Attempt = { route: { peer: pairing.partner.id, connection: type, sid }, isCaller, answered: false };
    this.attempts.set(type, attempt);
    return attempt;
  }

  // ===== 연결 보관 =====

  private dropConn(type: ConnectionType): void {
    const conn: ConnectionTypes[ConnectionType] | undefined = this.conns[type];
    if (!conn) return;
    delete this.conns[type];
    this.unstableSince.delete(type);
    if (type === "tcp") {
      this.transfer?.dispose();
      this.transfer = null;
      this.box.detach();
    }
    conn.connection.close();
  }

  /**
   * 열려 있는 연결이 살아 있는지 주기적으로 확인한다. 끊겼으면 정리하고 화면에 알린다.
   * connected가 아니게 되어도 failed, closed가 아니면 DISCONNECT_GRACE_MS 동안은 닫지 않고 복구를 기다린다.
   */
  private check(): void {
    const now: number = performance.now();
    for (const type of CONNECTION_TYPES) {
      const conn: ConnectionTypes[ConnectionType] | undefined = this.conns[type];
      if (!conn) continue;
      const { pc }: { pc: RTCPeerConnection } = conn.connection;
      const states: string = `연결 ${pc.connectionState}, ICE ${pc.iceConnectionState}`;
      if (pc.connectionState === "connected") {
        if (this.unstableSince.delete(type)) {
          this.log(`[${this.tag()}] ${type} 연결 복구`);
          if (type === "tcp") this.setView({ unstable: false });
        }
        continue;
      }
      if (pc.connectionState !== "failed" && pc.connectionState !== "closed") {
        const since: number | undefined = this.unstableSince.get(type);
        if (since === undefined) {
          this.unstableSince.set(type, now);
          this.log(`[${this.tag()}] ${type} 연결 불안정 (${states}) → 복구를 기다림`);
          if (type === "tcp") this.setView({ unstable: true });
          continue;
        }
        if (now - since < DISCONNECT_GRACE_MS) continue;
      }
      this.dropConn(type);
      this.log(`[${this.tag()}] ${type} 연결 끊김 (${states})`);
      if (type === "tcp") {
        this.setView({ state: "closed", unstable: false, remoteScreen: null });
        if (this.pairing) this.dial(this.pairing);
      }
      if (type === "udp") {
        this.setView({ remoteScreen: null });
        this.stopScreenShare();
      }
    }
  }

  // ===== 받은 메시지 =====

  private onMessage(message: Message, id: string | null): void {
    switch (message.type) {
      case "ping": {
        const t: Message["data"] = message.data;
        const transfer: MessageTransfer | null = this.transfer;
        if (typeof t === "number" && transfer) this.run(() => transfer.send(Message.pong(t)));
        break;
      }
      case "pong": {
        if (typeof message.data !== "number") break;
        const rtt: number = performance.now() - message.data;
        this.log(`[${this.tag()}] pong 수신 (왕복 ${rtt.toFixed(1)}ms)`);
        this.setView({ rtt });
        break;
      }
      case "file":
      case "text":
        this.box.receive(message, id);
        break;
      case "notice":
        if (message.data === BYE) {
          this.log(`[${this.tag()}] 상대가 연결을 끊음`);
          this.partnerLeft = true;
          this.leave();
        } else if (message.data === SCREEN_OFF) {
          // 상대가 화면 공유를 멈췄다고 tcp로 알려 온 경우
          this.log(`[${this.tag()}] 상대 화면 멈춤 (tcp 알림)`);
          this.setView({ remoteScreen: null });
        }
        break;
    }
  }

  // ===== 공통 =====

  private setView(patch: Partial<PeerView>): void {
    if (!this.pairing) return; // 정리한 뒤에 온 늦은 알림
    this.view = { ...(this.view ?? { state: "connecting" }), ...patch };
    this.emit();
  }

  /** 연결 한 건이 진행되는 과정을 로그에 남기는 함수. 어느 상대의 어느 종류인지 앞에 붙인다. */
  private connLog(type: ConnectionType, sid: string): (message: string) => void {
    const tag: string = this.tag();
    return (message: string): void => this.log(`[${tag}] ${type}: ${message}`, sid);
  }

  private tag(): string {
    return this.pairing?.partner?.name ?? "상대";
  }

  /** 화면 로그에 남기고 DB에도 넣는다. sid는 연결 한 건에 속한 줄일 때 붙인다. */
  private log(msg: string, sid: string | null = null): void {
    this.logs = [...this.logs, `[${new Date().toLocaleTimeString()}] ${msg}`].slice(-MAX_LOGS);
    console.log(msg);
    this.logStore?.add(msg, sid);
    this.emit();
  }

  private run(fn: () => Promise<void>): void {
    fn().catch((e: unknown) => this.log(`오류: ${errorMessage(e)}`));
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const fn of this.listeners) fn();
  }

  private buildSnapshot(): Snapshot {
    return {
      me: { ...this.me },
      code: this.pairing?.code ?? null,
      isHost: this.pairing?.isHost ?? false,
      pairing: this.pairing?.state ?? "idle",
      partner: this.pairing?.partner ?? null,
      link: this.view,
      sent: this.box.sent,
      received: this.box.received,
      networkCheck: this.tester?.networkCheck ?? IDLE_TEST,
      punchTest: this.tester?.punchTest ?? IDLE_TEST,
      server: this.tester?.server ?? "checking",
      logs: this.logs,
      offline: this.pairing?.offline ?? false,
      partnerLeft: this.partnerLeft,
    };
  }
}

const MODE_TEXT: Record<ConnectionMode, string> = { local: "같은 네트워크 방식", punch: "공인 주소 방식" };

function stopStream(stream: MediaStream): void {
  for (const t of stream.getTracks()) {
    t.onended = null;
    t.stop();
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
