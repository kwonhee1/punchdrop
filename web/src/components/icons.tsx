import type { JSX } from "react";

export function Logo(): JSX.Element {
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
      <circle cx="14" cy="14" r="11.5" fill="none" stroke="var(--punch)" strokeWidth="3" />
      <path d="M14 7.5c2.6 3.3 4.2 5.6 4.2 7.7a4.2 4.2 0 0 1-8.4 0c0-2.1 1.6-4.4 4.2-7.7z" fill="var(--punch)" />
    </svg>
  );
}

/** @param device deviceLabel()의 값 (예: "iOS · Safari") */
export function DeviceIcon({ device }: { device: string }): JSX.Element {
  return (
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      {/^(iOS|Android)/.test(device) ? (
        <>
          <rect x="7" y="2.5" width="10" height="19" rx="2.2" />
          <path d="M11 18.5h2" strokeLinecap="round" />
        </>
      ) : (
        <>
          <rect x="4" y="5" width="16" height="11" rx="1.5" />
          <path d="M2 19h20" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

export function UploadIcon(): JSX.Element {
  return (
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15" />
    </svg>
  );
}
