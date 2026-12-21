# VSF 의장 공장 시뮬레이터

## 수동 입력 없이 Node-RED로 수집하기

기존 VSF 서버를 종료하고 npm run demo:tcp를 실행한다. PostgreSQL에 저장하려면 npm start -- --tcp를 사용한다. 파일 데모는 네트워크를 사용하지 않는다.

- 기존 node-red/tcp.json은 TR-01(4545), 바코드(9101), 비전(9102)을 그대로 수신한다. Inject는 추가 시험용이다. node-red/modbus.json은 1502에서 1초마다 15공정 상태를 읽는다.
- 전체 체결 이력이 필요하면 node-red/stations.json을 추가로 가져오거나 npm run nodered:stations를 실행한다. 기존 TR-01을 제외한 14개 자동 구독이 추가된다. TR-02~05는 4546~4549, CH-01~05는 4550~4554, FN-01~05는 4555~4559다. 추가 탭의 msg.station이 공정 ID다. 새 포트까지 모두 사용 가능해야 --tcp 서버가 시작된다.
- 웹에서 모드를 바꿀 수 있다. 재시작 시 SIM_MODE(기본 auto)를 다시 적용한다. 예를 들어 SIM_MODE=production CYCLE_MS=2000 npm run demo:tcp 로 2초 주기를 지정한다. CYCLE_MS 범위는 500~60000ms이며 기본 3000ms다.

| 모드 | 자동 동작 |
|---|---|
| 자동 auto | TR-01에 차량이 있으면 매 주기 같은 VIN으로 모의 바코드와 비전 결과를 발행한다. 정체 중에는 동일 VIN이 반복될 수 있다. 비전 결과는 이송에 영향을 주지 않는다. |
| 생산 production | TR-01 진입 시 한 번 스캔한다. 체결 성공 후 다음 주기에 비전 검사하고 NG면 같은 차량을 재검사한다. 모의 비전 OK를 송신하면 이송을 허용한다. 외부 수신 확인을 기다리지는 않는다. 두 장비 모두 mock이어야 한다. 다른 모드로 전환하면 대기 중인 비전 조건은 해제된다. |
| 수동 manual | 타이머를 멈추고 웹의 1회 진행으로 공정 스캔을 한 번 실행한다. 바코드와 비전은 별도 요청으로 발생한다. |

자동·생산 모드의 비전 점수는 95% 확률로 90~100점, 나머지는 60~89.99점이다. 90점 이상이면 OK다. VIN은 추적을 위해 순차 발급한다. 체결 데이터는 실제 작업 또는 재시도 시에만 발생한다. 후공정은 차량이 도착해야 수집을 시작한다. 연결 이전 이벤트는 TCP로 재전송되지 않으며 Node-RED Debug 자체는 영구 저장소가 아니다.


바로 보려면 index.html을 브라우저로 연다. 파일 모드는 메모리에서만 실행하며 15주기를 미리 진행한다. 공정 카드를 클릭하면 이력이 필터링되고 다시 클릭하면 전체가 표시된다. 카드의 토크와 판정은 해당 설비의 마지막 결과다.

## 로컬 실행

Node.js 24와 Docker Compose를 기준으로 한다. 프로젝트 폴더에서 실행한다.

```sh
npm install
npm run build
docker compose up -d --wait db
npm start
```

http://127.0.0.1:3100 에서 확인한다. PostgreSQL 없이 TCP 모의 서버만 시험하려면 Docker 실행과 npm start 대신 npm run demo를 사용한다. 서비스 종료는 Ctrl+C, DB 중지는 docker compose stop db로 한다.

- DATABASE_URL 기본값은 postgres://vsf:vsf@127.0.0.1:5433/vsf 이며 로컬 개발 전용이다. 시작 시 tightening_results 테이블을 생성한다. DB 오류 시 메모리로 자동 전환하지 않는다.
- 기본 모드는 15개 TCP 모의 서버와 각각의 수집기를 같은 프로세스에서 실행한다. 모의 서버의 첫 결과는 연결 후 약 3초 뒤 발생한다. 일시정지는 새 작업과 이송을 멈춘다. 진행 중인 수신은 마무리한다.
- 재시작하면 가상 차량과 생산 카운터는 초기화되고 저장한 최근 200건은 복원된다. 매 실행마다 모의 차량 번호는 다시 시작한다. 공정 개수와 순서는 factory.js의 lines에서 수정하고 재빌드한다.
- 웹은 React와 SSE를 사용한다. GET /api/state는 현재 스냅샷, GET /events는 변경 시 갱신되는 스트림이다. 인증 없는 로컬 테스트 전용이다.

## 실장비 수신

예시의 호스트와 포트를 컨트롤러 설정에 맞춰 교체한다.

```sh
TOOL_HOST=192.0.2.10 TOOL_PORT=4545 TOOL_STATION=TR-01 npm start
```

실장비 모드에서는 모의 설비와 차량 이송이 중지된다. 하나의 컨트롤러에서 MID 0061 Rev 1 고정 길이 ASCII 전문을 수신한다. 공구 제어 명령은 보내지 않는다. 장비별 리비전, keep-alive 주기, ACK 제한 시간과 토크 단위를 실제 샘플로 검증해야 한다. 재접속 후 재구독하며 단절 중 누락된 이력의 자동 복구는 지원하지 않는다.

## 검증

npm test로 전문 파싱, 세션 응답 순서, 가상 공정 이송, React 렌더링을 확인한다. 서버를 실행한 뒤 아래 명령으로 실제 저장 결과를 확인할 수 있다.

```sh
docker compose exec db psql -U vsf -d vsf -c 'SELECT seq, source, result FROM tightening_results ORDER BY seq DESC LIMIT 5'
```

## KEYENCE 설비 통신 테스트

index.html 파일에서 두 카드의 ‘모의 전송’을 누르면 브라우저 내부에서 예시를 생성한다. npm run demo 또는 npm start로 실행하면 각 모의 장비는 루프백 TCP 서버로 동작한다. 자동 모드는 TR-01의 차량 번호로 매 주기 전송한다. 별도의 수동 버튼은 독립 번호를 사용하고 비전 수동 요청은 네 번째마다 NG를 만든다. 모의 전송은 공정 일시정지와 독립적이다. 장비별 최근 10건을 화면에 표시하고 PostgreSQL 사용 시 device_results에 저장한다. 수동 요청은 가상 차량 이송에 영향을 주지 않는다.

### 실장비 설정 예시

아래 IP와 포트는 설명용이다. HR 쪽 장비가 접속을 시작하고 VS 쪽 장비가 접속을 기다린다고 가정했다. HR_HOST는 시뮬레이터 PC에 할당된 장비망 IP, VS_HOST는 카메라 IP로 교체한다. HR 장비에서 목적지를 PC의 HR_HOST와 HR_PORT로 지정한다.

```sh
HR_ROLE=server HR_HOST=192.168.10.10 HR_PORT=9101 HR_EOL=CR \
VS_ROLE=client VS_HOST=192.168.10.22 VS_PORT=8500 VS_EOL=CRLF \
VS_RESULT_INDEX=0 npm start
```

- HR과 VS는 독립적으로 설정한다. 한 장비만 테스트하려면 다른 장비의 변수를 생략한다. 기본값 mock은 실장비에 접속하지 않는다. TOOL_HOST는 기존 체결기 전용이다.
- ROLE은 시뮬레이터 기준이다. client는 장비에 접속하고 단절 시 3초 후 재접속한다. server는 지정한 로컬 주소에 바인딩해 한 번에 한 연결을 받는다. 장비망에서 해당 장비 IP만 허용하도록 방화벽을 설정한다.
- EOL은 CR(기본), LF, CRLF 중 실제 출력 설정과 일치시킨다. ASCII 또는 UTF-8 텍스트를 한 건당 최대 4096바이트까지 받는다. 구분자가 없으면 화면에 반영되지 않는다.
- 스캐너는 한 줄을 바코드로 보존한다. 카메라 예시 형식은 OK,VSF000001,98.5 이다. 쉼표로 나눈 필드에서 VS_RESULT_INDEX(0부터 시작)의 OK, NG, NOK만 판정한다. 나머지는 판정 미확인으로 표시하고 원문을 보존한다. 이미지, 바이너리, 수치 판정 변환은 지원하지 않는다.
- 장비에서 스캔 또는 검사 후 결과를 자동 송신하도록 구성한다. 트리거, 명령 응답, ACK를 요구하는 구성은 추가 구현이 필요하다. 연결됨은 TCP 세션 상태만 뜻한다. 실장비에서 스캔하거나 검사를 수행하고 화면의 원문과 장비 측 출력값을 대조한다.

### 공개 자료 및 확인 사항

- [HR-X100WB 본체](https://www.keyence.com/products/barcode/handheld-scanners/hr-x/models/hr-x100wb/)와 [HR-X 시리즈 네트워크 장치](https://www.keyence.com/products/barcode/handheld-scanners/hr-x/specs/)에서 실제 수신기와 LAN 어댑터 구성을 확인한다. TCP/IP 지원 여부만으로 임의 TCP 텍스트 출력 지원을 보장할 수 없다.
- [VS 공식 모델 목록](https://www.keyence.com/products/vision/vision-sys/vs/specs/)에서 VS-L320CX는 확인되나 VS-L32CX는 확인되지 않았다. 화면은 요청한 명칭을 유지했다. [VS 통신 가이드](https://www.keyence.com/support/user/vision/vs/communication/)와 [MachMotion 연동 사례](https://support.machmotion.com/books/accessories/page/mach-vision-system/revisions/20678)를 참고했다. 사례의 TCP 출력 설정은 특정 프로젝트의 구성이다. 위 예시는 제조사 고정 전문이나 기본 포트 규격이 아니다.

## Node-RED 1880 연동

같은 PC에서 실행하는 Node-RED와 VSF 기준이다. 파일 데모에는 HTTP 서버가 없으므로 터미널에서 npm run demo 또는 DB를 준비하고 npm start를 실행한다. 이전에 서버가 실행 중이었다면 새 코드로 다시 시작한다.

1. 다른 터미널에서 npm run nodered:deploy를 실행한다. 기본 주소는 http://127.0.0.1:1880 이다. 관리 API 주소는 NODE_RED_URL, 인증은 NODE_RED_TOKEN 환경변수로 지정할 수 있다. 기존 탭 이름을 확인한 후 [POST /flow](https://nodered.org/docs/api/admin/methods/post/flow/)로 새 탭만 추가한다. 같은 이름의 탭이 있으면 변경하지 않는다.
2. 직접 설치할 때는 Node-RED 메뉴에서 가져오기 → 파일 선택 → node-red/vsf.json → 가져오기 → 배포를 선택한다. 두 설치 방법 중 하나만 사용한다. 기본 노드만 사용한다.
3. ‘VSF · 의장 설비 테스트’ 탭과 Debug 사이드바를 열고 ‘바코드 스캔’, ‘비전 검사’를 누른다. HTTP 204가 표시되고 결과는 별도 메시지로 도착한다. http://127.0.0.1:3100 의 최근 수신 원문과 대조한다.
4. ‘TR-01 다음 NOK’를 누르면 HTTP 202로 예약된다. 다음 TR-01 체결 시 MID 0061 결과의 payload.ok가 false, torque가 12인지 확인한다. 다음 OK는 25 N·m다. 일시정지, 미연결, 예약 중 또는 실장비 모드에서는 체결 테스트 요청이 409로 거절된다. HR과 VS 역시 해당 장비가 mock일 때만 모의 요청을 처리한다.

VSF가 TCP 통신과 ACK를 담당하고 Node-RED는 HTTP로 결과를 구독한다. 별도 TCP 연결이나 장비 제어 명령을 생성하지 않는다. 실장비 수신 결과도 전달되므로 Debug에 차량 번호와 원문이 노출될 수 있다.

| msg.topic | msg.payload 주요 필드 |
|---|---|
| vsf/open-protocol | station, vin, mid, ok, torque, angle, raw |
| vsf/barcode | model, value, raw, at |
| vsf/vision | model, value, raw, at |

설비별 분기 노드의 출력 1~3에 후속 노드를 연결한다. msg.mode는 mock 또는 live다. GET /api/feed는 최초 최신 20건, 이후 cursor를 붙여 1초마다 최대 100건을 읽는다. 서버 메모리에 최근 1000건을 유지하며 서버 재시작과 버퍼 초과는 네 번째 출력으로 알린다. 플로우 컨텍스트 초기화 시 최근 결과가 다시 전달될 수 있다.

시뮬레이터의 포트를 변경했다면 Node-RED 프로세스 환경변수 VSF_URL에 전체 주소를 지정한다. 서버는 루프백 전용이므로 별도 컨테이너에서 실행하는 Node-RED는 호스트 루프백에 접근 가능한 네트워크 구성이 필요하다. 플로우 소스를 수정하면 node node-red/flow.js로 JSON을 재생성한다.

## Node-RED 패키지로 Open Protocol과 TCP 직접 시험하기

먼저 Node-RED 팔레트 관리에서 node-red-contrib-open-protocol 1.0.3을 설치한다. 기존 TCP 예제 탭이 있다면 비활성화한다. 체결기는 [node-red-contrib-open-protocol](https://flows.nodered.org/node/node-red-contrib-open-protocol)의 op config와 op node로 연결한다. 바코드와 비전은 기본 TCP 노드를 사용한다.

기존 서버를 종료하고 같은 컴퓨터에서 아래 명령을 각각 다른 터미널에서 실행한다.

```sh
npm run demo:tcp
npm run nodered:tcp
```

첫 명령은 메모리 모드다. PostgreSQL을 사용하려면 첫 명령 대신 npm start -- --tcp 를 사용한다. 두 번째 명령은 1880의 관리 API로 새 탭을 설치할 때만 사용한다. 파일로 설치하려면 두 번째 명령 대신 Node-RED 편집기에서 node-red/tcp.json을 가져와 배포한다. 이전 HTTP 예제 탭이 있다면 테스트 중 중복 출력을 피하도록 비활성화한다.

‘VSF · Open Protocol + TCP’ 탭에서 TR-01은 61 - lastTightening, Revision 1, 자동 구독으로 설정했다. 첫 출력은 구독 응답과 오류, 두 번째 출력은 MID 0061이다. msg.payload.numberVIN.trim(), torque, angle, tighteningStatus를 확인한다. 원문은 msg._rawData에 있다.

바코드와 비전은 Node-RED의 tcp in 노드가 클라이언트로 접속하고 status 노드가 전달한 세션 ID로 tcp out 노드가 같은 연결에 응답한다. [Node-RED TCP 노드 구현](https://github.com/node-red/node-red/blob/master/packages/node_modules/%40node-red/nodes/core/network/31-tcpin.js)처럼 연결 상태에 _session을 제공하는 버전이 필요하다.

| 루프백 포트 | Node-RED 동작 | Debug에서 확인 |
|---|---|---|
| 4545 | 연결 직후 MID 0001 → 0002 수신 → 0060 구독 → 0005 수신 → 0061마다 0062 응답 | TR-01 자동 체결의 vin, torque, angle, ok, raw |
| 9101 | 바코드 스캔 Inject로 SCAN + CR 송신 | value와 raw |
| 9102 | 비전 검사 Inject로 TRG + CR 송신 | OK 또는 NG와 원문 |

체결은 Rev 1, 길이 헤더와 NUL 종단을 사용한다. Keep Alive는 8초마다 MID 9999를 보낸다. 30초간 수신이 없거나 이전 ACK 없이 새 결과가 발생하면 해당 외부 세션을 끊는다. 재접속 시 다시 구독하며 끊긴 구간을 재전송하지 않는다. TR-01 판정은 시뮬레이터가 생성하며 TCP에서 임의 판정을 강제하지 않는다.

SCAN과 TRG는 이 시뮬레이터에서 사용하는 테스트 문자열이다. 실제 KEYENCE 명령 호환을 가정하지 않는다. 웹 모의 전송과 TCP 요청의 결과는 같은 가상 장비에서 생성되며 연결된 모든 테스트 클라이언트에 전달된다. 설비 포트는 --tcp 모의 실행에서만 127.0.0.1에 바인딩한다. 실장비 설정과 함께 사용하지 않는다. 기존 수동 MID 예제는 node-red/tcp-basic.json에 보관한다. node node-red/tcp-basic.js 후 node node-red/tcp-flow.js로 예제를 재생성한다.

npm run check:op는 실제 패키지 코드를 메모리 소켓으로 연결해 0001, 0060, 0062 및 체결값을 검증한다. 기본 패키지 경로는 ~/.node-red/node_modules이며 사용자 디렉터리가 다르면 NODE_RED_HOME을 지정한다.

## Node-RED Modbus TCP 예제

1. Node-RED 팔레트 관리에서 [node-red-contrib-modbus](https://flows.nodered.org/node/node-red-contrib-modbus)를 설치한다. 예제는 5.62.1에 포함된 읽기·쓰기 플로우 설정을 기준으로 작성했다.
2. 기존 서버를 종료하고 npm run demo:tcp 또는 PostgreSQL 사용 시 npm start -- --tcp 로 실행한다. 가상 PLC는 127.0.0.1:1502, Unit ID 1로 대기한다. Node-RED와 VSF가 같은 호스트 네트워크를 사용해야 한다.
3. npm run nodered:modbus 를 실행하거나 node-red/modbus.json을 직접 가져와 배포한다. ‘VSF · Modbus TCP’ 탭은 기존 Open Protocol 및 TCP 탭과 동시에 사용할 수 있다. 장비 통신은 Modbus TCP로 수행한다.
4. Debug에서 15공정 상태를 확인한다. ‘TR-01 다음 NOK’를 누르면 다음 체결 시 TR-01의 last.result가 NOK로 바뀌고 이후 재작업이 진행된다. 기존 TCP 탭에서 같은 MID 0061을 대조할 수 있다. 바코드와 비전 버튼은 기존 TCP 탭 또는 웹의 설비 이력에서 확인한다.

### FC03 Holding Register 읽기

주소는 0부터 시작한다. 1초마다 주소 0부터 90워드를 읽는다. 순서는 TR-01~05, CH-01~05, FN-01~05이며 각 공정은 6워드를 차지한다. 예를 들어 CH-01 시작 주소는 30, FN-01은 60이다.

| 공정 시작 주소 기준 | 의미 |
|---|---|
| +0 | 체결기 연결 1 / 단절 0 |
| +1 | 차량 있음 1 / 없음 0 |
| +2 | 작업 완료 1 / 미완료 0 |
| +3 | 최근 체결 결과 없음 0 / OK 1 / NOK 2 |
| +4 | 최근 토크 × 100 (2532는 25.32 N·m) |
| +5 | 최근 각도 (°) |

최근 값은 차량 배출 후에도 유지된다. 공정 구성을 변경하면 node node-red/modbus-flow.js로 JSON을 재생성한다. 단일 FC03 요청은 125워드까지 지원한다.

### FC06 단일 레지스터 쓰기

주소 100은 모의 명령 전용이다. 1은 다음 TR-01 OK, 2는 다음 TR-01 NOK, 3은 바코드 스캔, 4는 비전 검사다. 쓰기 응답은 요청 접수를 의미한다. 체결 대기 명령이 이미 있거나 공정이 일시정지 또는 단절 상태이면 체결 명령에 예외 06을 반환한다. 이 예제는 실장비 제어를 지원하지 않는다.
