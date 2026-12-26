import type { JSX } from "react";
import type { PeerManager, ServerStatus, Snapshot, TestState, TestStatus } from "../lib/peer-manager";

const LAMP_TEXT: Record<TestStatus, string> = { idle: "시험 전", running: "시험 중", ok: "성공", fail: "실패" };
const SERVER_NOTE: Record<ServerStatus, string | null> = { checking: "서버 확인 중…", online: null, offline: "서버 없음" };

export function MeCard({ manager, snapshot }: { manager: PeerManager; snapshot: Snapshot }) {
  const { me, lobby, ipProbed, networkCheck, punchTest, server } = snapshot;
  return (
    <section className="card me">
      <div>
        <div className="label">내 기기</div>
        <div className="name">{me.name}</div>
        <div className="label">{me.device}</div>
      </div>
      <div className="right">
        <div className="label">내 공인 주소</div>
        <div className="mono">{ipProbed ? (me.ip ?? "확인 실패") : "확인 중…"}</div>
        <div className="label">{lobby}</div>
      </div>
      <div className="tests">
        <TestButton name="네트워크 검증" state={networkCheck} onRun={(): void => manager.testNetwork()} />
        <TestButton
          name="펀칭 시험"
          state={punchTest}
          disabled={server !== "online"}
          note={SERVER_NOTE[server]}
          onRun={(): void => manager.testPunch()}
        />
        <FailLine name="네트워크 검증" state={networkCheck} />
        <FailLine name="펀칭 시험" state={punchTest} />
      </div>
    </section>
  );
}

interface TestButtonProps {
  name: string;
  state: TestState;
  disabled?: boolean;
  note?: string | null;
  onRun: () => void;
}

/** 불과 버튼 하나. 안내("서버 없음")는 버튼 아래에 보여 준다. 시험 중에는 글자를 바꾸지 않고 불 색으로 알린다. */
function TestButton({ name, state, disabled = false, note = null, onRun }: TestButtonProps): JSX.Element {
  const lampText: string = LAMP_TEXT[state.status];
  return (
    <div className="test">
      <span className={`lamp ${state.status}`} role="img" aria-label={`${name}: ${lampText}`} title={lampText} />
      <button className="ghost" onClick={onRun} disabled={disabled || state.status === "running"}>
        {name}
      </button>
      {note && <span className="label">{note}</span>}
    </div>
  );
}

/** 실패한 시험의 이유를 빨간 줄로 보여 준다. */
function FailLine({ name, state }: { name: string; state: TestState }): JSX.Element | null {
  if (state.status !== "fail") return null;
  return (
    <div className="status err">
      {name}: {state.reason}
    </div>
  );
}
