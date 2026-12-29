import type { JSX } from "react";

/** 목록 앞의 종류 표시: 글 또는 파일 확장자 */
export function Tag({ kind, name }: { kind: "file" | "text"; name: string }): JSX.Element {
  const dot: number = name.lastIndexOf(".");
  const label: string = kind === "text" ? "글" : dot < 0 ? "파일" : name.slice(dot + 1, dot + 5).toUpperCase();
  return <span className="tag">{label}</span>;
}

export function Bar({ percent }: { percent: number }): JSX.Element {
  return (
    <div className="bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
      <i style={{ width: `${percent}%` }} />
    </div>
  );
}
