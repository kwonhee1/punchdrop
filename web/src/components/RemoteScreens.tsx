import { useEffect, useRef, type JSX, type RefObject } from "react";
import type { Snapshot } from "../lib/peer-manager";

/** 상대가 공유 중인 화면. 없으면 아무것도 그리지 않는다. */
export function RemoteScreens({ snapshot }: { snapshot: Snapshot }): JSX.Element | null {
  const stream: MediaStream | null | undefined = snapshot.link?.remoteScreen;
  if (!stream) return null;
  return (
    <section className="card panel">
      <h2>공유된 화면</h2>
      <ScreenVideo name={snapshot.partner?.name ?? "상대"} stream={stream} />
    </section>
  );
}

function ScreenVideo({ name, stream }: { name: string; stream: MediaStream }): JSX.Element {
  const ref: RefObject<HTMLVideoElement | null> = useRef<HTMLVideoElement>(null);
  useEffect((): void => {
    const el: HTMLVideoElement | null = ref.current;
    if (el) el.srcObject = stream;
  }, [stream]);
  return (
    <figure className="screen">
      <figcaption className="meta">{name}의 화면</figcaption>
      <video ref={ref} autoPlay muted playsInline controls />
    </figure>
  );
}
