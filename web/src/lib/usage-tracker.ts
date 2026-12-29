// 사용자가 있는지 확인하기 위한 기록 (전송 완료 수, 재방문).
// 분석 라이브러리를 붙이기 전까지는 기존 DB 로그에 [usage] 줄로 남긴다. 라이브러리를 붙일 때 이 파일만 바꾼다.

const VISITED_KEY: string = "punchdrop.visited";

export class UsageTracker {
  constructor(private readonly log: (message: string) => void) {}

  visit(): void {
    let returning: boolean = false;
    try {
      returning = localStorage.getItem(VISITED_KEY) !== null;
      localStorage.setItem(VISITED_KEY, "1");
    } catch {
      // 저장을 막은 브라우저는 늘 처음 온 것으로 센다
    }
    this.log(`[usage] visit ${returning ? "returning" : "new"}`);
  }

  transferDone(kind: "file" | "text", size: number): void {
    this.log(`[usage] transfer ${kind} ${size}`);
  }
}
