# 변경 기록

## [2026.1226.1]

- 호환성 CI에서 여덟 Pi 패키지의 exact `1.12.0` 그래프를 검사합니다. Pi `1.5.1` 잠금 기준과 런타임 동작은 유지합니다.

## [2026.1223.6]

- `/subagents` 선택기와 실행 트리, 화면 미리보기에 Pi 테마 테두리와 여백을 적용합니다. Pi 기본 선택 목록과 키 안내를 사용하고 창 크기가 바뀌어도 선택한 항목을 유지합니다.

## [2026.1223.5]

- `/subagents`에서 호출별로 작업을 묶고 `/subagents tree`로 하위 작업과 상태를 확인합니다. 그룹 취소, 추가 지시, 보관한 결과 조회를 한 선택기에서 제공합니다.
- Herdr Core에서 직계 자식의 탭을 기본 5개까지 요청하고 나머지와 중첩 작업은 worker로 배치합니다. `Open screen`에서 하위 작업 화면을 Pi 안의 읽기 전용 팝업으로 확인할 수 있습니다 (`r` 갱신, Esc 닫기).
- 직계 자식의 명시적 차단 보고를 기존 Presence V2로 표시합니다. 작업 본문과 화면은 발행하지 않습니다.

## [2026.1223.4]

- Herdr Core에서 워크스페이스가 지정된 부모의 자식 작업을 `Scout`, `Scout #2` 등 개별 탭으로 표시합니다. 부모의 포커스는 바꾸지 않습니다.
- 백그라운드 취소 요청과 완료를 구분하고, 실패한 작업의 요약과 보관된 상세 결과를 부모 Pi에서 확인할 수 있도록 개선합니다.

## [2026.1223.3]

- Linux에서 사용자 전용 `0700` 디렉터리 안의 Herdr Core `0750` 소켓을 인식해 자식 터미널 대신 inline으로 실행되던 문제를 수정합니다. 그룹·기타 쓰기가 가능한 소켓은 계속 거부합니다.

## [2026.1223.2]

- 호환성 CI에서 여덟 Pi 패키지의 exact `1.11.0` 그래프를 검사합니다. Pi `1.5.1` 잠금 기준은 유지합니다.
- 접힌 카드의 내용·스타일과 너비가 그대로면 렌더링한 행을 재사용합니다. 펼침과 테마 전환 동작은 유지합니다.

## [2026.1223.1]

- Herdr Core 전용 터미널에서 일반·백그라운드 위임을 지원합니다.
- Herdr Core와 기존 소비자를 구분하도록 `@pi/presence`를 `v2-20261223-1`로 맞춥니다. 같은 Pi에서 사용하는 Presence 확장을 함께 업데이트하고 Pi를 완전히 재시작하세요.

## [2026.1212.1]

- 호환성 CI에서 여덟 Pi 패키지의 exact `1.10.0` 그래프를 검사합니다. Pi `1.5.1` 잠금 기준과 런타임 동작은 유지합니다.

## [2026.1205.1]

- 호환성 CI에서 여덟 Pi 패키지의 exact `1.8.0` 그래프를 검사합니다. Pi `1.5.1` 잠금 기준과 런타임 동작은 유지합니다.

## [2026.1129.1]

- 호환성 CI에서 여덟 Pi 패키지의 exact `1.7.0` 그래프를 검사합니다. Pi `1.5.1` 잠금 기준과 런타임 동작은 유지합니다.

## [2026.1121.1]

- 패키지 버전을 날짜 기반 SemVer `2026.1121.1`로 지정했다. 대응하는 GitHub release tag는 `v20261121-1`로 예정한다.
- Pi 개발 의존성과 lockfile baseline은 exact `1.5.1`로 맞추고, 네 compatibility CI stage는 여덟 Pi 패키지의 exact `1.6.0` graph를 임시 manifest로 설치한다. peer 범위·`typebox`·shared `@pi/presence` pin은 유지한다.
- 카드 renderer의 반환 타입을 Pi의 readonly render 계약과 맞췄다. 클릭 회귀는 viewport를 동기적으로 다시 그려 변경된 카드 상태를 검사한다.

## [2026.1104.2]

- 패키지 버전을 하이픈 없는 날짜 기반 SemVer `2026.1104.2`로 정규화했다. 대응하는 GitHub release tag는 `v20261104-2`로 예정하며, 기존 `2.1.0` 변경 이력은 보존한다.
- 이번 변경은 배포 메타데이터에 한정하며 runtime 동작·Pi host 개발 의존성·shared `@pi/presence` pin은 바꾸지 않는다.

## [2.1.0]

- 펼침 안내는 Pi host가 renderer context/options로 주입한 `keyText`·`keyHint`를 우선 사용한다. 빈 키는 미지정으로 처리하고, helper가 없는 구형 host에서만 기존 fallback을 사용한다.
- provider가 보고한 비용 합계의 `cost.totalFromProvider`를 foreground 회계에 보존한다. 모든 기여가 provider 보고일 때만 true이며, 추정·구형 비용이 섞이면 false이다.
- `Type` schema import를 `typebox`로 통일해 Pi loader뿐 아니라 SDK·Bun·타입 검사에서도 사용할 수 있게 하고, 배포 파일에 이 변경 기록을 포함한다.

- 전체 화면에서 호출·결과·보고·widget 카드의 제목뿐 아니라 본문과 카드 내 생략/안내 행을 왼쪽 클릭해 펼치거나 접도록 통일했다. 짧은 결과의 전체/짧은 job ID 전환, `Ctrl+O` 전역 펼침, native drag·wheel·OSC 8 링크 우선순위와 widget의 4카드/14행 상한은 유지한다. 세 passive expander는 multi-click을 거부하여 custom 메시지·widget·독립 카드의 본문 단어 시작점(한 글자 포함) 선택을 유지한다. Pi 1.4 native 도구 셸의 fallback은 여전히 선택을 지우거나 도구를 펼칠 수 있으며, 이전 제목 전용 처리에도 있던 host 제약은 수정하지 않는다.
- 호출·결과 카드와 보고·widget의 말줄임표(`…`)가 앞선 글자의 색상·장식을 유지하고, 뒤쪽 여백에서 Pi 소유 배경색이 끊기지 않도록 공통 UI 잘림 처리를 보정했다. 셸·padding·클릭/펼침과 실행 상태·원본 결과는 바꾸지 않는다.
- Pi 개발 의존성·lockfile의 `pi-schema` 포함 8개 Pi 패키지·8개 CI stage graph를 exact `1.5.0`으로 동기화했다. peer 범위·shared `@pi/presence` pin·managed 복원/override guard와 실행 동시성 정책은 유지한다.
- 실제 설치 host의 offline 회귀로 resume/tree의 신규·지연 등록 extension 도구 활성화와 명시 제거·allowlist·no-tools 우선, codemode 기본 두 worker의 FIFO 대기·기한 만료·취소를 검증한다. provider/auth·실제 terminal/multiplexer와 중첩 dialog smoke는 실행 범위가 아니다.
- reaper benchmark의 TEST-only 임시 fixture 준비에서 run마다 반복하던 production 초기화·동기화를 줄였다. 같은 로컬 256개 directory 준비는 약 6.23초에서 0.13초로 줄었으며, 실제 10,000-directory 분류·100,000-node graph·기존 assertion/timeout과 production durability는 유지한다. production 성능 개선을 주장하지 않는다.

- Codemode에서 여러 subagent 결과를 집계·선별하는 짧은 모델 지침과 사용 예시를 보강했다. 중요한 발견·agent 식별·실패·상태·clipping/누락 표시를 보존하고, 의미적 요약은 child에게 요청한다. 도구 schema·노출·기본 도구 선택과 background 전달 정책은 바꾸지 않는다.
- Herdr protocol `22`의 호환성 설명을 `v0.9.5`까지 갱신했다. 설치된 `v0.9.3`–`v0.9.5`의 전체 bundled API schema가 동일하며 기존 protocol 허용 목록·호출 계약은 바꾸지 않는다. 실제 `v0.9.5` 서버에서의 interactive 동작 통과를 주장하지 않는다.

## v20261016-1

- Pi 개발 의존성·lockfile·현재 CI graph를 exact `1.3.0`으로 갱신했다. peer 범위와 shared `@pi/presence` Git pin은 유지한다.
- fork/resume의 active tools 복원을 실제 설치 host의 오프라인 회귀로 검증한다. 역할의 명시 allowlist는 그대로 우선하고, 목록 생략 시 system delta·compaction checkpoint를 복원하며 `+/-`는 복원 결과 위에 적용한다. managed의 exact-selection 제한은 유지한다.
- managed의 stable Pi `>=1.3.0` fork에서 도구 선택을 생략하면 복원 목록을 확정할 수 없으므로 알려진 부모 built-in override를 launch 전에 보수적으로 거부한다. 실제 복원 목록에 없어도 거부될 수 있으며, 명시 allowlist·`--no-tools`·spawn 검사는 유지한다.
- Pi 1.3의 process-wide codemode worker 상한에 맞춰 오프라인 host 테스트의 script 호출을 묶거나 순차화한다. 기존 도구 거부·leaf attribution 검증은 유지하며 provider·실제 multiplexer 실행은 검증 범위에 포함하지 않는다.

## v20261013-1

- 실행 중인 단일 background child에 정확한 전체 job ID로 `action: "steer"` 지시를 보낸다. 최대 512 UTF-8 바이트의 한 메시지만 접수하며 awaited `turn_end`에서 기존 실행의 컨텍스트에 반영한다. ACK는 inbox 접수일 뿐 모델 적용·수행을 보장하지 않으며 자동 재시도·주기 polling·새 prompt 실행은 없다.
- `report_to_parent`로 단일·병렬·체인의 실행 중 leaf가 direct parent에 짧게 보고한다. 부모가 고정한 agent·job·child 식별과 단계/작업 위치를 표시하고, child 실행당 4회 시도·부모 세션당 32개 예약 ledger 및 취소·소유권·세션 fence를 적용한다.
- 보고 자체는 모델 실행을 시작하지 않는다. Pi `1.2.0`에서는 `nextTurn`의 대기 보고가 다음 사용자 또는 최종 완료 알림의 custom-message 실행에서 한 번 소비될 수 있다. custom 실행에도 에이전트 안내를 유지하고 시작 중 큐잉·취소를 실제 host의 오프라인 회귀로 검증한다.
- Pi 개발 의존성·lockfile·현재 CI graph를 exact `1.2.0`으로 갱신하고 현재 graph의 `chord`를 제거했다. Shared `@pi/presence`를 immutable `v2-20261013-1`로 동기화하며 V2 protocol·runtime API·ABI는 유지한다.
- 실제 provider·multiplexer 검증은 자동 CI와 별도의 opt-in 작업이다.

## v20261009-1

- Pi 개발 의존성과 현재 CI graph를 exact `1.1.0`으로 동기화했다. shared `@pi/presence`는 immutable `v2-20261009-1`로 고정하며, peeled commit·V2 protocol·ABI는 기존 `v2-20261004-1`과 같다.
- Interactive child는 `agent_settled.aborted`를 반영해 앞선 assistant 응답이 완료됐더라도 취소 시 idle로 남아 재개할 수 있다. 구형 event는 마지막 assistant stop reason으로 fallback하며 completion/ACK proof·ownership·permit 해제 경계는 유지한다.
- Pi가 제공하는 유한한 0 이상의 `durationMs`를 최종 도구 결과의 `Execute`로 표시하고 partial 결과에서는 생략한다. background의 `Job elapsed`와 구분하며, 도구 카드의 `outputPad`는 Pi native shell에 맡겨 중복 padding을 추가하지 않는다.
- Pi `>=1.0.4`의 managed child와 MCP 도구가 없는 명시 allowlist에 `--no-mcp`를 적용한다. 기본 도구 선택의 MCP 상속과 명시 `mcp__...` 필터는 유지하며 replacement MCP extension까지 차단하는 보안 경계로 주장하지 않는다.

## v20261004-2

- 기존 broker 테스트 하네스의 늦은 `close` 구독 race를 spawn 직후 completion 캐시와 protocol 22 event-checkpoint 회귀 테스트로 안정화했다. 실패 시 직접 소유한 process를 bounded 종료·reap한 뒤 fake server를 닫는다. 과거 CI 실패의 원인으로 확정한 것은 아니며 production 동작·보안 검증·기한은 변경하지 않는다.
- 현재 UID 소유 상태 root에 `0700`/`0750`을 허용하고 새 root를 `0750`으로 생성한다. 기존 root는 자동 chmod하지 않으며 run·권한 디렉터리 `0700`, 파일·marker `0600`과 소유자·symlink·ancestor 검증은 유지한다.

## v20261004-1

- Shared `@pi/presence`를 immutable `v2-20261004-1`로 동기화했습니다. 기존 release와 peeled commit·V2 protocol·ABI는 같습니다.

- Pi 개발 의존성과 CI graph를 exact `1.0.2`로 동기화했다.
- `registerToolRenderer()`로 subagent 호출·결과 표시를 실행 등록에서 분리했다. 위임 깊이 제한에서도 저장된 호출을 표시하며 실행 권한·출력 계약은 변경하지 않는다.
- 정상 completion-fence ACK 테스트의 시계를 제어해 CI 부하에 따른 타이밍 실패를 제거했다. 실제 ACK 검증·100ms 보안 기한·음성 테스트·runtime은 변경하지 않는다.

## v20261001-1

- Pi 개발 의존성과 Bun CI의 전체 published graph를 exact `0.99.2`로 고정했다. `client`/`protocol` 대신 `codemode`/`mcp`와 runtime dependency `chord`를 포함한 8개 package graph를 검증한다.
- fork snapshot은 system prompt/tool delta, `context_edit`, accounting-only `usage`, retain-none compaction과 system checkpoint를 원본 그대로 보존한다. completion V3는 linked modern tail을 digest에 포함하며 기존 byte/entry/ID/identity 한계를 유지한다.
- Herdr `0.9.3`의 `events_lost`를 bounded fresh reconciliation/wake hint로 처리한다. single/shared stream 모두 payload authority가 없고 protocol 22는 변경하지 않는다.
- `subagent`에 bounded `outputSchema`/`structuredContent`를 추가했다. 사람용 text/details, usage와 오류 계약은 유지한다.
- shared `@pi/presence`를 이미 발행된 `v2-20261001-1`로 동기화했다. peeled commit과 V2 protocol/ABI는 기존 release와 같다.
- `resume_argv`는 추가하지 않았다. 실제 provider 및 live multiplexer 검증은 이 변경의 기본 CI 범위가 아니다.
