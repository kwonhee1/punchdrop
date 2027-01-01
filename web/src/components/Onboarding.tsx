import { useEffect, useRef, useState, type JSX, type RefObject, type UIEvent } from "react";
import makeCode from "../assets/onboarding/1-make-code.webp";
import showQr from "../assets/onboarding/2-show-qr.webp";
import exchange from "../assets/onboarding/3-exchange.webp";

const ONBOARDED_KEY: string = "punchdrop.onboarded";

interface Slide {
  image: string;
  label: string;
}

/** 실제 휴대폰 화면(390x664)을 찍은 것이다. 해당 화면의 모양을 바꾸면 다시 찍어야 한다. */
const SLIDES: readonly Slide[] = [
  { image: makeCode, label: "한 기기에서 코드 만들기" },
  { image: showQr, label: "QR을 다른 기기로 찍기" },
  { image: exchange, label: "파일과 글 주고받기" },
];

function alreadyRead(): boolean {
  try {
    return localStorage.getItem(ONBOARDED_KEY) !== null;
  } catch {
    return false; // 저장을 막은 브라우저는 늘 첫 접속이다
  }
}

/**
 * 사용 방법 페이지. 실제 화면을 넘겨 보고 마지막의 '확인했어요'를 눌러야 다시 뜨지 않는다.
 * Esc로는 이번만 닫힌다. 읽은 것으로 저장하지 않아 다음에 다시 보인다.
 */
export function Onboarding(): JSX.Element | null {
  const [done, setDone] = useState<boolean>(alreadyRead);
  const [page, setPage] = useState<number>(0);
  const dialog: RefObject<HTMLDialogElement | null> = useRef<HTMLDialogElement>(null);
  const slides: RefObject<HTMLDivElement | null> = useRef<HTMLDivElement>(null);

  useEffect((): (() => void) | undefined => {
    const el: HTMLDialogElement | null = dialog.current;
    if (!el) return;
    el.showModal();
    el.focus(); // 첫 버튼에 선택 테두리가 생기지 않게 페이지에 초점을 둔다
    return (): void => el.close();
  }, []);

  if (done) return null;

  const last: boolean = page === SLIDES.length - 1;
  const go = (next: number): void => {
    const el: HTMLDivElement | null = slides.current;
    el?.scrollTo({ left: next * el.clientWidth, behavior: "smooth" });
  };
  // 손가락으로 넘겨도 지금 몇 번째인지 맞춘다
  const onScroll = (e: UIEvent<HTMLDivElement>): void => {
    const el: HTMLDivElement = e.currentTarget;
    setPage(Math.round(el.scrollLeft / el.clientWidth));
  };
  const confirm = (): void => {
    try {
      localStorage.setItem(ONBOARDED_KEY, "1");
    } catch {
      // 저장할 수 없으면 다음 접속에도 다시 보인다
    }
    setDone(true);
  };

  return (
    <dialog ref={dialog} className="onboarding" tabIndex={-1} aria-label="PunchDrop 사용 방법">
      <div className="onboarding-page">
        <h2>PunchDrop 사용 방법</h2>
        <div ref={slides} className="slides" onScroll={onScroll}>
          {SLIDES.map(
            (slide: Slide, index: number): JSX.Element => (
              <figure key={slide.label}>
                <figcaption>
                  {index + 1}. {slide.label}
                </figcaption>
                <div className="shot">
                  <img src={slide.image} width={780} height={1328} alt={`${slide.label} 화면`} />
                </div>
              </figure>
            ),
          )}
        </div>
        <div className="dots" aria-hidden="true">
          {SLIDES.map(
            (slide: Slide, index: number): JSX.Element => (
              <i key={slide.label} className={index === page ? "on" : ""} />
            ),
          )}
        </div>
        <div className="onboarding-actions">
          {page > 0 && (
            <button type="button" className="quiet" onClick={(): void => go(page - 1)}>
              이전
            </button>
          )}
          <button type="button" className="primary big" onClick={last ? confirm : (): void => go(page + 1)}>
            {last ? "확인했어요" : "다음"}
          </button>
        </div>
      </div>
    </dialog>
  );
}
