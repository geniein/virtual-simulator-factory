# VSF Rust PLC · TR-01

외부 IDE에서 프로그램을 편집하고 PLCopen TC6 XML로 교환한다. Python이 XML 또는 ST를 오프라인에서 검증하고 스택 명령으로 변환한다. 스캔은 별도 Rust 프로세스에서 수행한다. Node.js는 센서와 설비를 모의하고 웹과 기존 TCP 통신을 제공한다. 물리 설비 제어에 쓰지 않는다.

## 실행

Rust stable 및 Cargo, Python 3.9 이상, Node.js 24를 준비한다. macOS 또는 Linux에서 저장소 루트 기준으로 실행한다. 기존 VSF 서버는 포트가 겹치므로 먼저 정지한다.

```sh
npm ci
npm run build
npm run plc
# 같은 로직을 ST로 실행하려면 위 서버를 종료하고 실행
npm run plc -- plc/examples/TR01.st
```

http://127.0.0.1:3100 에서 Virtual PLC → 공유 CPU 01을 선택해 입출력과 스캔 횟수를 확인합니다. 이 예제는 수동 I/O 시험용입니다. 생산 흐름은 Flow Editor에서 독립 PLC를 배포하고 MES에서 시작합니다.

## IDE 연계

[Beremiz](https://github.com/beremiz/beremiz)의 프로젝트 plc.xml 또는 [OpenPLC XML 내보내기](https://edge.autonomylogic.com/docs/openplc-editor/building-deploying/xml-export/)에서 생성한 파일을 사용한다. IDE 온라인 다운로드나 전용 프로젝트 파일은 지원하지 않는다. 내보낸 파일이 아래 부분집합인지 확인한다. 샘플 XML은 손으로 정의한 회로를 생성한 예제이며 IDE에서 왕복 검증하지 않았다.

1. [LD 예제](examples/TR01.xml) 또는 [ST 예제](examples/TR01.st)의 주소를 유지해 PROGRAM을 작성한다. 실행 순서는 ST 문장 순서 또는 LD XML의 코일 순서다.
2. 프로젝트의 PROGRAM 이름이 MAIN이면 `PLC_POU=MAIN npm run plc -- /path/to/plc.xml`로 실행한다. 기본 PROGRAM은 TR01이다. 소스 변경을 적용하려면 명령을 다시 실행한다.
3. XML은 한 PROGRAM의 interface에 주소가 있는 BOOL을 선언하고 body에 LD 또는 ST를 둔다. LD는 좌측 전원 레일, NO/NC 접점, 직렬·병렬, 일반·반전 코일을 지원한다. ST는 BOOL 대입, AND, OR, NOT, 괄호와 TRUE/FALSE를 지원한다. IF, CASE, 초기값, 전역 변수, 다중 작업은 지원하지 않는다. IDE 태스크 설정은 적용하지 않는다.

## I/O 계약

| 영역 | 비트 0부터 순서대로 |
|---|---|
| %IX0.0~6 | 차량 있음, 클램프 고정, 판독 OK, 체결 OK, 비전 OK, 다음 공정 준비, 운전 허용 |
| %QX0.0~4 | 클램프 유지, 판독 요청, 체결 요청, 비전 요청, 이송 허용 |
| %MX0.0 | 작업 활성 |

각 영역은 64비트다. Rust CPU는 한 번에 입력을 복사하고 문장 순서대로 Q와 M 이미지를 갱신한 뒤 스캔 종료 시 Q를 내보낸다.

## 독립 CPU 시험

```sh
python3 plc/test_compile.py
npm test
cargo test --manifest-path plc/Cargo.toml
python3 plc/compile.py plc/examples/TR01.xml -o plc/target/test.ir
printf 'IN 97\nSTEP\nIN 99\nSTEP\nIN 103\nSTEP\nSTOP\n' | cargo run --quiet --manifest-path plc/Cargo.toml -- plc/target/test.ir
```

한 줄씩 스캔 번호, 입력 비트마스크, 출력 비트마스크, 지연 횟수를 출력한다. 예제의 출력 마스크는 1, 3, 5, 0이다. STEP은 정지 중 한 스캔, RUN은 연속 실행, STOP은 메모리와 출력을 초기화한다. 연속 실행 시 입력 요청과 출력 변경 때만 출력한다.


## 타이머·카운터와 함수 블록

기존 TR01 예제는 유지한다. `npm run plc -- plc/examples/TR01-FB.st`로 [확장 예제](examples/TR01-FB.st)를 실행한다. 사용자 정의 ClampCheck가 클램프 확인 입력이 200ms 연속 유지된 경우에만 판독을 허용한다. 이송 허용 신호가 10번 상승하면 CTU가 %MX0.1을 켠다. 이 비트는 내부 상태이며 기본 웹 패널은 I/O만 표시한다. 웹 일시정지는 CPU STOP이 아니다.

| 종류 | 입력 | Q 출력 |
|---|---|---|
| TON | IN, PT | IN이 PT 동안 유지되면 ON |
| TOF | IN, PT | IN 하강 후 PT가 지나면 OFF |
| TP | IN, PT | 상승 시 PT 길이의 펄스, 동작 중 재트리거 무시 |
| CTU | CU, R, PV | 상승 에지마다 PV까지 증가, R 우선, CV ≥ PV |
| CTD | CD, LD, PV | LD가 PV를 로드, 상승 에지마다 0까지 감소, CV = 0 |
| R_TRIG / F_TRIG | CLK | 상승 / 하강 시 한 스캔만 ON |

- PT는 T#200ms, TIME#2s, T#1m 같은 단일 단위 상수다. PV는 부호 없는 정수 상수다. 둘 다 내부 u32 범위로 제한한다. Q는 BOOL이며 ET(ms)와 CV는 Rust의 Cpu::value(호출 순서 기준 0부터)로 조회한다. ST 수치식과 ET/CV 핀 배선은 아직 지원하지 않는다.
- 표준 FB는 ST 및 PLCopen LD에서 지원한다. LD는 이름이 있는 블록에 입력 핀 전체를 연결하고 PT/PV는 inVariable 상수로 제공한다. 출력은 Q만 지원한다. [Batch.xml](examples/Batch.xml)과 [Batch.st](examples/Batch.st)는 같은 30ms 감지 신호를 두 번 계수하는 독립 시험 프로그램이다.
- 사용자 정의 FB는 ST 본문으로 작성하며 입력·출력·내부 BOOL과 내부 표준 FB를 지원한다. 같은 파일의 FUNCTION_BLOCK 또는 PLCopen XML의 functionBlock POU를 사용한다. 각 인스턴스는 한 스캔에 한 번만 호출하고 호출 뒤에 출력을 읽는다. 재귀와 사용자 FB 안의 사용자 FB는 지원하지 않는다. 최대 표준 FB 64개, 인스턴스 전용 BOOL 합계 256개다.
- RUN은 단조 시계의 경과 시간을 누적한다. STEP은 호출마다 10ms를 사용한다. 입력이 바뀐 첫 스캔은 0ms부터 센다. STOP은 타이머, 카운터, 에지 이력을 모두 지운다. CPU의 짧은 펄스는 설비 갱신 사이에 끝날 수 있으므로 설비 명령은 피드백이 올 때까지 유지한다.
- `npm run test:plc`는 변환기, 공정 모형, Rust 단위·통합 테스트를 순서대로 실행한다. Python 참조 시험은 변환된 Batch 예제의 시퀀스를 대조한다. Rust 통합 시험은 실제 CPU로 양 언어의 출력과 독립 실행 파일의 RUN/STEP/STOP 동작을 검사한다.

### 산업용 통신 서버
루트에서 `sh plc/standalone.sh`를 실행하면 램프 예제와 네 종류의 TCP 서버가 기동합니다. 각 서버는 127.x.x.x 주소에만 바인딩할 수 있습니다. 여러 프로토콜을 함께 사용할 때는 서로 다른 포트를 사용합니다.

```sh
cargo build --release --manifest-path plc/Cargo.toml --bin vsf-plc
python3 plc/compile.py plc/examples/Standalone.st -o plc/target/standalone.ir
plc/target/release/vsf-plc plc/target/standalone.ir --standalone \
  --serve mc 127.0.0.1 5000 100 \
  --serve s7 127.0.0.1 1102 1 \
  --serve cip 127.0.0.1 44818 - \
  --serve modbus 127.0.0.1 1502 10000
```

각 `--serve`의 마지막 인수는 D 시작 번호, DB 번호, CIP 접두어(없으면 -), Modbus 기준 주소입니다. `--standalone` 대신 4600 등 고정 제어 포트를 주면 백엔드용 제어 연결도 받습니다. 이 경우 명령행으로 연 산업용 포트는 제어 클라이언트가 연결을 종료해도 유지됩니다. 0번 제어 포트는 부모 프로세스가 수명을 관리하는 용도입니다.

관리 연결에서 OPEN과 CLOSE는 해당 연결에 종속된 리스너를 관리합니다. SCAN은 I0~15를 갱신하고 I16~63과 데이터는 보존합니다. PATCH는 전체 필드 경계에 맞춘 변경분을 씁니다. WATCHDATA는 스캔 결과와 함께 Rust 데이터 메모리를 반환합니다. FRAME은 파이프 검증에만 쓰입니다.
