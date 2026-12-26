// 로그를 console에 찍고, 모아서 Supabase DB에 넣는다. 저장에 실패한 줄은 console에만 남는다.

import type { LogContext } from "./punch-server.ts";

const BATCH_SIZE: number = 100;
const MAX_QUEUE: number = 2000;
const MAX_MESSAGE_LENGTH: number = 2000;
const ERROR_REPORT_INTERVAL_MS: number = 30_000;

export interface LogRow {
  at: string;
  source: "back";
  client_id: string | null;
  sid: string | null;
  message: string;
}

/** 실패하면 이유를, 성공하면 null을 돌려준다 */
export type InsertRows = (rows: LogRow[]) => Promise<string | null>;

export interface LogStoreOptions {
  flushMs?: number;
  print?: (line: string) => void;
}

export class LogStore {
  private readonly insert: InsertRows;
  private readonly print: (line: string) => void;
  private readonly timer: NodeJS.Timeout;
  private queue: LogRow[] = [];
  private flushing: Promise<void> | null = null;
  private lastErrorAt: number = 0;

  constructor(insert: InsertRows, options: LogStoreOptions = {}) {
    this.insert = insert;
    this.print = options.print ?? ((line: string): void => console.log(line));
    this.timer = setInterval((): void => void this.flush(), options.flushMs ?? 1000);
  }

  add(message: string, context: LogContext | null): void {
    const at: string = new Date().toISOString();
    // 상대가 보낸 값이 섞이므로 제어 문자를 지운다 (DB는 NUL 문자를 받지 않는다)
    const clean: string = message.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, MAX_MESSAGE_LENGTH);
    this.print(`${at}${context ? ` [${context.clientId}]` : ""} ${clean}`);
    this.queue.push({ at, source: "back", client_id: context?.clientId ?? null, sid: context?.sid ?? null, message: clean });
    if (this.queue.length > MAX_QUEUE) this.queue.shift();
  }

  /** 쌓인 줄을 모두 넣는다. 이미 넣는 중이면 그 작업을 기다린다. */
  flush(): Promise<void> {
    this.flushing ??= this.drain().finally((): void => {
      this.flushing = null;
    });
    return this.flushing;
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.flush();
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const rows: LogRow[] = this.queue.splice(0, BATCH_SIZE);
      let error: string | null;
      try {
        error = await this.insert(rows);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      if (error !== null && Date.now() - this.lastErrorAt >= ERROR_REPORT_INTERVAL_MS) {
        this.lastErrorAt = Date.now();
        this.print(`DB 로그 저장 실패 (${rows.length}줄): ${error}`);
      }
    }
  }
}
