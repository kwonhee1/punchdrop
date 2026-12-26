// 화면 로그를 모아 Supabase DB(punch_logs)에 넣는다. DB에는 쓰기만 하고 읽지 않는다.
// 저장 실패는 console에만 남긴다. 화면 로그로 남기면 그 줄을 다시 저장하려다 되풀이된다.

import type { SupabaseClient } from "@supabase/supabase-js";

const FLUSH_MS: number = 1000;
const BATCH_SIZE: number = 100;
const MAX_QUEUE: number = 2000;
/** 테이블의 message 길이 제한과 같다 */
const MAX_MESSAGE_LENGTH: number = 2000;
const ERROR_REPORT_INTERVAL_MS: number = 30_000;

interface LogRow {
  at: string;
  source: "front";
  client_id: string;
  sid: string | null;
  message: string;
}

export class LogStore {
  private queue: LogRow[] = [];
  private flushing: boolean = false;
  private lastErrorAt: number = 0;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly db: SupabaseClient,
    private readonly clientId: string,
    /** 이 기기의 이름. 저장하는 줄 앞에 붙인다. */
    private readonly label: string,
  ) {
    this.timer = setInterval((): void => void this.flush(), FLUSH_MS);
  }

  /** @param sid 연결 한 건에 속한 줄이면 그 연결의 id */
  add(message: string, sid: string | null): void {
    // 상대가 보낸 이름이 섞이므로 제어 문자를 지운다 (DB는 NUL 문자를 받지 않는다)
    const clean: string = `(${this.label}) ${message}`.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, MAX_MESSAGE_LENGTH);
    this.queue.push({ at: new Date().toISOString(), source: "front", client_id: this.clientId, sid, message: clean });
    if (this.queue.length > MAX_QUEUE) this.queue.shift();
  }

  /** 남은 줄을 넣고 멈춘다 */
  stop(): void {
    clearInterval(this.timer);
    void this.flush();
  }

  private async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    while (this.queue.length > 0) {
      const rows: LogRow[] = this.queue.splice(0, BATCH_SIZE);
      let failure: string | null = null;
      try {
        const { error }: { error: { message: string } | null } = await this.db.from("punch_logs").insert(rows);
        failure = error?.message ?? null;
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
      if (failure !== null && Date.now() - this.lastErrorAt >= ERROR_REPORT_INTERVAL_MS) {
        this.lastErrorAt = Date.now();
        console.warn(`DB 로그 저장 실패 (${rows.length}줄): ${failure}`);
      }
    }
    this.flushing = false;
  }
}
