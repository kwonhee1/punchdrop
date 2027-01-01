// crypto.randomUUID는 보안 컨텍스트(HTTPS)에서만 동작하므로 getRandomValues로 만든다.
export function newId(bytes = 8): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const GUEST_KEY: string = "punchdrop.guest";
/** 기억해 두는 코드의 수 */
const GUEST_KEEP: number = 5;

/**
 * 코드를 입력한 쪽이 짝짓기에 쓸 id. 코드마다 기억해, 링크를 다시 열어도 같은 기기로 들어간다.
 * 저장을 막은 브라우저는 늘 새 id다.
 */
export function guestId(code: string): string {
  const fresh: string = newId();
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(GUEST_KEY) ?? "[]");
    const saved: [string, string][] = Array.isArray(parsed) ? (parsed as [string, string][]) : [];
    const found: [string, string] | undefined = saved.find((entry: [string, string]): boolean => entry[0] === code);
    if (found) return found[1];
    localStorage.setItem(GUEST_KEY, JSON.stringify([...saved, [code, fresh]].slice(-GUEST_KEEP)));
  } catch {
    // 저장할 수 없거나 저장한 값이 깨졌으면 이번만 쓰는 id로 들어간다
  }
  return fresh;
}

/** 손가락으로 쓰는 기기인지. 기기 이름(UA)은 iPad를 Mac으로 알려 주므로 쓰지 않는다. */
export function isTouch(): boolean {
  return window.matchMedia("(pointer: coarse)").matches;
}

function pick<T>(arr: readonly T[]): T {
  return arr[crypto.getRandomValues(new Uint8Array(1))[0] % arr.length];
}

const COLORS = ["파란", "빨간", "노란", "초록", "보라", "하얀", "까만", "주황"] as const;
const ANIMALS = ["고양이", "강아지", "여우", "판다", "토끼", "펭귄", "고래", "다람쥐"] as const;

export function randomName(): string {
  return `${pick(COLORS)} ${pick(ANIMALS)}`;
}

export function deviceLabel(ua = navigator.userAgent): string {
  const os = /Android/.test(ua) ? "Android"
    : /iPhone|iPad|iPod/.test(ua) ? "iOS"
    : /Mac OS X/.test(ua) ? "Mac"
    : /Windows/.test(ua) ? "Windows"
    : /Linux/.test(ua) ? "Linux"
    : "기타";
  const browser = /SamsungBrowser/.test(ua) ? "Samsung"
    : /Edg\//.test(ua) ? "Edge"
    : /CriOS|Chrome/.test(ua) ? "Chrome"
    : /FxiOS|Firefox/.test(ua) ? "Firefox"
    : /Safari/.test(ua) ? "Safari"
    : "브라우저";
  return `${os} · ${browser}`;
}
