// 시작점: 설정을 읽고, UDP 포트를 열고, 로비에 접속한다.

import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import { loadConfig, type Config } from "./config.ts";
import { LogStore, type LogRow } from "./log-store.ts";
import { PunchServer, type LogContext, type OfferRequest, type PunchResult } from "./punch-server.ts";
import { LOBBY_TOPIC, Signaling, type Lobby } from "./signaling.ts";

const config: Config = loadConfig(process.env);
const db: SupabaseClient = createClient(config.supabaseUrl, config.supabaseKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});
const logStore: LogStore = new LogStore(async (rows: LogRow[]): Promise<string | null> => {
  const { error }: { error: { message: string } | null } = await db.from("punch_logs").insert(rows);
  return error ? error.message : null;
});
const log = (message: string, context: LogContext | null): void => logStore.add(message, context);

const me: string = randomBytes(8).toString("hex");
const lobby: Lobby = {
  createChannel: (): RealtimeChannel => db.channel(LOBBY_TOPIC, { config: { presence: { key: me }, broadcast: { self: false } } }),
  disconnect: (): Promise<unknown> => db.realtime.disconnect(),
};

const punchServer: PunchServer = new PunchServer({
  publicIp: config.publicIp,
  ports: config.udpPorts,
  allowPrivateTargets: config.allowPrivateTargets,
  logPacketHex: config.logPacketHex,
  log,
  onResult: (result: PunchResult): void => void signaling.sendResult(result),
});
const signaling: Signaling = new Signaling(lobby, {
  me,
  name: config.serverName,
  publicIp: config.publicIp,
  answer: (request: OfferRequest): Promise<string | null> => punchServer.handleOffer(request),
  log,
});

await punchServer.start();
log(`서버 시작: id ${me}, 공인 IP ${config.publicIp}, UDP 포트 ${punchServer.listening.join(", ")}`, null);
signaling.start();

let stopping: boolean = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  log("서버 종료", null);
  signaling.stop();
  await punchServer.stop();
  await db.removeAllChannels();
  await logStore.stop();
  process.exit(0);
}
process.on("SIGINT", (): void => void stop());
process.on("SIGTERM", (): void => void stop());
