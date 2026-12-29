import type { JSX } from "react";
import type { PeerInfo } from "../lib/peer-manager";
import { DeviceIcon } from "./icons";

export function Device({ info, note }: { info: PeerInfo; note?: string }): JSX.Element {
  return (
    <div className="device">
      <DeviceIcon device={info.device} />
      <div>
        <b>{info.name}</b>
        <small>{note ? `${note} · ${info.device}` : info.device}</small>
      </div>
    </div>
  );
}
