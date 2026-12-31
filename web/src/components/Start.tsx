import { useState, type ChangeEvent, type FormEvent, type JSX } from "react";
import type { PeerManager, Snapshot } from "../lib/peer-manager";
import { Device } from "./Device";
import { QrScan } from "./QrScan";

/** 첫 화면: 코드를 만들거나, 다른 기기의 코드를 입력한다 */
export function Start({ manager, snapshot }: { manager: PeerManager; snapshot: Snapshot }): JSX.Element {
  const [code, setCode] = useState<string>("");
  const [scanning, setScanning] = useState<boolean>(false);
  const submit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    manager.join(code);
  };

  return (
    <>
      <section className="card link single" aria-label="내 기기">
        <Device info={snapshot.me} note="이 기기" />
        <span className="meta">설치도 로그인도 없이, 내 기기끼리 파일과 글 보내기</span>
      </section>
      <main className="columns">
        <section className="card panel">
          <h2>이 기기에서 시작</h2>
          <p className="meta">코드를 만들어 다른 기기에 입력합니다.</p>
          <button type="button" className="primary" onClick={(): void => manager.host()}>
            코드 만들기
          </button>
        </section>
        <section className="card panel">
          <h2>코드 입력</h2>
          <p className="meta">다른 기기에 보이는 숫자 6자리를 입력하거나 QR을 찍습니다.</p>
          <form className="code-form" onSubmit={submit}>
            <input
              value={code}
              inputMode="numeric"
              autoComplete="off"
              placeholder="000000"
              aria-label="코드"
              onChange={(e: ChangeEvent<HTMLInputElement>): void => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            />
            <button type="submit" className="primary" disabled={code.length !== 6}>
              연결
            </button>
          </form>
          {scanning && <QrScan manager={manager} />}
          <button type="button" className="quiet" onClick={(): void => setScanning((on: boolean): boolean => !on)}>
            {scanning ? "카메라 끄기" : "QR 찍기"}
          </button>
        </section>
      </main>
    </>
  );
}
