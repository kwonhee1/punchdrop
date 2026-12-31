import QrScanner from "qr-scanner";
import { useEffect, useRef, useState, type JSX, type RefObject } from "react";
import { isCode } from "../lib/pairing";
import type { PeerManager } from "../lib/peer-manager";

type Problem = "camera" | "foreign";

const PROBLEM_TEXT: Record<Problem, string> = {
  camera: "카메라를 켤 수 없습니다. 카메라 권한을 허용했는지 확인해 주세요.",
  foreign: "PunchDrop의 QR이 아닙니다.",
};

/** 연결 주소(?code=)가 담긴 QR이면 그 코드를, 아니면 null. 주소로 이동하지 않고 숫자만 꺼내 쓴다. */
function codeFrom(text: string): string | null {
  try {
    const code: string | null = new URL(text).searchParams.get("code");
    return code !== null && isCode(code) ? code : null;
  } catch {
    return null;
  }
}

/** 카메라를 켜고 연결 주소 QR을 읽으면 그 코드로 들어간다. 화면에서 사라지면 카메라를 끈다. */
export function QrScan({ manager }: { manager: PeerManager }): JSX.Element {
  const box: RefObject<HTMLDivElement | null> = useRef<HTMLDivElement>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect((): (() => void) | undefined => {
    const frame: HTMLDivElement | null = box.current;
    if (!frame) return;
    // 켤 때마다 video를 새로 만든다. 같이 쓰면 앞선 스캐너의 늦은 정리가 새 카메라를 끈다.
    const video: HTMLVideoElement = document.createElement("video");
    frame.append(video);
    let done: boolean = false;
    const scanner: QrScanner = new QrScanner(
      video,
      ({ data }: QrScanner.ScanResult): void => {
        if (done) return;
        const code: string | null = codeFrom(data);
        if (code === null) {
          setProblem("foreign");
          return;
        }
        done = true;
        manager.join(code);
      },
      { returnDetailedScanResult: true, highlightScanRegion: true },
    );
    scanner.start().catch((): void => {
      if (!done) setProblem("camera");
    });
    return (): void => {
      done = true;
      scanner.destroy();
      frame.replaceChildren(); // 테두리 표시는 destroy가 지우지 않는다
    };
  }, [manager]);

  return (
    <>
      <div className="scan" ref={box} hidden={problem === "camera"} />
      {problem && (
        <p className="meta stop" role="status">
          {PROBLEM_TEXT[problem]}
        </p>
      )}
    </>
  );
}
