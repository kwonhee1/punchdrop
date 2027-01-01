// 받는 파일의 조각을 두는 곳.
// 되는 브라우저는 OPFS(사이트 전용 디스크)에 바로 써서 메모리에 쌓지 않는다. 못 쓰면 메모리에 Blob으로 묶는다.
// 탭마다 폴더를 하나 쓰고, 목록을 지울 때 비운다. 탭을 그냥 닫아 남은 폴더는 다음 접속 때 지운다.

import type { DiskReply, DiskRequest } from "./file-sink.worker";
import { newId } from "./identity";

export interface FileSink {
  /** 조각을 순서대로 넣는다. part는 넘겨주므로 다시 쓰지 않는다 */
  write(part: ArrayBuffer): void;
  /** 다 받았다. 받은 파일을 돌려준다 */
  finish(): Promise<Blob>;
  /** 받지 않기로 했다. 쓴 것을 버린다 */
  discard(): void;
}

/** OPFS를 못 쓸 때 메모리로 받는 가장 큰 파일 */
export const MEMORY_LIMIT: number = 1024 ** 3;
/** 메모리로 받을 때 이만큼마다 Blob으로 묶는다 */
const MEMORY_BLOCK: number = 8 * 1024 ** 2;
const DIR_PREFIX: string = "punchdrop-";

const NO_SPACE: string = "저장 공간이 부족합니다";
const NO_WRITE: string = "저장하지 못했습니다";
const TOO_BIG: string = "이 브라우저에서는 1GB보다 큰 파일을 받을 수 없습니다";

interface Waiting {
  closed: () => void;
  failed: (reason: string) => void;
}

/** 이 탭의 OPFS 폴더와 거기에 쓰는 Worker */
class Disk {
  private readonly worker: Worker = new Worker(new URL("./file-sink.worker.ts", import.meta.url), { type: "module" });
  private readonly files: Map<string, Waiting> = new Map<string, Waiting>();

  constructor(
    private readonly root: FileSystemDirectoryHandle,
    private readonly dir: string,
  ) {
    this.worker.onmessage = (event: MessageEvent<DiskReply>): void => {
      const reply: DiskReply = event.data;
      const waiting: Waiting | undefined = this.files.get(reply.name);
      if (reply.type === "closed") waiting?.closed();
      else waiting?.failed(reply.full ? NO_SPACE : NO_WRITE);
    };
    this.worker.onerror = (): void => {
      for (const waiting of this.files.values()) waiting.failed(NO_WRITE);
    };
  }

  /** @param expected 받을 크기(바이트, 어림값) @param onError 쓰지 못하게 됐을 때 한 번 부른다 */
  open(expected: number, onError: (reason: string) => void): FileSink {
    const name: string = newId();
    let error: string | null = null;
    let done: { resolve: () => void; reject: (e: Error) => void } | null = null;
    const fail = (reason: string): void => {
      if (error !== null) return;
      error = reason;
      done?.reject(new Error(reason));
      onError(reason);
    };
    this.files.set(name, { closed: (): void => done?.resolve(), failed: fail });
    this.post({ type: "open", dir: this.dir, name });
    // 다 받기 전에 공간이 모자라는 것을 먼저 알린다
    void navigator.storage.estimate().then(({ quota, usage }: StorageEstimate): void => {
      if (this.files.has(name) && quota !== undefined && expected > quota - (usage ?? 0)) fail(NO_SPACE);
    });

    return {
      write: (part: ArrayBuffer): void => {
        if (error === null) this.post({ type: "write", name, part }, [part]);
      },
      finish: async (): Promise<Blob> => {
        if (error !== null) throw new Error(error);
        await new Promise<void>((resolve: () => void, reject: (e: Error) => void): void => {
          done = { resolve, reject };
          this.post({ type: "close", name });
        });
        this.files.delete(name);
        const dir: FileSystemDirectoryHandle = await this.root.getDirectoryHandle(this.dir);
        return (await dir.getFileHandle(name)).getFile();
      },
      discard: (): void => {
        this.files.delete(name);
        this.post({ type: "remove", dir: this.dir, name });
      },
    };
  }

  /** 다 받은 파일을 모두 지운다 */
  clear(): void {
    this.post({ type: "clear", dir: this.dir });
  }

  private post(request: DiskRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(request, transfer);
  }
}

/** 메모리에 받는다. OPFS를 못 쓰는 브라우저(비공개 모드 등)에서만 쓴다 */
function memorySink(expected: number, onError: (reason: string) => void): FileSink {
  const refused: boolean = expected > MEMORY_LIMIT;
  let blocks: Blob[] = [];
  let pending: ArrayBuffer[] = [];
  let size: number = 0;
  if (refused) queueMicrotask((): void => onError(TOO_BIG));
  return {
    write: (part: ArrayBuffer): void => {
      if (refused) return;
      pending.push(part);
      size += part.byteLength;
      if (size < MEMORY_BLOCK) return;
      blocks.push(new Blob(pending));
      pending = [];
      size = 0;
    },
    finish: (): Promise<Blob> => (refused ? Promise.reject(new Error(TOO_BIG)) : Promise.resolve(new Blob([...blocks, ...pending]))),
    discard: (): void => {
      blocks = [];
      pending = [];
    },
  };
}

let disk: Disk | null = null;
let preparing: Promise<void> | null = null;

/** 잠금을 얻으면 held를 부르고, 탭이 닫힐 때까지 놓지 않는다 */
function holdLock(name: string): Promise<void> {
  return new Promise<void>((held: () => void): void => {
    void navigator.locks.request(name, (): Promise<never> => {
      held();
      return new Promise<never>((): void => undefined);
    });
  });
}

/** 닫힌 탭이 남긴 폴더를 지운다. 열려 있는 탭의 폴더는 잠겨 있어 건드리지 않는다 */
async function removeAbandoned(root: FileSystemDirectoryHandle, mine: string): Promise<void> {
  const names: string[] = [];
  for await (const name of root.keys()) if (name.startsWith(DIR_PREFIX) && name !== mine) names.push(name);
  for (const name of names) {
    await navigator.locks.request(name, { ifAvailable: true }, async (lock: Lock | null): Promise<void> => {
      if (lock) await root.removeEntry(name, { recursive: true }).catch((): void => undefined);
    });
  }
}

async function setUp(): Promise<void> {
  if (!navigator.storage?.getDirectory || !navigator.locks || typeof Worker === "undefined") return;
  const root: FileSystemDirectoryHandle = await navigator.storage.getDirectory();
  const dir: string = `${DIR_PREFIX}${newId()}`;
  await holdLock(dir);
  await removeAbandoned(root, dir);
  await root.getDirectoryHandle(dir, { create: true });
  const candidate: Disk = new Disk(root, dir);
  // 실제로 써 본다. 지원하지 않는 곳(비공개 모드 등)은 여기서 실패한다
  const probe: FileSink = candidate.open(1, (): void => undefined);
  probe.write(new ArrayBuffer(1));
  await probe.finish();
  probe.discard();
  disk = candidate;
}

/** 디스크를 쓸 수 있는지 미리 확인해 둔다. 여러 번 불러도 한 번만 한다 */
export function prepareDisk(log: (message: string) => void): void {
  preparing ??= setUp()
    .catch((e: unknown): void => log(`디스크 저장을 쓸 수 없음: ${e instanceof Error ? e.message : String(e)}`))
    .then((): void => log(`받는 파일 저장: ${disk ? "디스크(OPFS)" : "메모리"}`));
}

/** @param expected 받을 크기(바이트, 어림값) @param onError 받을 수 없게 됐을 때 부른다 (나중에 부른다) */
export function openSink(expected: number, onError: (reason: string) => void): FileSink {
  return disk ? disk.open(expected, onError) : memorySink(expected, onError);
}

/** 디스크에 받아 둔 파일을 지운다 (목록을 지울 때) */
export function clearDisk(): void {
  disk?.clear();
}
