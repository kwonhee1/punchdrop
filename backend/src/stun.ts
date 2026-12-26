// STUN(RFC 8489) 패킷을 읽고 만든다. ICE 연결 확인(RFC 8445)에 쓰는 Binding만 다룬다.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { crc32 } from "node:zlib";
import type { Endpoint } from "./address.ts";

export const BINDING: number = 0x0001;
const MAGIC_COOKIE: number = 0x2112a442;
const HEADER_LENGTH: number = 20;
const INTEGRITY_LENGTH: number = 20;
const FINGERPRINT_XOR: number = 0x5354554e;

export const ATTR = {
  username: 0x0006,
  messageIntegrity: 0x0008,
  errorCode: 0x0009,
  xorMappedAddress: 0x0020,
  priority: 0x0024,
  useCandidate: 0x0025,
  software: 0x8022,
  fingerprint: 0x8028,
  iceControlled: 0x8029,
  iceControlling: 0x802a,
} as const;

export type StunClass = "request" | "indication" | "success" | "error";

const CLASS_BITS: Record<StunClass, number> = { request: 0x0000, indication: 0x0010, success: 0x0100, error: 0x0110 };
const CLASS_TEXT: Record<StunClass, string> = { request: "요청", indication: "표시", success: "성공 응답", error: "오류 응답" };

export interface StunAttribute {
  type: number;
  value: Buffer;
  /** 패킷 안에서 이 속성의 머리가 시작하는 위치 */
  offset: number;
}

export interface StunMessage {
  cls: StunClass;
  method: number;
  transactionId: Buffer;
  attributes: StunAttribute[];
  raw: Buffer;
}

export interface StunBuild {
  cls: StunClass;
  transactionId: Buffer;
  attributes?: readonly (readonly [number, Buffer])[];
  /** 있으면 MESSAGE-INTEGRITY를 붙인다 */
  password?: string;
}

export const newTransactionId = (): Buffer => randomBytes(12);

/** STUN 패킷이 아니거나 형식이 틀리면 null. MESSAGE-INTEGRITY 뒤의 속성은 FINGERPRINT만 읽는다. */
export function decodeStun(data: Buffer): StunMessage | null {
  if (data.length < HEADER_LENGTH || (data[0] & 0xc0) !== 0) return null;
  const type: number = data.readUInt16BE(0);
  const length: number = data.readUInt16BE(2);
  if (data.readUInt32BE(4) !== MAGIC_COOKIE || length % 4 !== 0 || length + HEADER_LENGTH !== data.length) return null;

  const attributes: StunAttribute[] = [];
  let offset: number = HEADER_LENGTH;
  let sealed: boolean = false;
  while (offset < data.length) {
    const attributeType: number = data.readUInt16BE(offset);
    const attributeLength: number = data.readUInt16BE(offset + 2);
    const end: number = offset + 4 + attributeLength;
    if (end > data.length) return null;
    if (!sealed || attributeType === ATTR.fingerprint) {
      attributes.push({ type: attributeType, value: data.subarray(offset + 4, end), offset });
    }
    if (attributeType === ATTR.messageIntegrity) sealed = true;
    offset += 4 + padded(attributeLength);
  }

  const classBits: number = type & 0x0110;
  const cls: StunClass = (Object.keys(CLASS_BITS) as StunClass[]).find((name: StunClass): boolean => CLASS_BITS[name] === classBits) ?? "request";
  const method: number = (type & 0x000f) | ((type & 0x00e0) >> 1) | ((type & 0x3e00) >> 2);
  return { cls, method, transactionId: Buffer.from(data.subarray(8, HEADER_LENGTH)), attributes, raw: data };
}

export function getAttribute(message: StunMessage, type: number): Buffer | undefined {
  return message.attributes.find((a: StunAttribute): boolean => a.type === type)?.value;
}

export function verifyIntegrity(message: StunMessage, password: string): boolean {
  const attribute: StunAttribute | undefined = message.attributes.find((a: StunAttribute): boolean => a.type === ATTR.messageIntegrity);
  if (!attribute || attribute.value.length !== INTEGRITY_LENGTH) return false;
  return timingSafeEqual(integrityOf(message.raw.subarray(0, attribute.offset), password), attribute.value);
}

/** FINGERPRINT가 없으면 통과, 있으면 값이 맞아야 한다 */
export function verifyFingerprint(message: StunMessage): boolean {
  const attribute: StunAttribute | undefined = message.attributes.find((a: StunAttribute): boolean => a.type === ATTR.fingerprint);
  if (!attribute) return true;
  return attribute.value.length === 4 && attribute.value.readUInt32BE(0) === fingerprintOf(message.raw.subarray(0, attribute.offset));
}

export function encodeStun(build: StunBuild): Buffer {
  const header: Buffer = Buffer.alloc(HEADER_LENGTH);
  header.writeUInt16BE(BINDING | CLASS_BITS[build.cls], 0);
  header.writeUInt32BE(MAGIC_COOKIE, 4);
  build.transactionId.copy(header, 8);

  let packet: Buffer = header;
  for (const [type, value] of build.attributes ?? []) packet = Buffer.concat([packet, encodeAttribute(type, value)]);
  if (build.password !== undefined) {
    packet = Buffer.concat([packet, encodeAttribute(ATTR.messageIntegrity, integrityOf(packet, build.password))]);
  }
  packet = Buffer.concat([packet, encodeAttribute(ATTR.fingerprint, uint32(fingerprintOf(packet)))]);
  packet.writeUInt16BE(packet.length - HEADER_LENGTH, 2);
  return packet;
}

export function uint32(value: number): Buffer {
  const buffer: Buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value >>> 0, 0);
  return buffer;
}

export function encodeXorAddress(endpoint: Endpoint): Buffer {
  const value: Buffer = Buffer.alloc(8);
  value.writeUInt8(0x01, 1); // IPv4
  value.writeUInt16BE(endpoint.port ^ (MAGIC_COOKIE >>> 16), 2);
  const ip: number = endpoint.address.split(".").reduce((sum: number, part: string): number => ((sum << 8) | Number(part)) >>> 0, 0);
  value.writeUInt32BE((ip ^ MAGIC_COOKIE) >>> 0, 4);
  return value;
}

export function decodeXorAddress(value: Buffer): Endpoint | null {
  if (value.length !== 8 || value[1] !== 0x01) return null;
  const port: number = value.readUInt16BE(2) ^ (MAGIC_COOKIE >>> 16);
  const ip: number = (value.readUInt32BE(4) ^ MAGIC_COOKIE) >>> 0;
  return { address: [ip >>> 24, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join("."), port };
}

/** 로그에 남길 한 줄. 패킷 안의 속성을 순서대로 적는다. */
export function describeStun(message: StunMessage): string {
  const method: string = message.method === BINDING ? "Binding" : `method ${message.method}`;
  const attributes: string = message.attributes.map(describeAttribute).join(", ");
  return `${method} ${CLASS_TEXT[message.cls]} tx=${message.transactionId.toString("hex")} [${attributes}]`;
}

function describeAttribute(attribute: StunAttribute): string {
  const { type, value }: StunAttribute = attribute;
  switch (type) {
    case ATTR.username:
      return `USERNAME=${value.toString("utf8")}`;
    case ATTR.messageIntegrity:
      return "MESSAGE-INTEGRITY";
    case ATTR.errorCode:
      return value.length >= 4 ? `ERROR-CODE=${(value[2] & 7) * 100 + value[3]}` : "ERROR-CODE";
    case ATTR.xorMappedAddress: {
      const endpoint: Endpoint | null = decodeXorAddress(value);
      return `XOR-MAPPED-ADDRESS=${endpoint ? `${endpoint.address}:${endpoint.port}` : "?"}`;
    }
    case ATTR.priority:
      return value.length === 4 ? `PRIORITY=${value.readUInt32BE(0)}` : "PRIORITY";
    case ATTR.useCandidate:
      return "USE-CANDIDATE";
    case ATTR.software:
      return `SOFTWARE=${value.toString("utf8")}`;
    case ATTR.fingerprint:
      return "FINGERPRINT";
    case ATTR.iceControlled:
      return "ICE-CONTROLLED";
    case ATTR.iceControlling:
      return "ICE-CONTROLLING";
    default:
      return `0x${type.toString(16).padStart(4, "0")}(${value.length}B)`;
  }
}

const padded = (length: number): number => Math.ceil(length / 4) * 4;

function encodeAttribute(type: number, value: Buffer): Buffer {
  const attribute: Buffer = Buffer.alloc(4 + padded(value.length));
  attribute.writeUInt16BE(type, 0);
  attribute.writeUInt16BE(value.length, 2);
  value.copy(attribute, 4);
  return attribute;
}

/** prefix는 MESSAGE-INTEGRITY 바로 앞까지. 머리의 길이는 MESSAGE-INTEGRITY까지 있는 것처럼 고쳐서 계산한다. */
function integrityOf(prefix: Buffer, password: string): Buffer {
  const copy: Buffer = Buffer.from(prefix);
  copy.writeUInt16BE(copy.length - HEADER_LENGTH + 4 + INTEGRITY_LENGTH, 2);
  return createHmac("sha1", password).update(copy).digest();
}

/** prefix는 FINGERPRINT 바로 앞까지 */
function fingerprintOf(prefix: Buffer): number {
  const copy: Buffer = Buffer.from(prefix);
  copy.writeUInt16BE(copy.length - HEADER_LENGTH + 8, 2);
  return (crc32(copy) ^ FINGERPRINT_XOR) >>> 0;
}
