// Supabase 로비에 기기 하나로 접속해, 내 앞으로 온 offer에 answer를 보내고 결과를 돌려준다.
// 메시지 형태는 web/src/lib/relay.ts의 RelayMessage와 같다.

import type { RealtimeChannel } from "@supabase/supabase-js";
import type { Log, LogContext, OfferRequest, PunchResult } from "./punch-server.ts";

export const LOBBY_TOPIC: string = "lobby";
export const SIGNAL_EVENT: string = "signal";
export const RESULT_EVENT: string = "punch-result";

const MAX_ID_LENGTH: number = 64;
const MAX_SDP_LENGTH: number = 60000;

export interface OfferMessage {
  from: string;
  sid: string;
  connection: "tcp" | "udp";
  sdp: string;
}

export interface SignalingOptions {
  me: string;
  name: string;
  publicIp: string;
  answer: (request: OfferRequest) => Promise<string | null>;
  log: Log;
}

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH;

/** 로비는 누구나 쓸 수 있으므로 형태를 확인한다. 내 앞으로 온 offer가 아니면 null. */
export function toOfferMessage(payload: unknown, me: string): OfferMessage | null {
  if (!payload || typeof payload !== "object") return null;
  const { from, to, sid, type, connection, sdp }: Record<string, unknown> = payload as Record<string, unknown>;
  if (type !== "offer" || to !== me || !isId(from) || !isId(sid)) return null;
  if (connection !== "tcp" && connection !== "udp") return null;
  if (typeof sdp !== "string" || sdp.length === 0 || sdp.length > MAX_SDP_LENGTH) return null;
  return { from, sid, connection, sdp };
}

export class Signaling {
  private readonly channel: RealtimeChannel;
  private readonly options: SignalingOptions;

  constructor(channel: RealtimeChannel, options: SignalingOptions) {
    this.channel = channel;
    this.options = options;
  }

  start(): void {
    this.channel.on("broadcast", { event: SIGNAL_EVENT }, (event: { [key: string]: unknown }): void => {
      const offer: OfferMessage | null = toOfferMessage(event.payload, this.options.me);
      if (offer) void this.handle(offer);
    });
    this.channel.subscribe((status: string): void => {
      this.options.log(`로비 상태: ${status}`, null);
      // 끊겼다가 다시 접속해도 목록에 나오도록 접속할 때마다 알린다
      if (status === "SUBSCRIBED") {
        void this.channel.track({ id: this.options.me, name: this.options.name, device: "서버", ip: this.options.publicIp });
      }
    });
  }

  async sendResult(result: PunchResult): Promise<void> {
    const { clientId, sid, ok, reason }: PunchResult = result;
    await this.send(RESULT_EVENT, { from: this.options.me, to: clientId, sid, ok, reason }, { clientId, sid });
  }

  private async handle(offer: OfferMessage): Promise<void> {
    const context: LogContext = { clientId: offer.from, sid: offer.sid };
    try {
      const sdp: string | null = await this.options.answer({ clientId: offer.from, sid: offer.sid, sdp: offer.sdp });
      if (sdp === null) return;
      const answer: Record<string, unknown> = {
        from: this.options.me,
        to: offer.from,
        sid: offer.sid,
        connection: offer.connection,
        type: "answer",
        sdp,
        local: false,
      };
      await this.send(SIGNAL_EVENT, answer, context);
    } catch (e) {
      this.options.log(`offer 처리 실패: ${e instanceof Error ? e.message : String(e)}`, context);
    }
  }

  private async send(event: string, payload: Record<string, unknown>, context: LogContext): Promise<void> {
    const status: string = await this.channel.send({ type: "broadcast", event, payload });
    if (status !== "ok") this.options.log(`Supabase 전송 실패 (${event}): ${status}`, context);
  }
}
