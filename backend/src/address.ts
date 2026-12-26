// UDP 주소 다루기. 서버가 패킷을 보내도 되는 주소인지도 여기서 가린다.

import { BlockList, isIPv4 } from "node:net";

export interface Endpoint {
  address: string;
  port: number;
}

export const endpointKey = (endpoint: Endpoint): string => `${endpoint.address}:${endpoint.port}`;

/** 인터넷의 공인 주소가 아닌 대역 (사설, 루프백, 링크로컬, CGNAT, 멀티캐스트 등) */
const RESERVED: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const reserved: BlockList = new BlockList();
for (const [network, prefix] of RESERVED) reserved.addSubnet(network, prefix, "ipv4");

export function isPublicIPv4(address: string): boolean {
  return isIPv4(address) && !reserved.check(address, "ipv4");
}
