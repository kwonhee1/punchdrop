import { useState, type JSX } from "react";
import { formatBytes, linkOf } from "../lib/format";
import { percentOf, type ReceivedItem, type TransferBox } from "../lib/transfer-box";
import { Bar, Tag } from "./items";

/** 받은 파일과 글. 새로 받은 것이 위에 온다. */
export function ReceivedPanel({ box, items }: { box: TransferBox; items: readonly ReceivedItem[] }): JSX.Element {
  const files: ReceivedItem[] = items.filter((item: ReceivedItem): boolean => item.url !== null);

  const saveAll = (): void => {
    for (const file of files) {
      const link: HTMLAnchorElement = document.createElement("a");
      link.href = file.url ?? "";
      link.download = file.name;
      link.click();
    }
  };

  return (
    <section className="card panel">
      <div className="panel-head">
        <h2>받은 것</h2>
        {files.length > 1 && (
          <button type="button" className="quiet small" onClick={saveAll}>
            모두 저장
          </button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="meta">상대가 보낸 파일과 글이 여기에 나타납니다.</p>
      ) : (
        <>
          <ul className="items">
            {[...items].reverse().map(
              (item: ReceivedItem): JSX.Element => (
                <li key={item.id}>
                  <Tag kind={item.kind} name={item.name} />
                  <div className="body">
                    <div className={item.kind === "text" ? "snippet" : "name"}>{item.name}</div>
                    <ReceivedStatusLine item={item} />
                  </div>
                  <ReceivedAction box={box} item={item} />
                </li>
              ),
            )}
          </ul>
          <p className="meta">연결을 끊으면 이 목록은 지워집니다. 필요한 파일은 먼저 저장하세요. 저장한 파일은 이 기기에 남습니다.</p>
        </>
      )}
    </section>
  );
}

function ReceivedStatusLine({ item }: { item: ReceivedItem }): JSX.Element {
  if (item.status === "receiving") {
    const percent: number = percentOf(item.done, item.size);
    return (
      <>
        <div className="meta">
          받는 중 · {formatBytes(item.done)} / {formatBytes(item.size)} · {percent}%
        </div>
        <Bar percent={percent} />
      </>
    );
  }
  if (item.status === "done") return <div className="meta">{item.kind === "file" ? formatBytes(item.size) : "글"}</div>;
  if (item.status === "cancelled") return <div className="meta stop">취소함</div>;
  if (item.status === "stopped") return <div className="meta stop">보낸 쪽에서 취소함</div>;
  return <div className="meta stop">받지 못함{item.reason && ` · ${item.reason}`}</div>;
}

function ReceivedAction({ box, item }: { box: TransferBox; item: ReceivedItem }): JSX.Element | null {
  const [copied, setCopied] = useState<string | null>(null);

  const copy = async (): Promise<void> => {
    try {
      // HTTPS(또는 localhost)가 아니면 clipboard가 없어 예외가 난다
      await navigator.clipboard.writeText(item.name);
      setCopied("복사됨");
    } catch {
      setCopied("복사 실패");
    }
  };

  if (item.status === "receiving") {
    return (
      <button type="button" className="quiet small" onClick={(): void => box.cancelReceive(item.id)}>
        취소
      </button>
    );
  }
  if (item.kind === "text") {
    const url: string | null = linkOf(item.name);
    return (
      <div className="item-actions">
        {url && (
          <a className="button quiet small" href={url} target="_blank" rel="noopener noreferrer">
            열기
          </a>
        )}
        <button type="button" className="quiet small" onClick={(): void => void copy()}>
          {copied ?? "복사"}
        </button>
      </div>
    );
  }
  return item.url ? (
    <a className="button quiet small" href={item.url} download={item.name}>
      저장
    </a>
  ) : null;
}
