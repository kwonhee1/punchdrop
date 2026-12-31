import { QRCodeSVG } from "qrcode.react";
import { useState, type JSX } from "react";
import type { PeerManager, Snapshot } from "../lib/peer-manager";

export const FAIL_HINT: string = "두 기기를 같은 Wi-Fi에 연결하거나, 한쪽의 네트워크를 바꿔 다시 시도해 보세요.";

/** 코드를 만들었거나 입력한 뒤, 연결되기 전까지의 화면 */
export function Waiting({ manager, snapshot }: { manager: PeerManager; snapshot: Snapshot }): JSX.Element {
  const { code, isHost, pairing, partner, link } = snapshot;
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

  const status: string =
    pairing === "full"
      ? "이미 사용한 코드입니다. 코드를 만든 기기에서 새 코드를 만들어 주세요."
      : failed
        ? `연결 실패${link?.reason ? ` (${link.reason})` : ""}`
        : pairing === "paired"
          ? "연결 중…"
          : isHost
            ? "휴대폰 카메라로 QR을 찍거나, 다른 기기에서 이 코드를 입력하세요."
            : "상대를 찾는 중… 오래 걸리면 코드를 확인해 주세요.";

  return (
    <section className="card panel center">
      <h2>{isHost ? "내 코드" : "입력한 코드"}</h2>
      <div className="code">{code && `${code.slice(0, 3)} ${code.slice(3)}`}</div>
      {inviting && <QRCodeSVG className="qr" value={joinUrl} size={196} level="M" marginSize={4} title="연결 주소 QR 코드" />}
      <p className={failed || pairing === "full" ? "meta stop" : "meta"} role="status">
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
        {inviting && (
          <button type="button" className="quiet" onClick={(): void => void copyLink()}>
            {copied ?? "연결 주소 복사"}
          </button>
        )}
      </div>
    </section>
  );
}
