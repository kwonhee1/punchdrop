/** 다른 기기에서 열 주소. 사람이 옮겨 칠 수 있게 https://, index.html, 끝의 /를 뺀다. */
export function shareAddress(): string {
  return `${window.location.host}${window.location.pathname}`.replace(/index\.html$/, "").replace(/\/$/, "");
}

/** 글 전체가 http, https 주소 하나면 그 주소, 아니면 null */
export function linkOf(text: string): string | null {
  const value: string = text.trim();
  if (!/^https?:\/\/\S+$/i.test(value)) return null;
  try {
    const url: URL = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** 바이트 수를 읽기 쉽게 (예: 1.5 KB, 256 KB, 3.2 MB) */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? Math.round(v) : Number(v.toFixed(1))} ${units[i]}`;
}
