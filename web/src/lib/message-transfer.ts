// 큰 메시지를 조각으로 나누어 보내고, 받은 조각을 다시 합친다. TcpConnection 위에서 동작한다.
// 파일은 통째로 메모리에 올리지 않는다: 보낼 때는 조금씩 읽고, 받은 조각은 FileSink(디스크)에 바로 쓴다.

import type { DataPunchConnection } from "./data-punch-connection";
import { openSink, type FileSink } from "./file-sink";
import { newId } from "./identity";
import { CHUNK_SIZE, Message, type ChunkInfo, type MessageData } from "./message";

/** 보낼 파일을 한 번에 읽는 크기. CHUNK_SIZE의 배수다 */
const READ_SIZE: number = CHUNK_SIZE * 64;

/** 동시에 합치는 중인 메시지 수 */
const MAX_ASSEMBLIES = 8;
/** 조각이 이 시간 동안 오지 않으면 합치던 메시지를 버린다 */
const ASSEMBLY_IDLE_MS = 30_000;
/** 보내던 쪽이 "이 메시지는 더 안 보낸다"고 알리는 notice의 앞부분. 뒤에 메시지 id가 온다 */
const CANCEL_PREFIX: string = "cancel:";
/** 받는 쪽이 "이 메시지는 그만 보내라"고 알리는 notice의 앞부분 */
const STOP_PREFIX: string = "stop:";
/** 받는 쪽이 "저장하지 못했다"고 알리는 notice의 앞부분 */
const FAIL_PREFIX: string = "fail:";

/** 조각으로 오는 파일의 진행 상황 */
export interface Incoming {
  id: string;
  name: string;
  /** 받은 바이트 */
  done: number;
  /** 전체 바이트. 조각 수로 어림한 값이라 마지막 조각 크기만큼 클 수 있다 */
  size: number;
  /** stopped: 보낸 쪽이 취소 / failed: 조각이 더 오지 않거나 저장하지 못함 */
  state: "receiving" | "stopped" | "failed";
  /** 저장하지 못했을 때의 이유 */
  reason?: string;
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
  /** text만. 받은 조각을 순서대로 모은다 */
  parts: ArrayBuffer[];
  /** file만. 받은 조각을 바로 쓰는 곳 */
  sink: FileSink | null;
  /** 받은 조각 수. 다음에 올 조각의 번호이기도 하다 (DataChannel은 순서를 지킨다) */
  received: number;
  bytes: number;
  timer: ReturnType<typeof setTimeout>;
}

export class MessageTransfer {
  private handler: ((message: Message, id: string | null) => void) | null = null;
  private listener: ((incoming: Incoming) => void) | null = null;
  /** 보내는 중인 메시지 id → 멈추는 이유 (취소한 쪽, 상대가 받지 못함. 계속이면 null) */
  private readonly sending: Map<string, "me" | "peer" | "failed" | null> = new Map<string, "me" | "peer" | "failed" | null>();
  private rejected: ((id: string) => void) | null = null;
  private disposed: boolean = false;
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
    const source: Source | null = toSource(message);
    if (source === null || source.size <= CHUNK_SIZE) {
      // 작은 파일은 읽어서 한 번에 보낸다
      const whole: Message =
        message.data instanceof Blob ? Message.file(await message.data.arrayBuffer(), message.name ?? "", message.mime ?? "") : message;
      await this.connection.send(whole);
      onProgress?.(source?.size ?? 0, source?.size ?? 0);
      return;
    }
    const size: number = source.size;
    const total: number = Math.ceil(size / CHUNK_SIZE);
    this.sending.set(id, null);
    try {
      let block: Uint8Array = new Uint8Array(0);
      let blockStart: number = 0;
      for (let index = 0; index < total; index++) {
        const by: "me" | "peer" | "failed" | null = this.sending.get(id) ?? null;
        if (by === "failed") throw new Error("상대가 받지 못함");
        if (by !== null) {
          if (by === "me") await this.connection.send(Message.notice(`${CANCEL_PREFIX}${id}`));
          throw new CancelledError(by);
        }
        const start: number = index * CHUNK_SIZE;
        if (start >= blockStart + block.byteLength) {
          try {
            block = await source.read(start, start + READ_SIZE);
          } catch (e) {
            await this.connection.send(Message.notice(`${CANCEL_PREFIX}${id}`)); // 받는 쪽이 기다리지 않게
            throw e;
          }
          blockStart = start;
        }
        const part: ArrayBuffer = block.slice(start - blockStart, start - blockStart + CHUNK_SIZE).buffer as ArrayBuffer;
        await this.connection.send(Message.piece(message, part, { id, index, total }));
        onProgress?.(Math.min((index + 1) * CHUNK_SIZE, size), size);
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

  /** 보낸 것을 상대가 받지 못했다고 알려 올 때 부를 함수를 등록한다 */
  onRejected(listener: (id: string) => void): void {
    this.rejected = listener;
  }

  /** 합치던 메시지를 모두 버린다 (연결을 닫을 때) */
  dispose(): void {
    this.disposed = true;
    for (const id of [...this.assemblies.keys()]) this.drop(id);
    this.handler = null;
    this.listener = null;
    this.rejected = null;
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
      if (message.data.startsWith(FAIL_PREFIX)) {
        const id: string = message.data.slice(FAIL_PREFIX.length);
        if (this.sending.has(id)) this.sending.set(id, "failed");
        this.rejected?.(id); // 다 보낸 뒤에 올 수도 있다
        return;
      }
    }
    if (!message.chunk) {
      this.handler?.(message, null);
      return;
    }
    if (this.refused.has(message.chunk.id)) return;
    this.add(message, message.chunk);
  }

  /** 합치던 메시지를 버리고 알린다 */
  private abandon(id: string, state: "stopped" | "failed", reason?: string): void {
    const a: Assembly | undefined = this.assemblies.get(id);
    if (!a) return;
    this.drop(id);
    this.report(id, a, state, reason);
  }

  private report(id: string, a: Assembly, state: Incoming["state"], reason?: string): void {
    if (a.type !== "file") return;
    this.listener?.({ id, name: a.name ?? "이름 없음", done: a.bytes, size: Math.max(a.total * CHUNK_SIZE, a.bytes), state, reason });
  }

  /** 저장할 수 없다. 버리고, 상대에게 그만 보내라고 알린다 */
  private reject(id: string, a: Assembly, reason: string): void {
    this.drop(id);
    this.refused.add(id);
    this.report(id, a, "failed", reason);
    this.connection.send(Message.notice(`${FAIL_PREFIX}${id}`)).catch((): void => undefined);
  }

  /** 조각 하나를 더한다. 마지막 조각이면 합친 메시지를 넘긴다. */
  private add(piece: Message, chunk: ChunkInfo): void {
    if (!(piece.data instanceof ArrayBuffer) || (piece.type !== "text" && piece.type !== "file")) return;
    let a: Assembly | undefined = this.assemblies.get(chunk.id);
    if (!a) {
      if (this.assemblies.size >= MAX_ASSEMBLIES) return;
      const created: Assembly = {
        type: piece.type,
        name: piece.name,
        mime: piece.mime,
        total: chunk.total,
        parts: [],
        sink: null,
        received: 0,
        bytes: 0,
        timer: setTimeout((): void => this.abandon(chunk.id, "failed"), ASSEMBLY_IDLE_MS),
      };
      if (piece.type === "file") {
        created.sink = openSink(chunk.total * CHUNK_SIZE, (reason: string): void => {
          if (this.assemblies.get(chunk.id) === created) this.reject(chunk.id, created, reason);
        });
      }
      this.assemblies.set(chunk.id, created);
      a = created;
    }
    // 같은 id의 조각은 처음 받은 조각과 같은 메시지여야 하고, 순서대로 와야 한다
    if (a.type !== piece.type || a.total !== chunk.total || a.received !== chunk.index) return;
    const length: number = piece.data.byteLength; // sink에 넘기면 읽을 수 없으므로 먼저 센다
    if (a.sink) a.sink.write(piece.data);
    else a.parts.push(piece.data);
    a.received++;
    a.bytes += length;
    clearTimeout(a.timer);
    a.timer = setTimeout((): void => this.abandon(chunk.id, "failed"), ASSEMBLY_IDLE_MS);
    if (a.received < a.total) {
      this.report(chunk.id, a, "receiving");
      return;
    }
    clearTimeout(a.timer);
    this.assemblies.delete(chunk.id);
    if (a.sink) void this.complete(chunk.id, a, a.sink);
    else this.handler?.(joinText(a), chunk.id);
  }

  private async complete(id: string, a: Assembly, sink: FileSink): Promise<void> {
    try {
      const file: Blob = await sink.finish();
      if (this.disposed) sink.discard();
      else this.handler?.(Message.file(file, a.name ?? "이름 없음", a.mime ?? ""), id);
    } catch (e) {
      sink.discard();
      if (!this.disposed) this.reject(id, a, e instanceof Error ? e.message : String(e));
    }
  }

  private drop(id: string): void {
    const a: Assembly | undefined = this.assemblies.get(id);
    if (!a) return;
    clearTimeout(a.timer);
    a.sink?.discard();
    this.assemblies.delete(id);
  }
}

/** 조각으로 나누어 보낼 내용. 파일은 필요한 부분만 읽는다 */
interface Source {
  size: number;
  read: (start: number, end: number) => Promise<Uint8Array>;
}

/** 조각으로 나눌 수 있는 메시지(text, file)의 내용. 나눌 수 없는 메시지는 null. */
function toSource(message: Message): Source | null {
  const data: MessageData = message.data;
  if (message.type === "file" && data instanceof Blob) {
    return { size: data.size, read: async (start: number, end: number): Promise<Uint8Array> => new Uint8Array(await data.slice(start, end).arrayBuffer()) };
  }
  let bytes: Uint8Array;
  if (message.type === "file" && data instanceof ArrayBuffer) bytes = new Uint8Array(data);
  else if (message.type === "text" && typeof data === "string") bytes = new TextEncoder().encode(data);
  else return null;
  return { size: bytes.byteLength, read: (start: number, end: number): Promise<Uint8Array> => Promise.resolve(bytes.subarray(start, end)) };
}

function joinText(a: Assembly): Message {
  const out = new Uint8Array(a.bytes);
  let offset: number = 0;
  for (const part of a.parts) {
    out.set(new Uint8Array(part), offset);
    offset += part.byteLength;
  }
  return Message.text(new TextDecoder().decode(out));
}
