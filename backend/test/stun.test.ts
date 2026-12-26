import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ATTR,
  decodeStun,
  decodeXorAddress,
  encodeStun,
  encodeXorAddress,
  getAttribute,
  newTransactionId,
  verifyFingerprint,
  verifyIntegrity,
  type StunMessage,
} from "../src/stun.ts";

// RFC 5769의 시험 벡터
const PASSWORD: string = "VOkJxbRl1RmTxUk/WvJxBt";
const hex = (text: string): Buffer => Buffer.from(text.replace(/\s+/g, ""), "hex");

const REQUEST: Buffer = hex(`
  00010058 2112a442 b7e7a701 bc34d686 fa87dfae
  80220010 5354554e 20746573 7420636c 69656e74
  00240004 6e0001ff
  80290008 932ff9b1 51263b36
  00060009 6576746a 3a683676 59202020
  00080014 9aeaa70c bfd8cb56 781ef2b5 b2d3f249 c1b571a2
  80280004 e57a3bcf
`);

const RESPONSE: Buffer = hex(`
  0101003c 2112a442 b7e7a701 bc34d686 fa87dfae
  8022000b 74657374 20766563 746f7220
  00200008 0001a147 e112a643
  00080014 2b91f599 fd9e90c3 8c7489f9 2af9ba53 f06be7d7
  80280004 c07d4c96
`);

test("RFC 5769 요청: 읽기, 무결성, 지문", (): void => {
  const message: StunMessage | null = decodeStun(REQUEST);
  assert.ok(message);
  assert.equal(message.cls, "request");
  assert.equal(getAttribute(message, ATTR.username)?.toString(), "evtj:h6vY");
  assert.ok(verifyIntegrity(message, PASSWORD));
  assert.ok(verifyFingerprint(message));
  assert.equal(verifyIntegrity(message, "wrong-password"), false);
});

test("RFC 5769 응답: XOR-MAPPED-ADDRESS", (): void => {
  const message: StunMessage | null = decodeStun(RESPONSE);
  assert.ok(message);
  assert.equal(message.cls, "success");
  assert.ok(verifyIntegrity(message, PASSWORD));
  assert.ok(verifyFingerprint(message));
  const value: Buffer | undefined = getAttribute(message, ATTR.xorMappedAddress);
  assert.ok(value);
  assert.deepEqual(decodeXorAddress(value), { address: "192.0.2.1", port: 32853 });
});

test("만든 패킷을 다시 읽으면 검증을 통과하고, 바꾸면 실패한다", (): void => {
  const packet: Buffer = encodeStun({
    cls: "success",
    transactionId: newTransactionId(),
    attributes: [[ATTR.xorMappedAddress, encodeXorAddress({ address: "203.0.113.200", port: 65535 })]],
    password: PASSWORD,
  });
  const message: StunMessage | null = decodeStun(packet);
  assert.ok(message && verifyIntegrity(message, PASSWORD) && verifyFingerprint(message));
  packet[packet.length - 40] ^= 1;
  const broken: StunMessage | null = decodeStun(packet);
  assert.equal(broken !== null && verifyIntegrity(broken, PASSWORD) && verifyFingerprint(broken), false);
});

test("STUN이 아니거나 잘린 데이터는 null", (): void => {
  assert.equal(decodeStun(Buffer.from("hello world, this is not stun")), null);
  assert.equal(decodeStun(REQUEST.subarray(0, 30)), null);
  assert.equal(decodeStun(Buffer.alloc(0)), null);
});
