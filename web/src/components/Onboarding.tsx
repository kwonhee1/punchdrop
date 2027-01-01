import { useEffect, useRef, useState, type JSX, type RefObject } from "react";
import { shareAddress } from "../lib/format";

const ONBOARDED_KEY: string = "punchdrop.onboarded";

function alreadyRead(): boolean {
  try {
    return localStorage.getItem(ONBOARDED_KEY) !== null;
  } catch {
    return false; // 저장을 막은 브라우저는 늘 첫 접속이다
  }
}

/**
 * 첫 접속에만 사용 순서를 화면 위에 덮어 보여 준다. '다 읽고 확인했어요'를 눌러야 다시 뜨지 않는다.
 * 화면 상태와 상관없이 덮으므로 연결은 뒤에서 계속된다.
 * Esc로는 이번만 닫힌다. 읽은 것으로 저장하지 않아 다음 접속에 다시 보인다.
 * @param joining 연결 주소(?code=)로 들어와 연결하는 중
 */
export function Onboarding({ joining }: { joining: boolean }): JSX.Element | null {
  const [done, setDone] = useState<boolean>(alreadyRead);
  const dialog: RefObject<HTMLDialogElement | null> = useRef<HTMLDialogElement>(null);

  useEffect((): (() => void) | undefined => {
    const el: HTMLDialogElement | null = dialog.current;
    if (!el) return;
    el.showModal();
    return (): void => el.close();
  }, []);

  if (done) return null;

  const confirm = (): void => {
    try {
      localStorage.setItem(ONBOARDED_KEY, "1");
    } catch {
      // 저장할 수 없으면 다음 접속에도 다시 보인다
    }
    setDone(true);
  };

  return (
    <dialog ref={dialog} className="onboarding" aria-labelledby="onboarding-title">
      <h2 id="onboarding-title">PunchDrop 사용 방법</h2>
      {joining && <p className="notice">QR을 다시 찍거나 코드를 넣지 않아도 됩니다. 확인을 누르면 연결 상태가 보입니다.</p>}
      <ol>
        <li>
          두 기기에서 이 주소를 엽니다. <b className="address">{shareAddress()}</b>
        </li>
        <li>한쪽에서 '코드 만들기'를 누릅니다. PC가 있으면 PC에서 만듭니다.</li>
        <li>다른 쪽에서 QR을 찍거나 코드를 입력합니다.</li>
        <li>연결되면 양쪽에서 파일과 글을 보냅니다.</li>
      </ol>
      <button type="button" className="primary big" onClick={confirm}>
        다 읽고 확인했어요
      </button>
    </dialog>
  );
}
