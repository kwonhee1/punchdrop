import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState, type JSX } from "react";
import { shareAddress } from "../lib/format";
import type { PeerManager, Snapshot } from "../lib/peer-manager";

export const FAIL_HINT: string =
  "상대가 화면을 벗어났거나 망이 막혔을 수 있습니다. 휴대폰의 망을 바꿔 다시 시도해 보세요. 일부 회사·학교·모바일 망에서는 연결되지 않을 수 있습니다.";

/** 이 시간이 지나도 다음 단계로 못 가면 다시 할 방법을 보여 준다 (ms) */
const NOT_FOUND_MS: number = 15_000;
const NOT_CONNECTED_MS: number = 30_000;

/** 지금 단계에 ms 넘게 머물렀는지. 단계(step)가 바뀌면 다시 잰다. ms가 null이면 재지 않는다. */
function useSlow(step: string, ms: number | null): boolean {
  const [slowStep, setSlowStep] = useState<string | null>(null);
  useEffect((): (() => void) | undefined => {
    setSlowStep(null);
    if (ms === null) return;
    const timer: ReturnType<typeof setTimeout> = setTimeout((): void => setSlowStep(step), ms);
    return (): void => clearTimeout(timer);
  }, [step, ms]);
  return slowStep === step;
}

/** 코드를 만들었거나 입력한 뒤, 연결되기 전까지의 화면 */
export function Waiting({ manager, snapshot }: { manager: PeerManager; snapshot: Snapshot }): JSX.Element {
  const { code, isHost, pairing, partner, link, offline } = snapshot;
  const [copied, setCopied] = useState<string | null>(null);
  const failed: boolean = link?.state === "failed";
  /** 코드를 만들고 아직 상대가 없는 동안에만 QR과 연결 주소를 보여 준다 */
  const inviting: boolean = isHost && pairing === "waiting";
  const joinUrl: string = `${window.location.origin}${window.location.pathname}?code=${code ?? ""}`;

  const copyLink = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopied("복사됨");
    } catch {
      setCopied("복사 실패");
    }
  };

  // 코드를 만들고 상대를 기다리는 것은 얼마든지 걸릴 수 있으므로 재지 않는다
  const limit: number | null = failed ? null : pairing === "paired" ? NOT_CONNECTED_MS : pairing === "waiting" && !isHost ? NOT_FOUND_MS : null;
  const slow: boolean = useSlow(`${code ?? ""}|${pairing}|${link?.state ?? ""}`, limit);
  const stopped: boolean = failed || slow || offline || pairing === "full";

  const status: string = offline
    ? "연결 서버에 접속하지 못했습니다. 인터넷을 확인하고 잠시 뒤 다시 시도해 주세요."
    : pairing === "full"
      ? "이미 사용한 코드입니다. 코드를 만든 기기에서 새 코드를 만들어 주세요."
      : failed
        ? `연결 실패${link?.reason ? ` (${link.reason})` : ""}`
        : slow
          ? pairing === "waiting"
            ? "코드를 찾지 못했습니다. 코드를 확인하고, 상대 화면이 켜져 있는지 봐 주세요."
            : "연결이 오래 걸립니다. 처음부터 다시 해 보세요."
          : pairing === "paired"
            ? "연결 중…"
            : isHost
              ? "휴대폰 카메라로 QR을 찍거나, 다른 기기에서 이 코드를 입력하세요."
              : "상대를 찾는 중…";

  return (
    <section className="card panel center">
      <h2>{isHost ? "내 코드" : "입력한 코드"}</h2>
      <div className="code">{code && `${code.slice(0, 3)} ${code.slice(3)}`}</div>
      {inviting && <QRCodeSVG className="qr" value={joinUrl} size={196} level="M" marginSize={4} title="연결 주소 QR 코드" />}
      {inviting && (
        <p className="meta">
          다른 기기에서 열 주소 <b className="address">{shareAddress()}</b>
        </p>
      )}
      <p className={stopped ? "meta stop" : "meta"} role="status">
        {status}
      </p>
      {failed && (
        <p className="meta">
          {FAIL_HINT}
          {partner && manager.isSameNetwork(partner) && " 공유기가 기기 사이 통신을 막고 있을 수도 있습니다."}
        </p>
      )}
      <div className="actions">
        {failed && !isHost && code && (
          <button type="button" className="primary" onClick={(): void => manager.join(code)}>
            다시 시도
          </button>
        )}
        {stopped && (
          <button type="button" className="quiet" onClick={(): void => (isHost ? manager.host() : manager.disconnect())}>
            {isHost ? "새 코드 만들기" : "코드 다시 입력"}
          </button>
        )}
        {inviting && (
          <button type="button" className="quiet" onClick={(): void => void copyLink()}>
            {copied ?? "연결 주소 복사"}
          </button>
        )}
      </div>
    </section>
  );
}
