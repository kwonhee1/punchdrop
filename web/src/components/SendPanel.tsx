import { useRef, useState, type ChangeEvent, type DragEvent, type FormEvent, type JSX } from "react";
import { formatBytes } from "../lib/format";
import { isTouch } from "../lib/identity";
import { percentOf, type SentItem, type TransferBox } from "../lib/transfer-box";
import { UploadIcon } from "./icons";
import { Bar, Tag } from "./items";

export function SendPanel({ box, items, disabled }: { box: TransferBox; items: readonly SentItem[]; disabled: boolean }): JSX.Element {
  // 보내는 중·대기는 보낼 순서대로 위에, 끝난 것은 새 것부터 그 아래에
  const active = (item: SentItem): boolean => item.status === "sending" || item.status === "waiting";
  const ordered: SentItem[] = [...items.filter(active), ...items.filter((item: SentItem): boolean => !active(item)).reverse()];

  return (
    <section className="card panel">
      <div className="panel-head">
        <h2>보내기</h2>
      </div>
      <FileDrop disabled={disabled} onFiles={(files: File[]): void => box.sendFiles(files)} />
      <TextSend disabled={disabled} onSend={(text: string): Promise<boolean> => box.sendText(text)} />

      {ordered.length > 0 && (
        <>
          <h3>보낸 것</h3>
          <ul className="items">
            {ordered.map(
              (item: SentItem): JSX.Element => (
                <li key={item.id}>
                  <Tag kind={item.kind} name={item.name} />
                  <div className="body">
                    <div className={item.kind === "text" ? "snippet" : "name"}>{item.name}</div>
                    <SentStatusLine item={item} />
                  </div>
                  {active(item) && (
                    <button type="button" className="quiet small" onClick={(): void => box.cancelSend(item.id)}>
                      취소
                    </button>
                  )}
                </li>
              ),
            )}
          </ul>
        </>
      )}
    </section>
  );
}

function SentStatusLine({ item }: { item: SentItem }): JSX.Element {
  if (item.status === "sending") {
    const percent: number = percentOf(item.done, item.size);
    return (
      <>
        <div className="meta">
          보내는 중 · {formatBytes(item.done)} / {formatBytes(item.size)} · {percent}%
        </div>
        <Bar percent={percent} />
      </>
    );
  }
  if (item.status === "waiting") return <div className="meta">차례를 기다리는 중 · {formatBytes(item.size)}</div>;
  if (item.status === "sent") return <div className="meta done">✓ 보냄{item.kind === "file" && ` · ${formatBytes(item.size)}`}</div>;
  if (item.status === "cancelled") return <div className="meta stop">취소함</div>;
  if (item.status === "stopped") return <div className="meta stop">상대가 취소함</div>;
  return <div className="meta stop">보내기 실패{item.reason && ` · ${item.reason}`}</div>;
}

/** 파일을 끌어다 놓거나 눌러서 고른다. 여러 개는 차례로 보낸다. */
function FileDrop({ disabled, onFiles }: { disabled: boolean; onFiles: (files: File[]) => void }): JSX.Element {
  const [over, setOver] = useState<boolean>(false);
  const input = useRef<HTMLInputElement>(null);
  /** 손가락으로 쓰는 기기는 끌어다 놓을 수 없으니 문구를 바꾼다 */
  const touch: boolean = isTouch();

  const dragOver = (e: DragEvent<HTMLDivElement>): void => {
    if (disabled || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setOver(true);
  };
  const dragLeave = (e: DragEvent<HTMLDivElement>): void => {
    // 칸 안의 글자 위로 옮겨 가는 것은 나간 것이 아니다
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
  };
  const drop = (e: DragEvent<HTMLDivElement>): void => {
    if (disabled) return;
    e.preventDefault();
    setOver(false);
    onFiles(Array.from(e.dataTransfer.files));
  };
  const pick = (e: ChangeEvent<HTMLInputElement>): void => {
    const files: File[] = Array.from(e.target.files ?? []);
    e.target.value = ""; // 같은 파일을 다시 골라도 onChange가 오게
    onFiles(files);
  };

  return (
    <div className={over ? "drop over" : "drop"} onDragOver={dragOver} onDragLeave={dragLeave} onDrop={drop}>
      <UploadIcon />
      <b>{touch ? "파일 보내기" : "파일을 끌어다 놓기"}</b>
      <span>{touch ? "여러 개를 한 번에 고를 수 있습니다" : "여러 개를 한 번에 놓을 수 있습니다"}</span>
      <span>아주 큰 파일은 실패할 수 있습니다</span>
      <button type="button" className="primary" disabled={disabled} onClick={(): void => input.current?.click()}>
        파일 고르기
      </button>
      <input ref={input} type="file" multiple hidden onChange={pick} />
    </div>
  );
}

function TextSend({ disabled, onSend }: { disabled: boolean; onSend: (text: string) => Promise<boolean> }): JSX.Element {
  const [text, setText] = useState<string>("");
  const [sending, setSending] = useState<boolean>(false);

  const submit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (disabled || sending || !text.trim()) return;
    setSending(true);
    const sent: boolean = await onSend(text);
    // 보내는 사이에 새로 적은 내용은 지우지 않는다
    if (sent) setText((current: string): string => (current === text ? "" : current));
    setSending(false);
  };

  return (
    <form className="text-send" onSubmit={(e: FormEvent<HTMLFormElement>): void => void submit(e)}>
      <textarea
        rows={2}
        value={text}
        placeholder="보낼 글이나 링크"
        aria-label="보낼 글"
        onChange={(e: ChangeEvent<HTMLTextAreaElement>): void => setText(e.target.value)}
      />
      <button type="submit" className="primary" disabled={disabled || sending || !text.trim()}>
        글 보내기
      </button>
    </form>
  );
}
