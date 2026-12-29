import { useEffect, type JSX } from "react";
import { Logo } from "./components/icons";
import { Session } from "./components/Session";
import { Start } from "./components/Start";
import { Trouble } from "./components/Trouble";
import { Waiting } from "./components/Waiting";
import { useBlockStrayDrop } from "./hooks/useBlockStrayDrop";
import { usePeerManager } from "./hooks/usePeerManager";

const CONFIG = { supabaseUrl: __SUPABASE_URL__, supabaseKey: __SUPABASE_KEY__ };

/** 연결 주소(?code=)로 열었으면 그 코드로 바로 들어간다. 코드는 한 번만 쓰므로 주소에서 지운다. */
const LINK_CODE: string | null = new URLSearchParams(window.location.search).get("code");
if (LINK_CODE !== null) window.history.replaceState(null, "", window.location.pathname);

export default function App(): JSX.Element {
  const [manager, snapshot] = usePeerManager(CONFIG);
  useBlockStrayDrop();
  useEffect((): void => {
    if (LINK_CODE !== null) manager.join(LINK_CODE);
  }, [manager]);

  const { pairing, link, sent, received } = snapshot;
  // 한 번 연결됐으면 끊기거나 다시 거는 중에도 목록이 있는 화면에 머문다
  const inSession: boolean =
    pairing !== "idle" && link !== null && (link.state === "connected" || link.state === "closed" || sent.length + received.length > 0);
  const action: string = !inSession ? "취소" : link?.state === "connected" ? "연결 끊기" : "처음으로";

  return (
    <div className="wrap">
      <header>
        <div className="brand">
          <Logo />
          <h1>
            Punch<span>Drop</span>
          </h1>
        </div>
        {pairing !== "idle" && (
          <button type="button" className="quiet" onClick={(): void => manager.disconnect()}>
            {action}
          </button>
        )}
      </header>

      {pairing === "idle" ? (
        <Start manager={manager} snapshot={snapshot} />
      ) : inSession ? (
        <Session manager={manager} snapshot={snapshot} />
      ) : (
        <Waiting manager={manager} snapshot={snapshot} />
      )}

      <Trouble manager={manager} snapshot={snapshot} />
    </div>
  );
}
