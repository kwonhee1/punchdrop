// 환경 변수에서 설정을 읽는다. 잘못된 값은 시작할 때 바로 알린다.

import { isIPv4 } from "node:net";

export interface Config {
  supabaseUrl: string;
  supabaseKey: string;
  publicIp: string;
  udpPorts: number[];
  serverName: string;
  allowPrivateTargets: boolean;
  logPacketHex: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const required = (name: string): string => {
    const value: string = env[name]?.trim() ?? "";
    if (!value) throw new Error(`환경 변수 ${name}이(가) 비어 있음`);
    return value;
  };

  const publicIp: string = required("PUBLIC_IP");
  if (!isIPv4(publicIp)) throw new Error(`PUBLIC_IP가 IPv4 주소가 아님: ${publicIp}`);

  const udpPorts: number[] = (env.UDP_PORTS?.trim() || "40000,40001").split(",").map(Number);
  if (udpPorts.some((port: number): boolean => !Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error(`UDP_PORTS 형식이 틀림: ${env.UDP_PORTS}`);
  }

  return {
    supabaseUrl: required("SUPABASE_URL"),
    supabaseKey: required("SUPABASE_PUBLISHABLE_KEY"),
    publicIp,
    udpPorts,
    serverName: (env.SERVER_NAME?.trim() || "Backend 서버").slice(0, 40),
    allowPrivateTargets: env.ALLOW_PRIVATE_TARGETS === "true",
    logPacketHex: env.LOG_PACKET_HEX === "true",
  };
}
