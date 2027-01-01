// OPFS에 쓰는 일만 하는 Web Worker. iOS Safari는 Worker 안의 createSyncAccessHandle로만 쓸 수 있다(iOS 26 전).
// 요청은 온 순서대로 하나씩 처리한다.

export type DiskRequest =
  | { type: "open"; dir: string; name: string }
  | { type: "write"; name: string; part: ArrayBuffer }
  | { type: "close"; name: string }
  | { type: "remove"; dir: string; name: string }
  | { type: "clear"; dir: string };

export type DiskReply = { type: "closed"; name: string } | { type: "failed"; name: string; full: boolean };

/** lib.dom에는 없는 Worker 전용 타입. 오래된 Safari(16.4 전)는 flush, close가 Promise라 항상 await한다 */
interface SyncAccess {
  write(buffer: ArrayBuffer, options: { at: number }): number;
  flush(): void | Promise<void>;
  close(): void | Promise<void>;
}
type SyncFileHandle = FileSystemFileHandle & { createSyncAccessHandle(): Promise<SyncAccess> };

interface OpenFile {
  access: SyncAccess;
  offset: number;
}

const files: Map<string, OpenFile> = new Map<string, OpenFile>();
let queue: Promise<void> = Promise.resolve();

const reply = (message: DiskReply): void => self.postMessage(message);

async function folder(name: string): Promise<FileSystemDirectoryHandle> {
  const root: FileSystemDirectoryHandle = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(name, { create: true });
}

async function closeFile(name: string): Promise<void> {
  const file: OpenFile | undefined = files.get(name);
  files.delete(name);
  await file?.access.close();
}

async function handle(request: DiskRequest): Promise<void> {
  switch (request.type) {
    case "open": {
      const dir: FileSystemDirectoryHandle = await folder(request.dir);
      const entry = (await dir.getFileHandle(request.name, { create: true })) as SyncFileHandle;
      files.set(request.name, { access: await entry.createSyncAccessHandle(), offset: 0 });
      return;
    }
    case "write": {
      const file: OpenFile | undefined = files.get(request.name);
      if (!file) return; // 열지 못했거나 이미 버린 파일의 남은 조각
      const length: number = request.part.byteLength;
      if (file.access.write(request.part, { at: file.offset }) !== length) throw new DOMException("다 쓰지 못함", "QuotaExceededError");
      file.offset += length;
      return;
    }
    case "close": {
      const file: OpenFile | undefined = files.get(request.name);
      if (!file) throw new Error("연 파일이 없음");
      await file.access.flush();
      await closeFile(request.name);
      reply({ type: "closed", name: request.name });
      return;
    }
    case "remove": {
      await closeFile(request.name);
      const dir: FileSystemDirectoryHandle = await folder(request.dir);
      await dir.removeEntry(request.name).catch((): void => undefined);
      return;
    }
    case "clear": {
      const dir: FileSystemDirectoryHandle = await folder(request.dir);
      const names: string[] = [];
      for await (const name of dir.keys()) if (!files.has(name)) names.push(name);
      for (const name of names) await dir.removeEntry(name).catch((): void => undefined);
    }
  }
}

self.onmessage = (event: MessageEvent<DiskRequest>): void => {
  const request: DiskRequest = event.data;
  queue = queue
    .then((): Promise<void> => handle(request))
    .catch(async (error: unknown): Promise<void> => {
      if (request.type === "clear") return;
      await closeFile(request.name).catch((): void => undefined);
      reply({ type: "failed", name: request.name, full: error instanceof DOMException && error.name === "QuotaExceededError" });
    });
};
