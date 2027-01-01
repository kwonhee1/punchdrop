// 보낸 것과 받은 것의 목록, 파일을 차례로 보내는 줄. 화면 문구는 만들지 않고 상태와 숫자만 갖는다.

import { clearDisk, prepareDisk } from "./file-sink";
import { formatBytes } from "./format";
import { newId } from "./identity";
import { Message } from "./message";
import { CancelledError, type Incoming, type MessageTransfer } from "./message-transfer";
import { keepAwake } from "./wake-lock";

export type SentStatus = "waiting" | "sending" | "sent" | "cancelled" | "stopped" | "failed";
export type ReceivedStatus = "receiving" | "done" | "cancelled" | "stopped" | "failed";

export interface SentItem {
  id: string;
  kind: "file" | "text";
  /** 파일 이름. 글이면 글 내용 */
  name: string;
  size: number;
  done: number;
  /** cancelled: 내가 취소 / stopped: 상대가 취소 */
  status: SentStatus;
  reason?: string;
}

export interface ReceivedItem {
  id: string;
  kind: "file" | "text";
  /** 파일 이름. 글이면 글 내용 */
  name: string;
  size: number;
  done: number;
  /** cancelled: 내가 취소 / stopped: 상대가 취소 */
  status: ReceivedStatus;
  /** 다 받은 파일의 다운로드용 blob: 주소 */
  url: string | null;
  reason?: string;
}

export const percentOf = (done: number, size: number): number => (size === 0 ? 100 : Math.min(100, Math.floor((done / size) * 100)));

export class TransferBox {
  sent: readonly SentItem[] = [];
  received: readonly ReceivedItem[] = [];
  private transfer: MessageTransfer | null = null;
  private queue: { id: string; file: File }[] = [];
  private pumping: boolean = false;

  constructor(
    private readonly changed: () => void,
    private readonly log: (message: string) => void,
    /** 하나를 다 보냈을 때 */
    private readonly done: (kind: "file" | "text", size: number) => void,
  ) {
    prepareDisk(log);
  }

  attach(transfer: MessageTransfer): void {
    this.transfer = transfer;
    transfer.onIncoming((incoming: Incoming): void => this.onIncoming(incoming));
    transfer.onRejected((id: string): void => this.updateSent(id, { status: "failed", reason: "상대가 받지 못함" }));
  }

  /** 연결이 끊겼다. 목록은 두고, 하던 것은 실패로 바꾼다 */
  detach(): void {
    this.transfer = null;
    this.queue = [];
    this.sent = this.sent.map((item: SentItem): SentItem =>
      item.status === "waiting" || item.status === "sending" ? { ...item, status: "failed", reason: "연결이 끊김" } : item,
    );
    this.received = this.received.map((item: ReceivedItem): ReceivedItem => (item.status === "receiving" ? { ...item, status: "failed" } : item));
    this.notify();
  }

  /** 하던 것을 멈추고 목록을 지운다 (연결을 끊을 때) */
  clear(): void {
    for (const item of this.sent) if (item.status === "sending") this.transfer?.cancel(item.id);
    for (const item of this.received) {
      if (item.status === "receiving") this.transfer?.refuse(item.id);
      if (item.url) URL.revokeObjectURL(item.url);
    }
    this.queue = [];
    this.sent = [];
    this.received = [];
    clearDisk();
    this.notify();
  }

  /** 파일들을 하나씩 차례로 보낸다. 보내는 중에 더 넣으면 뒤에 이어서 보낸다. */
  sendFiles(files: readonly File[]): void {
    if (!this.transfer || files.length === 0) return;
    for (const file of files) {
      const id: string = newId();
      this.queue.push({ id, file });
      this.sent = [...this.sent, { id, kind: "file", name: file.name || "이름 없음", size: file.size, done: 0, status: "waiting" }];
    }
    this.notify();
    void this.pump();
  }

  /** 글을 보낸다. 보냈으면 true */
  async sendText(text: string): Promise<boolean> {
    if (!this.transfer) return false;
    try {
      await this.transfer.send(Message.text(text));
    } catch (e) {
      this.log(`글 보내기 실패: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
    this.sent = [...this.sent, { id: newId(), kind: "text", name: text, size: text.length, done: text.length, status: "sent" }];
    this.done("text", text.length);
    this.notify();
    return true;
  }

  cancelSend(id: string): void {
    const item: SentItem | undefined = this.sent.find((i: SentItem): boolean => i.id === id);
    if (!item || (item.status !== "waiting" && item.status !== "sending")) return;
    this.queue = this.queue.filter((q: { id: string }): boolean => q.id !== id);
    this.transfer?.cancel(id);
    this.updateSent(id, { status: "cancelled" });
  }

  cancelReceive(id: string): void {
    const item: ReceivedItem | undefined = this.received.find((i: ReceivedItem): boolean => i.id === id);
    if (!item || item.status !== "receiving") return;
    this.transfer?.refuse(id);
    this.updateReceived(id, { status: "cancelled" });
  }

  /** 다 받은 글이나 파일. id는 조각으로 온 것만 있다 */
  receive(message: Message, id: string | null): void {
    if (message.type === "text" && typeof message.data === "string") {
      const size: number = message.data.length;
      this.received = [...this.received, { id: newId(), kind: "text", name: message.data, size, done: size, status: "done", url: null }];
    } else if (message.type === "file" && (message.data instanceof ArrayBuffer || message.data instanceof Blob)) {
      // 받은 내용은 형식을 application/octet-stream으로 고정한다.
      // 상대가 html 등으로 속여 보내도 이 페이지 주소(blob:)에서 실행되지 않고 다운로드만 된다.
      // 디스크의 파일(Blob)은 slice로 형식만 바꾼다. 내용을 메모리로 읽지 않는다.
      const type: string = "application/octet-stream";
      const blob: Blob = message.data instanceof Blob ? message.data.slice(0, message.data.size, type) : new Blob([message.data], { type });
      const url: string = URL.createObjectURL(blob);
      const size: number = blob.size;
      const name: string = message.name ?? "이름 없음";
      const item: ReceivedItem = { id: id ?? newId(), kind: "file", name, size, done: size, status: "done", url };
      const receiving = (i: ReceivedItem): boolean => i.id === item.id && i.status === "receiving";
      this.received = this.received.some(receiving)
        ? this.received.map((i: ReceivedItem): ReceivedItem => (receiving(i) ? item : i))
        : [...this.received, { ...item, id: newId() }];
      this.log(`파일 받음: ${name} (${formatBytes(size)})`);
    }
    this.notify();
  }

  /** 화면에 알리고, 보내거나 받는 중이면 화면이 꺼지지 않게 한다 */
  private notify(): void {
    keepAwake(
      this.sent.some((i: SentItem): boolean => i.status === "sending" || i.status === "waiting") ||
        this.received.some((i: ReceivedItem): boolean => i.status === "receiving"),
    );
    this.changed();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    for (let next = this.queue.shift(); next; next = this.queue.shift()) await this.sendOne(next.id, next.file);
    this.pumping = false;
  }

  private async sendOne(id: string, file: File): Promise<void> {
    const transfer: MessageTransfer | null = this.transfer;
    if (!transfer) return;
    this.updateSent(id, { status: "sending" });
    try {
      this.log(`파일 보내기 시작: ${file.name} (${formatBytes(file.size)})`);
      const startedAt: number = performance.now();
      let percent: number = -1;
      await transfer.send(
        Message.file(file, file.name || "이름 없음", file.type),
        (done: number, total: number): void => {
          const next: number = percentOf(done, total);
          if (next === percent) return; // 퍼센트가 바뀔 때만 화면을 갱신한다
          percent = next;
          if (this.sent.find((i: SentItem): boolean => i.id === id)?.status === "sending") this.updateSent(id, { done });
        },
        id,
      );
      // 마지막 조각을 보내는 사이에 상대가 받지 못했다고 했으면 그대로 둔다
      if (this.sent.find((i: SentItem): boolean => i.id === id)?.status !== "sending") return;
      this.updateSent(id, { status: "sent", done: file.size });
      this.done("file", file.size);
      this.log(`파일 보냄: ${file.name} (${formatBytes(file.size)}, ${((performance.now() - startedAt) / 1000).toFixed(1)}초)`);
    } catch (e) {
      const reason: string = e instanceof Error ? e.message : String(e);
      if (e instanceof CancelledError) this.updateSent(id, { status: e.by === "me" ? "cancelled" : "stopped" });
      else this.updateSent(id, { status: "failed", reason });
      this.log(`파일 보내기 중단: ${file.name} - ${reason}`);
    }
  }

  private onIncoming(incoming: Incoming): void {
    const item: ReceivedItem | undefined = this.received.find((i: ReceivedItem): boolean => i.id === incoming.id && i.status === "receiving");
    if (!item) {
      if (incoming.state !== "receiving") return;
      const { id, name, size, done }: Incoming = incoming;
      this.received = [...this.received, { id, kind: "file", name, size, done, status: "receiving", url: null }];
      this.notify();
      return;
    }
    if (incoming.state !== "receiving") this.updateReceived(item.id, { status: incoming.state, reason: incoming.reason });
    else if (percentOf(incoming.done, incoming.size) !== percentOf(item.done, item.size)) this.updateReceived(item.id, { done: incoming.done });
  }

  private updateSent(id: string, patch: Partial<SentItem>): void {
    this.sent = this.sent.map((i: SentItem): SentItem => (i.id === id ? { ...i, ...patch } : i));
    this.notify();
  }

  private updateReceived(id: string, patch: Partial<ReceivedItem>): void {
    this.received = this.received.map((i: ReceivedItem): ReceivedItem => (i.id === id ? { ...i, ...patch } : i));
    this.notify();
  }
}
