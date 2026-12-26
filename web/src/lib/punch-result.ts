// Backend 서버가 로비로 보내는 펀칭 확인 결과. 형태는 backend/기능명세.md의 "결과 전달"을 따른다.

export const RESULT_EVENT: string = "punch-result";

const MAX_ID_LENGTH: number = 64;
const MAX_REASON_LENGTH: number = 200;

export interface PunchResult {
  from: string;
  to: string;
  /** 내가 보낸 offer의 sid */
  sid: string;
  ok: boolean;
  reason: string;
}

const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_ID_LENGTH;

/** 로비는 누구나 쓸 수 있으므로, 받은 값의 형태를 확인한다. */
export function toPunchResult(payload: unknown): PunchResult | null {
  if (!payload || typeof payload !== "object") return null;
  const { from, to, sid, ok, reason }: Record<string, unknown> = payload as Record<string, unknown>;
  if (!isId(from) || !isId(to) || !isId(sid) || typeof ok !== "boolean" || typeof reason !== "string") return null;
  return { from, to, sid, ok, reason: reason.slice(0, MAX_REASON_LENGTH) };
}
