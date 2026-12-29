import { useEffect } from "react";

/** 놓는 칸 밖에 파일을 놓으면 브라우저가 그 파일을 열면서 페이지를 떠나 연결이 끊긴다. 그 기본 동작을 막는다. */
export function useBlockStrayDrop(): void {
  useEffect((): (() => void) => {
    const block = (e: DragEvent): void => {
      // 놓는 칸이 이미 처리했거나, 파일이 아니면(글 끌기) 그대로 둔다
      if (e.defaultPrevented || !e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", block);
    window.addEventListener("drop", block);
    return (): void => {
      window.removeEventListener("dragover", block);
      window.removeEventListener("drop", block);
    };
  }, []);
}
