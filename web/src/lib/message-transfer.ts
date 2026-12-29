// 큰 메시지를 조각으로 나누어 보내고, 받은 조각을 다시 합친다. TcpConnection 위에서 동작한다.

import type { DataPunchConnection } from "./data-punch-connection";
import { newId } from "./identity";
import { CHUNK_SIZE, Message, type ChunkInfo } from "./message";

/** 동시에 합치는 중인 메시지 수 */
const MAX_ASSEMBLIES = 8;
/** 조각이 이 시간 동안 오지 않으면 합치던 메시지를 버린다 */
const ASSEMBLY_IDLE_MS = 30_000;
/** 보내던 쪽이 "이 메시지는 더 안 보낸다"고 알리는 notice의 앞부분. 뒤에 메시지 id가 온다 */
const CANCEL_PREFIX: string = "cancel:";
/** 받는 쪽이 "이 메시지는 그만 보내라"고 알리는 notice의 앞부분 */
const STOP_PREFIX: string = "stop:";

/** 조각으로 오는 파일의 진행 상황 */
export interface Incoming {
  id: string;
  name: string;
  /** 받은 바이트 */
  done: number;
  /** 전체 바이트. 조각 수로 어림한 값이라 마지막 조각 크기만큼 클 수 있다 */
  size: number;
  /** stopped: 보낸 쪽이 취소 / failed: 조각이 더 오지 않음 */
  state: "receiving" | "stopped" | "failed";
}

/** 보내기가 취소로 끝났을 때의 예외. by는 누가 취소했는지 */
export class CancelledError extends Error {
  constructor(readonly by: "me" | "peer") {
    super(by === "me" ? "취소함" : "상대가 취소함");
  }
}

interface Assembly {
  type: "text" | "file";
  name: string | null;
  mime: string | null;
  total: number;
  /** 받은 조각. 번호 → 내용 (받은 만큼만 메모리를 쓴다) */
  parts: Map<number, ArrayBuffer>;
  received: number;
  bytes: number;
  timer: ReturnType<typeof setTimeout>;
}

export class MessageTransfer {
  private handler: ((message: Message, id: string | null) => void) | null = null;
  private listener: ((incoming: Incoming) => void) | null = null;
  /** 보내는 중인 메시지 id → 취소한 쪽 (취소하지 않았으면 null) */
  private readonly sending: Map<string, "me" | "peer" | null> = new Map<string, "me" | "peer" | null>();
  private readonly assemblies = new Map<string, Assembly>();
  /** 내가 거둔 메시지 id. 이미 오고 있던 조각은 버린다 */
  private readonly refused: Set<string> = new Set<string>();

  constructor(private readonly connection: DataPunchConnection) {
    connection.handle((message: Message): void => this.receive(message));
  }

  /**
   * 메시지를 보낸다. 크면 조각으로 나누어 보내고, 조각을 보낼 때마다 onProgress(보낸 바이트, 전체 바이트)를 부른다.
   * id는 이 메시지를 취소할 때 쓴다. 취소되면 CancelledError로 끝난다.
   */
  async send(message: Message, onProgress?: (sent: number, total: number) => void, id: string = newId()): Promise<void> {
    const bytes: Uint8Array | null = toBytes(message);
    if (bytes === null || bytes.byteLength <= CHUNK_SIZE) {
      await this.connection.send(message);
      onProgress?.(bytes?.byteLength ?? 0, bytes?.byteLength ?? 0);
      return;
    }
    const total: number = Math.ceil(bytes.byteLength / CHUNK_SIZE);
    this.sending.set(id, null);
    try {
      for (let index = 0; index < total; index++) {
        const by: "me" | "peer" | null = this.sending.get(id) ?? null;
        if (by !== null) {
          if (by === "me") await this.connection.send(Message.notice(`${CANCEL_PREFIX}${id}`));
          throw new CancelledError(by);
        }
        const part: ArrayBuffer = bytes.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE).buffer;
        await this.connection.send(Message.piece(message, part, { id, index, total }));
        onProgress?.(Math.min((index + 1) * CHUNK_SIZE, bytes.byteLength), bytes.byteLength);
      }
    } finally {
      this.sending.delete(id);
    }
  }

  /** 보내는 중인 메시지를 멈춘다. 남은 조각은 보내지 않고, send는 CancelledError로 끝난다. */
  cancel(id: string): void {
    if (this.sending.has(id)) this.sending.set(id, "me");
  }

  /** 받는 중인 메시지를 거둔다. 상대에게 그만 보내라고 알린다. */
  refuse(id: string): void {
    if (!this.assemblies.has(id)) return;
    this.drop(id);
    this.refused.add(id);
    this.connection.send(Message.notice(`${STOP_PREFIX}${id}`)).catch((): void => undefined);
  }

  /** 완성된 메시지를 받을 함수를 등록한다. id는 조각으로 온 메시지만 있다 */
  handle(handler: (message: Message, id: string | null) => void): void {
    this.handler = handler;
  }

  /** 조각으로 오는 파일의 진행 상황을 받을 함수를 등록한다 */
  onIncoming(listener: (incoming: Incoming) => void): void {
    this.listener = listener;
  }

  /** 합치던 메시지를 모두 버린다 (연결을 닫을 때) */
  dispose(): void {
    for (const a of this.assemblies.values()) clearTimeout(a.timer);
    this.assemblies.clear();
    this.handler = null;
    this.listener = null;
  }

  private receive(message: Message): void {
    if (message.type === "notice" && typeof message.data === "string") {
      if (message.data.startsWith(CANCEL_PREFIX)) {
        this.abandon(message.data.slice(CANCEL_PREFIX.length), "stopped");
        return;
      }
      if (message.data.startsWith(STOP_PREFIX)) {
        const id: string = message.data.slice(STOP_PREFIX.length);
        if (this.sending.has(id)) this.sending.set(id, "peer");
        return;
      }
    }
    if (!message.chunk) {
      this.handler?.(message, null);
      return;
    }
    if (this.refused.has(message.chunk.id)) return;
    const done: Message | null = this.add(message, message.chunk);
    if (done) this.handler?.(done, message.chunk.id);
  }

  /** 합치던 메시지를 버리고 알린다 */
  private abandon(id: string, state: "stopped" | "failed"): void {
    const a: Assembly | undefined = this.assemblies.get(id);
    if (!a) return;
    this.drop(id);
    this.report(id, a, state);
  }

  private report(id: string, a: Assembly, state: Incoming["state"]): void {
    if (a.type !== "file") return;
    this.listener?.({ id, name: a.name ?? "이름 없음", done: a.bytes, size: Math.max(a.total * CHUNK_SIZE, a.bytes), state });
  }

  /** 조각 하나를 더한다. 마지막 조각이면 합친 메시지를 돌려준다. */
  private add(piece: Message, chunk: ChunkInfo): Message | null {
    if (!(piece.data instanceof ArrayBuffer) || (piece.type !== "text" && piece.type !== "file")) return null;
    let a: Assembly | undefined = this.assemblies.get(chunk.id);
    if (!a) {
      if (this.assemblies.size >= MAX_ASSEMBLIES) return null;
      a = {
        type: piece.type,
        name: piece.name,
        mime: piece.mime,
        total: chunk.total,
        parts: new Map<number, ArrayBuffer>(),
        received: 0,
        bytes: 0,
        timer: setTimeout((): void => this.abandon(chunk.id, "failed"), ASSEMBLY_IDLE_MS),
      };
      this.assemblies.set(chunk.id, a);
    }
    // 같은 id의 조각은 처음 받은 조각과 같은 메시지여야 한다
    if (a.type !== piece.type || a.total !== chunk.total || a.parts.has(chunk.index)) return null;
    a.parts.set(chunk.index, piece.data);
    a.received++;
    a.bytes += piece.data.byteLength;
    clearTimeout(a.timer);
    a.timer = setTimeout((): void => this.abandon(chunk.id, "failed"), ASSEMBLY_IDLE_MS);
    if (a.received < a.total) {
      this.report(chunk.id, a, "receiving");
      return null;
    }
    this.drop(chunk.id);
    return join(a);
  }

  private drop(id: string): void {
    const a: Assembly | undefined = this.assemblies.get(id);
    if (a) clearTimeout(a.timer);
    this.assemblies.delete(id);
  }
}

/** 조각으로 나눌 수 있는 메시지(text, file)의 내용을 바이트로 바꾼다. 나눌 수 없는 메시지는 null. */
function toBytes(message: Message): Uint8Array | null {
  if (message.type === "file" && message.data instanceof ArrayBuffer) return new Uint8Array(message.data);
  if (message.type === "text" && typeof message.data === "string") return new TextEncoder().encode(message.data);
  return null;
}

function join(a: Assembly): Message {
  const out = new Uint8Array(a.bytes);
  let offset = 0;
  for (let i = 0; i < a.total; i++) {
    const p = a.parts.get(i);
    if (!p) continue;
    out.set(new Uint8Array(p), offset);
    offset += p.byteLength;
  }
  if (a.type === "text") return Message.text(new TextDecoder().decode(out));
  return Message.file(out.buffer, a.name ?? "이름 없음", a.mime ?? "");
}
