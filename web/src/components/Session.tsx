import type { JSX } from "react";
import type { PeerManager, PeerState, PeerView, Snapshot } from "../lib/peer-manager";
import { Device } from "./Device";
import { ReceivedPanel } from "./ReceivedPanel";
import { RemoteScreens } from "./RemoteScreens";
import { SendPanel } from "./SendPanel";
import { FAIL_HINT } from "./Waiting";

const STATE_TEXT: Record<PeerState, string> = { connecting: "연결 중…", connected: "연결됨", failed: "연결 실패", closed: "연결 끊김" };

/** 연결된 화면. 끊긴 뒤에도 목록은 남는다. */
export function Session({ manager, snapshot }: { manager: PeerManager; snapshot: Snapshot }): JSX.Element {
  const { me, partner, code, isHost, sent, received } = snapshot;
  const link: PeerView = snapshot.link ?? { state: "connecting" };
  const connected: boolean = link.state === "connected";
  const good: boolean = connected && !link.unstable;
  const lost: boolean = link.state === "closed" || link.state === "failed";

  return (
    <>
      <section className="card link" aria-label="연결 상태">
        <Device info={me} note="이 기기" />
        <div className={good ? "wire" : "wire unstable"}>
          <span className="pill">{connected && link.unstable ? "연결 불안정" : STATE_TEXT[link.state]}</span>
        </div>
        {partner && <Device info={partner} />}
      </section>
      {lost && (
        <section className="card panel center">
          <p className="meta stop">{FAIL_HINT}</p>
          {!isHost && code && (
            <button type="button" className="primary" onClick={(): void => manager.join(code)}>
              다시 연결
            </button>
          )}
        </section>
      )}
      <main className="columns">
        <SendPanel box={manager.box} items={sent} disabled={!connected} />
        <ReceivedPanel box={manager.box} items={received} />
      </main>
      <RemoteScreens snapshot={snapshot} />
    </>
  );
}
