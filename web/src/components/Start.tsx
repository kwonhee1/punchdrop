import { useState, type ChangeEvent, type FormEvent, type JSX } from "react";
import { shareAddress } from "../lib/format";
import { isTouch } from "../lib/identity";
import type { PeerManager, Snapshot } from "../lib/peer-manager";
import { DevicePair } from "./icons";
import { QrScan } from "./QrScan";

/** 첫 화면: 무슨 서비스인지 알리고, 코드를 만들거나 다른 기기의 QR·코드로 들어간다 */
export function Start({ manager, snapshot }: { manager: PeerManager; snapshot: Snapshot }): JSX.Element {
  /** 휴대폰·태블릿은 QR 찍기를, PC는 코드 만들기를 먼저 크게 둔다 */
  const touch: boolean = isTouch();
  const host: JSX.Element = <HostCard key="host" manager={manager} primary={!touch} />;
  const join: JSX.Element = <JoinCard key="join" manager={manager} touch={touch} />;

  return (
    <>
      {snapshot.partnerLeft && (
        <p className="card banner" role="status">
          상대가 연결을 끊었습니다.
        </p>
      )}
      <section className="card hero" aria-label="서비스 소개">
        <h2>로그인 없이 공용 PC·남의 PC로 파일과 링크 보내기</h2>
        <DevicePair />
        <p className="meta">파일(여러 개)·글·링크 · 휴대폰·태블릿·PC 브라우저</p>
        <p className="meta">
          다른 기기에서 열 주소 <b className="address">{shareAddress()}</b>
        </p>
        <p className="meta">
          이 기기: {snapshot.me.name} · {snapshot.me.device}
        </p>
      </section>
      <main className="columns">{touch ? [join, host] : [host, join]}</main>
    </>
  );
}

function HostCard({ manager, primary }: { manager: PeerManager; primary: boolean }): JSX.Element {
  return (
    <section className="card panel">
      <h2>여기서 코드 만들기</h2>
      <p className="meta">코드를 만들고, 다른 기기에서 QR을 찍거나 코드를 넣습니다.</p>
      <button type="button" className={primary ? "primary big" : "quiet"} onClick={(): void => manager.host()}>
        코드 만들기
      </button>
    </section>
  );
}

function JoinCard({ manager, touch }: { manager: PeerManager; touch: boolean }): JSX.Element {
  const [code, setCode] = useState<string>("");
  const [scanning, setScanning] = useState<boolean>(false);
  const submit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    manager.join(code);
  };

  const camera: JSX.Element | null = scanning ? <QrScan manager={manager} /> : null;
  const scanButton: JSX.Element = (
    <button type="button" className={touch ? "primary big" : "quiet"} onClick={(): void => setScanning((on: boolean): boolean => !on)}>
      {scanning ? "카메라 끄기" : "QR 찍기"}
    </button>
  );
  const form: JSX.Element = (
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
  );

  return (
    <section className="card panel">
      <h2>다른 기기의 QR·코드</h2>
      {touch ? (
        <>
          {scanButton}
          {camera}
          <p className="meta">또는 다른 기기에 보이는 숫자 6자리를 입력합니다.</p>
          {form}
        </>
      ) : (
        <>
          <p className="meta">다른 기기에 보이는 숫자 6자리를 입력하거나 QR을 찍습니다.</p>
          {form}
          {camera}
          {scanButton}
        </>
      )}
    </section>
  );
}
