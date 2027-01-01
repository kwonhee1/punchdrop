// 보내거나 받는 동안 화면이 꺼지지 않게 한다. 지원하지 않는 브라우저에서는 아무것도 하지 않는다.
// 다른 앱으로 가는 것은 막지 못한다. 화면에서 벗어나면 잠금이 풀리므로 돌아오면 다시 건다.

let wanted: boolean = false;
let requesting: boolean = false;
let lock: WakeLockSentinel | null = null;

async function apply(): Promise<void> {
  if (!wanted) {
    const held: WakeLockSentinel | null = lock;
    lock = null;
    await held?.release().catch((): void => undefined);
    return;
  }
  if (lock || requesting || !("wakeLock" in navigator) || document.visibilityState !== "visible") return;
  requesting = true;
  try {
    const held: WakeLockSentinel = await navigator.wakeLock.request("screen");
    held.addEventListener("release", (): void => {
      if (lock === held) lock = null;
    });
    lock = held;
  } catch {
    // 배터리 절약 모드 등에서 거절될 수 있다. 전송은 그대로 한다
  } finally {
    requesting = false;
  }
  if (!wanted) await apply(); // 거는 동안 전송이 끝났다
}

export function keepAwake(on: boolean): void {
  if (wanted === on) return;
  wanted = on;
  void apply();
}

document.addEventListener("visibilitychange", (): void => void apply());
