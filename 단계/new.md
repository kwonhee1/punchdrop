# 브라우저 전용 P2P 터널

## 목표

외부 client가 UDP P2P(홀 펀칭)로 server의 `localhost:8080` 서비스를 이용한다. server에 프로그램은 실행하지 않고, 양쪽 모두 웹 브라우저만 쓴다.

## 전체 구조

```
[client 브라우저]                                           [server 브라우저]
웹페이지(원본 서비스 화면)                                    host.html 탭
   │ 요청                                                     (localhost:8080에서 제공)
   ▼                                                              │
Service Worker (가로채기)                                         │ fetch / WebSocket
   │ BroadcastChannel                                             ▼
tunnel.html 탭 ══ WebRTC DataChannel: UDP[DTLS[SCTP[JSON]]] ══▶ localhost:8080
```

| 구성 | 위치 | 역할 |
|---|---|---|
| `tunnel.html` + `sw.js` | 정적 호스팅 (터널 전용 출처) | client 진입점, SW가 모든 요청을 가로채 DataChannel로 전달 |
| `host.html` | 8080 서비스의 정적 폴더 | server 브라우저 탭, 받은 요청을 fetch로 8080에 전달 |
| 시그널링 | 외부 WebSocket 서버 또는 SDP 복사·붙여넣기 | 처음 연결용, 데이터는 P2P 직접 |

## 설계 결정

1. **UDP는 WebRTC DataChannel로.** 브라우저는 raw UDP를 못 쓰고, ICE가 홀 펀칭을 해준다. 직접 만든 UDP 소켓 홀 펀칭과는 호환되지 않으므로 양쪽 다 WebRTC로 맞춘다.
2. **메시지는 JSON.** server 브라우저의 출구가 `fetch()`라서 raw HTTP를 보내도 어차피 파싱해야 한다.
   - 요청: `{id, method, path, headers, body}`
   - 응답: `{id, status, headers, body, encoding}`
   - 바이너리는 base64, 큰 응답은 청크로 나눈다.
3. **client는 SW로 가로챈다.** 원본 페이지 코드를 수정하지 않고 HTML, CSS, JS, 이미지, API 호출을 전부 터널로 보낸다. view(iframe)가 필요하면 SW 위에 iframe을 겹친다. 직접 요청을 처리하는 방식은 구멍이 많아서 쓰지 않는다.
4. **host.html은 8080과 같은 출처에 둔다.** CORS 설정 없이 응답을 읽기 위해서다. 다른 출처에 두면 8080 서비스 코드에 CORS 헤더를 추가해야 한다.

## 가능한 것

- HTTP(S) API 서버
- 일반 웹사이트 (페이지, 리소스, 페이지 안의 API 호출)
- WebSocket 서비스 (server 탭이 `new WebSocket()`으로 중계하도록 확장 시)

## 불가능한 것

- **SSH, DB 등 raw TCP 서비스**: 브라우저에 TCP 출구가 없음 (예외: Chrome IWA의 Direct Sockets, 또는 server에 웹 터미널 서비스가 이미 있는 경우)
- **`localhost:포트`로 요청을 받는 것**: 브라우저는 포트를 listen할 수 없음
- **종단 간 TLS**: server 탭이 TLS 바이트를 그대로 넘길 수 없음 (DataChannel의 DTLS로 인터넷 구간은 암호화됨)

## 감수해야 할 제약

| 항목 | 내용 |
|---|---|
| 쿠키 | `Set-Cookie`가 client에 전달되지 않고 host 탭에 저장되어, client 여러 명이 같은 로그인 세션을 공유한다. 토큰 기반 인증이 맞다. |
| 탭 유지 | client의 tunnel 탭, server의 host 탭이 닫히거나 백그라운드에서 정지되면 끊긴다. |
| 스트리밍 | 기본 구조는 응답을 다 모아서 전달한다. SSE, 대용량 다운로드는 SW에서 `ReadableStream`으로 바꿔야 한다. |
| 절대 주소 | 페이지 안에 `http://localhost:8080`이 하드코딩되어 있으면 실패한다. |
| NAT | 양쪽이 Symmetric NAT면 TURN 서버가 필요하고, 데이터가 TURN을 경유한다. |
| 메시지 크기 | DataChannel 메시지 상한(보통 256KB 안팎)이 있어 청크 분할이 필요하다. |

## 구현 순서 제안

1. 두 브라우저 간 DataChannel 연결 (SDP 복사·붙여넣기로 시작)
2. `host.html`: JSON 요청 → fetch → JSON 응답
3. `tunnel.html` + `sw.js`: 가로채기 → BroadcastChannel → DataChannel → Response 변환
4. 청크 분할, base64 바이너리 처리
5. 필요 시 WebSocket 중계, 스트리밍, 시그널링 서버 자동화

## 서비스화

1. 개발 서버 미리보기  
    cors 추가 or public에 host.html 추가 or 크롬 확장자 3중 한개 필요
2. 파일 공유 / 폴더 공유
    가능함, 현 진행중
3. 듀얼 모니터 (+ HDMI 더미 플러그)
    있으면 난 쓸 듯 ㅋㅋ
4. 크롬 확장자
    
