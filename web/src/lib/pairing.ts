// 코드 하나로 두 기기를 만나게 한다. 두 기기가 Supabase 채널 pair:<code>에 들어와 서로를 확인한다.
// 코드를 만든 쪽(host)이 먼저 온 한 기기를 짝으로 정해 presence에 적는다. 그 뒤에 온 기기는 full이 된다.
// 코드를 입력한 쪽(guest)은 자기가 짝으로 적히면 연결을 건다 (거는 것은 PeerManager가 한다).

import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import type { PeerInfo } from "./peer-manager";
import { SIGNAL_EVENT, SupabaseRelay } from "./supabase-relay";

export type PairingState = "idle" | "waiting" | "paired" | "full";

export const isCode = (value: string): boolean => /^\d{6}$/.test(value);

/** presence에 올라온 다른 기기 하나 */
interface Member {
  info: PeerInfo;
  host: boolean;
  /** host만 값이 있다. 짝으로 정한 기기의 id */
  guest: string | null;
  /** 마지막으로 presence를 올린 시각. 화면에 돌아올 때마다 새로 올라온다 */
  at: number | null;
}

export class Pairing {
  readonly relay: SupabaseRelay;
  partner: PeerInfo | null = null;
  state: PairingState = "waiting";
  /** 연결 채널에 접속하지 못한 상태 */
  offline: boolean = false;
  /** guest만 쓴다. host가 마지막으로 presence를 올린 시각 */
  hostStamp: number | null = null;
  /** 채널에 한 번이라도 들어갔는지. 들어가기 전에는 track을 부를 수 없다 */
  private joined: boolean = false;
  private readonly channel: RealtimeChannel;
  /** host가 정한 짝의 id. 한 번 정하면 바꾸지 않는다 (코드를 닫는다) */
  private locked: string | null = null;

  constructor(
    private readonly db: SupabaseClient,
    readonly code: string,
    readonly isHost: boolean,
    private readonly me: PeerInfo,
    /** 이 채널에서 쓰는 내 id. guest는 다시 들어와도 같은 값이다 */
    readonly selfId: string,
    private readonly log: (message: string) => void,
  ) {
    this.channel = db.channel(`pair:${code}`, { config: { presence: { key: selfId }, broadcast: { self: false } } });
    this.relay = new SupabaseRelay(this.channel, selfId);
  }

  /** 숫자 6자리 */
  static newCode(): string {
    const value: number = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
    return String(value).padStart(6, "0");
  }

  /**
   * @param onPartner 상대 목록이나 접속 상태가 바뀔 때마다 부른다 (partner, state, offline을 다시 읽는다)
   * @param onSignal  채널로 온 offer/answer/ready
   */
  start(onPartner: () => void, onSignal: (payload: unknown) => void): void {
    this.channel.on("presence", { event: "sync" }, (): void => {
      this.onPresence();
      onPartner();
    });
    this.channel.on("broadcast", { event: SIGNAL_EVENT }, (message: { [key: string]: unknown }): void => onSignal(message.payload));
    this.channel.subscribe((status: string): void => {
      this.log(`연결 채널 상태: ${status}`);
      this.offline = status !== "SUBSCRIBED";
      if (status === "SUBSCRIBED") {
        this.joined = true;
        this.track();
      }
      onPartner();
    });
  }

  /** 화면에 돌아왔다고 상대에게 알린다 (presence를 다시 올린다) */
  announce(): void {
    if (this.joined) this.track();
  }

  close(): void {
    this.relay.close();
    void this.db.removeChannel(this.channel);
  }

  private track(): void {
    const { name, device, ip }: PeerInfo = this.me;
    void this.channel.track({ id: this.selfId, name, device, ip, host: this.isHost, guest: this.locked, at: Date.now() });
  }

  private onPresence(): void {
    const members: Member[] = [];
    for (const [key, metas] of Object.entries(this.channel.presenceState())) {
      if (key === this.selfId || metas.length === 0) continue;
      const meta: Record<string, unknown> = metas[metas.length - 1];
      members.push({
        info: toPeerInfo(key, meta),
        host: meta.host === true,
        guest: typeof meta.guest === "string" ? meta.guest : null,
        at: typeof meta.at === "number" ? meta.at : null,
      });
    }

    if (this.isHost) {
      if (this.locked === null) {
        const guest: Member | undefined = members.find((m: Member): boolean => !m.host);
        if (!guest) return;
        this.locked = guest.info.id;
        this.partner = guest.info;
        this.state = "paired";
        this.track(); // 짝이 누구인지 알린다
        return;
      }
      const mine: Member | undefined = members.find((m: Member): boolean => m.info.id === this.locked);
      if (mine) this.partner = mine.info;
      return;
    }

    const host: Member | undefined = members.find((m: Member): boolean => m.host);
    if (!host || host.guest === null) return; // 아직 없거나 잠깐 빠졌으면 하던 상태를 둔다
    if (host.guest === this.selfId) {
      this.hostStamp = host.at;
      this.partner = host.info;
      this.state = "paired";
    } else {
      this.state = "full";
    }
  }
}

// ===== 상대가 보낸 값 검사 (채널은 누구나 쓸 수 있으므로 형태를 확인한다) =====

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

export function toPeerInfo(key: string, meta: Record<string, unknown>): PeerInfo {
  return {
    id: key,
    name: str(meta.name, 40) ?? key,
    device: str(meta.device, 40) ?? "",
    ip: str(meta.ip, 64),
  };
}
