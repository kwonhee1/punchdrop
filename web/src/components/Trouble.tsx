import type { JSX } from "react";
import type { PeerManager, Snapshot } from "../lib/peer-manager";
import type { ServerStatus, TestState, TestStatus } from "../lib/punch-tester";

const LAMP_TEXT: Record<TestStatus, string> = { idle: "시험 전", running: "시험 중", ok: "성공", fail: "실패" };
const SERVER_NOTE: Record<ServerStatus, string | null> = { checking: "서버 확인 중…", online: null, offline: "서버 없음" };

/** 접어 두는 문제 해결: 네트워크 검증, 로그. 펀칭 시험은 개발 중에만 보인다 */
export function Trouble({ manager, snapshot }: { manager: PeerManager; snapshot: Snapshot }): JSX.Element {
  const { networkCheck, punchTest, server, logs } = snapshot;
  return (
    <details className="card">
      <summary>문제 해결</summary>
      <div className="tools">
        <Test name="네트워크 검증" state={networkCheck} onRun={(): void => manager.tester?.testNetwork()} />
        {import.meta.env.DEV && (
          <Test name="펀칭 시험" state={punchTest} disabled={server !== "online"} note={SERVER_NOTE[server]} onRun={(): void => manager.tester?.testPunch()} />
        )}
      </div>
      <pre>{logs.join("\n")}</pre>
    </details>
  );
}

interface TestProps {
  name: string;
  state: TestState;
  disabled?: boolean;
  note?: string | null;
  onRun: () => void;
}

function Test({ name, state, disabled = false, note = null, onRun }: TestProps): JSX.Element {
  return (
    <div className="test">
      <span className={`lamp ${state.status}`} role="img" aria-label={`${name}: ${LAMP_TEXT[state.status]}`} title={LAMP_TEXT[state.status]} />
      <button type="button" className="quiet small" onClick={onRun} disabled={disabled || state.status === "running"}>
        {name}
      </button>
      {note && <span className="meta">{note}</span>}
      {state.status === "fail" && <span className="meta stop">{state.reason}</span>}
    </div>
  );
}
