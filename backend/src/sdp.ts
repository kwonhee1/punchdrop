// 브라우저의 offer에서 필요한 값을 읽고, 서버의 answer를 만든다. 데이터 채널 하나짜리 offer만 다룬다.

import { randomBytes } from "node:crypto";
import { isIPv4 } from "node:net";
import { endpointKey, type Endpoint } from "./address.ts";

const MAX_CANDIDATES: number = 4;

export interface OfferInfo {
  ufrag: string;
  pwd: string;
  mid: string;
  /** IPv4 UDP 후보 (host, srflx) */
  candidates: Endpoint[];
}

export interface IceCredentials {
  ufrag: string;
  pwd: string;
}

export interface AnswerOptions extends IceCredentials {
  mid: string;
  address: string;
  port: number;
}

export function parseOffer(sdp: string): OfferInfo {
  const lines: string[] = sdp.split(/\r?\n/);
  const media: string[] = lines.filter((line: string): boolean => line.startsWith("m="));
  if (media.length !== 1 || !media[0].startsWith("m=application ")) throw new Error("지원하지 않는 offer (데이터 채널 하나만 지원)");

  const value = (prefix: string): string | undefined => lines.find((line: string): boolean => line.startsWith(prefix))?.slice(prefix.length);
  const ufrag: string = value("a=ice-ufrag:") ?? "";
  const pwd: string = value("a=ice-pwd:") ?? "";
  const mid: string = value("a=mid:") ?? "0";
  if (!/^[A-Za-z0-9+/]{4,256}$/.test(ufrag) || !/^[A-Za-z0-9+/]{22,256}$/.test(pwd)) throw new Error("offer의 ICE 인증값이 없거나 형식이 틀림");
  if (!/^[A-Za-z0-9_-]{1,16}$/.test(mid)) throw new Error("offer의 mid 형식이 틀림");

  const found: Map<string, Endpoint> = new Map<string, Endpoint>();
  for (const line of lines) {
    const match: RegExpExecArray | null = /^a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ (?:host|srflx)(?: |$)/i.exec(line);
    if (!match) continue;
    const endpoint: Endpoint = { address: match[1], port: Number(match[2]) };
    if (!isIPv4(endpoint.address) || endpoint.port < 1 || endpoint.port > 65535) continue;
    found.set(endpointKey(endpoint), endpoint);
    if (found.size === MAX_CANDIDATES) break;
  }
  return { ufrag, pwd, mid, candidates: [...found.values()] };
}

export function newIceCredentials(): IceCredentials {
  return { ufrag: randomBytes(6).toString("base64"), pwd: randomBytes(18).toString("base64") };
}

export function buildAnswer(options: AnswerOptions): string {
  // DTLS는 하지 않지만, 지문 줄이 없으면 브라우저가 answer를 받아들이지 않는다
  const fingerprint: string = [...randomBytes(32)].map((b: number): string => b.toString(16).padStart(2, "0").toUpperCase()).join(":");
  return [
    "v=0",
    `o=- ${randomBytes(6).readUIntBE(0, 6)} 2 IN IP4 127.0.0.1`,
    "s=-",
    "t=0 0",
    `a=group:BUNDLE ${options.mid}`,
    `m=application ${options.port} UDP/DTLS/SCTP webrtc-datachannel`,
    `c=IN IP4 ${options.address}`,
    `a=candidate:1 1 udp 2130706431 ${options.address} ${options.port} typ host`,
    "a=end-of-candidates",
    `a=ice-ufrag:${options.ufrag}`,
    `a=ice-pwd:${options.pwd}`,
    `a=fingerprint:sha-256 ${fingerprint}`,
    "a=setup:active",
    `a=mid:${options.mid}`,
    "a=sctp-port:5000",
    "",
  ].join("\r\n");
}
