# 개발

이 저장소는 하위 에이전트 오케스트레이션을 위한 Pi 확장 패키지입니다.

## 저장소

공식으로 내보낸 저장소:

<https://github.com/spi-ca/pi-subagent>

## 준비 사항

- 기본 개발 환경은 최신 stable Bun이며, `package.json`의 `engines.bun` 최소 요구 사항(`>=1.4.2`)을 만족해야 한다

<a id="명령"></a>
## 기본 개발 절차

```bash
bun install --frozen-lockfile
bun run ci
```

| 목적 | 명령 | 해석 |
| --- | --- | --- |
| 타입 검사 | `bun run check` | `tsc --noEmit` |
| core 격리 단위·통합 테스트 | `bun run test:core` | file-global Bun mock과 process global 때문에 각 inventory 파일을 순차적인 fresh OS process에서 실행하며, 아래 heavy 파일만 제외한다 |
| Phase 0 local heavy | `bun run test:phase0` | `test/acceptance/performance-phase0.test.ts` 전체 |
| Phase 7 reaper heavy | `bun run test:reaper` | 실제 10,000 run-directory benchmark와 100,000-node graph |
| session-tail heavy | `bun run test:session-tail` | recent-ID cache의 4배인 4,096개 distinct assistant ID reverse replay; 과거 100,000-ID workload와 동일한 coverage를 주장하지 않는 CI 안정성 범위 |
| 전체 기본 검증 | `bun run ci` | 타입 검사 뒤 core와 세 heavy stage를 각각 독립 external process로 순서대로 실행 |
| 배포 파일 목록 확인 | `bun pm pack --dry-run` | `src/runtime/pane-launch-broker.mjs`, 두 public schema가 포함되어야 함 |

`bun run ci`는 축약 별칭이 아니다. repository root 아래의 Bun filename form (`.test`, `_test`, `.spec`, `_spec` + `js`/`jsx`/`ts`/`tsx`)은 inventory에서 정확히 한 stage에 배정한다. session-tail stage는 cache eviction과 exact disk-index reverse replay를 4,096개 ID로 검증하지만, 100,000개 unique ID workload는 기본 CI에서 더 이상 실행하거나 동일하게 검증됐다고 주장하지 않는다. core가 제외하는 파일은 `test/acceptance/performance-phase0.test.ts`, `test/acceptance/reaper-performance.test.ts`, `test/runtime/reaper-coordinator-heavy.test.ts`, `test/runtime/session-tail-heavy.test.ts`뿐이다. 각 stage는 coordinator가 inventory의 각 파일을 `--max-concurrency 1 --bail=1` Bun process 하나에서 순차 실행한다. `--isolate` 대신 OS process 경계가 file-global Bun mock과 process global을 격리한다. coordinator는 각 bounded JUnit 결과를 합산해 하나의 final report만 남기며 empty reporter outcome을 실패로 처리한다. 세 heavy stage는 skipped reporter outcome도 실패로 처리한다; core의 명시적 opt-in skip은 유지한다. Linux hosted CI는 명시적 `--strict-linux`으로 Python 3 `/proc` supervisor를 사용한다. supervisor는 Bun이 전달한 original parent PID를 `PDEATHSIG` 직후 재확인하고, bootstrap 중 취소를 관찰하면 `Popen` 전 abort하므로 **관찰된** parent 부재·pre-spawn 취소에서는 workload를 launch하지 않는다. 이 확인과 OS spawn은 원자적이지 않다. 확인 직후 동시 signal/parent death와 OS spawn이 겹치면 이미 생성된 workload는 bounded TERM/KILL과 reaping으로 정리하며, 임의 parent death 뒤에 부작용이 전혀 없다고 주장하지 않는다. workload가 살아 있는 동안에는 direct `Popen` child PID를 제외한 adopted child만 selective `waitpid(pid, WNOHANG)`로 reap한다. process group뿐 아니라 관찰한 PID/start-time/session descendant를 bounded TERM/KILL과 reaping으로 정리한다. `setsid` escape가 원래 group에 남는다고 주장하지 않는다. supervisor record가 사라지면 outer Bun은 관찰한 exact PID/start-time만 best-effort로 정리하지만 결과를 `cleanup_incomplete`로 fail-closed한다. macOS 등 local platform은 같은 inventory/JUnit 규칙과 direct-child bounded cleanup을 사용하되 detached descendant 보장을 제공하지 않는다. PID identity 재확인은 same-UID·non-adversarial local runner의 잔여 위험을 줄일 뿐 Node API만으로 same-UID PID TOCTOU를 완전히 제거한다고 주장하지 않는다. stage timeout은 blanket `--timeout`이 아니므로 각 test의 원래 timeout과 workload는 바꾸지 않는다. JUnit flags는 Bun 1.4.2에서 확인했으며, CI의 모든 Bun lane은 최신 stable을 선택하고 `engines.bun`의 최소 요구 사항을 별도로 검사한다.

### 실행 트리의 관측 경계

`index.ts`의 공통 scheduler 진입점에서 leaf를 등록하고 `runner.ts`의 launch 관측과 실행 결과로 갱신한다. `src/ui/execution-tree.ts`는 작업 본문·출력·권한을 저장하지 않는다. root는 메모리만 사용한다. 중첩 호출이 있는 부모는 검증된 permit 디렉터리 아래 별도 `views/`에 상속한 lease ID의 단방향 해시를 키로 표시 전용 스냅샷을 원자 교체한다. permit 파일·launch intent·공개 이벤트 schema를 변경하지 않는다. 종료된 그룹은 프로세스별 20개까지 유지하며 하위 스냅샷은 최대 256행·128 KiB다. 파일은 기존 authority 정리 시 함께 제거된다. 비정상 종료나 마지막 쓰기 유실에 대비해 복구·제어에 사용하지 않는다.

트리·그룹 상세·화면 선택기를 열 때와 사용자가 갱신할 때만 알려진 링크를 따라 읽고, 활성 Core 대상이 있으면 확인한 로컬 부모의 `terminal.list` 한 번으로 native 상태를 보충한다. 화면 열기·갱신은 선택 시 고정한 PID·생성 시각·부모 경로, 직계 run 소유권과 각 단계의 실제 프로세스 및 현재 permit 관계를 `terminal.read(lines: 0)` 앞뒤에서 별도 검증한다. Core는 읽기 응답에 신원 증명을 제공하지 않으므로 원자적 조회는 아니며, 모호한 주소·검증 실패·대상 변경은 표시하지 않는다. `src/ui/screen-preview.ts`는 Pi 테마·키 바인딩을 사용하는 읽기 전용 팝업이며 화면 내용을 모델·세션·presence에 보내지 않는다. UI의 보고 상태와 실제 제어는 분리한다. 점검 시 `test/core/subagent-ux.test.ts`, `test/entrypoint/subagents-ui.test.ts`, `test/runtime/herdr-core.test.ts`, `test/integration/pi-presence-producer.test.ts`를 각각 별도 Bun 프로세스에서 실행한다. 실제 배치는 scratch HOME·XDG·`HC_SESSION`의 별도 Core와 공식 hc-tui에서 확인하며 API 결과와 화면 확인을 구별한다.

<a id="격리-검증"></a>
## 원본을 보존하는 opt-in 격리 검증

`verify:isolated`는 개발용 CLI이며 기본 CI·extension 동작에 자동으로 추가되지 않는다. 저장소 root에서 명시적 **local commit/ref 하나** 또는 **base + literal tracked 파일 목록**을 선택한다. 현재 작업 공간의 untracked 파일·원본 `node_modules`·숨은 사용자 cache/config를 자동 복사하지 않는다.

```bash
# output의 부모는 이미 있는 canonical directory여야 하며, output 자체는 새 directory여야 한다.
bun run verify:isolated --commit HEAD --output /absolute/new-receipts
# staged + unstaged의 최종 working 내용 중 선택한 tracked 파일만 base 위에 적용한다.
# rename은 이전/새 경로를 각각 선택하고 새 경로는 먼저 Git에 tracked 상태여야 한다.
bun run verify:isolated --base main --path src/core/types.ts --path test/core/types.test.ts \
  --output /absolute/another-new-receipts --cache-from /absolute/explicit-bun-cache
# 비표준 C compiler는 절대 실행 경로를 명시한다(선택 사항).
bun run verify:isolated --commit HEAD --output /absolute/compiler-receipts --cc /absolute/toolchain/bin/cc
# dependency provisioning에만 network를 명시적으로 허용한다. 자동 fallback은 없다.
bun run verify:isolated --commit HEAD --output /absolute/network-install-receipts --allow-network
```

선택 모드는 원본에서 working-tree `git diff`·filter를 실행하지 않고 literal tracked 경로의 raw bytes·실제 executable 여부·삭제 상태를 읽기 전용으로 캡처한다. index의 `assume-unchanged`/`skip-worktree`와 `core.fileMode=false`도 명시적 선택을 숨기지 않는다. base에만 남은 삭제 경로와 index에 새로 tracked된 파일도 선택할 수 있다. owned clone 안에서만 `hash-object --no-filters`와 `update-index --cacheinfo`로 raw blob/index를 만들고 working 파일을 직접 쓴다. clone의 `.gitattributes` text/EOL/ident/filter 변환을 선택 내용에 적용하지 않으며 원본 local filter 설정도 복사하지 않는다. binary/full-index patch는 그 private index와 base 사이에서만 만든다. 설치 전·설치 직후·최종 검증에서 clone의 선택 bytes/executable/삭제 manifest가 캡처된 원본과 정확히 같은지 확인하며, 원본 전체 tracked 내용과 base-only 선택 경로의 안정성도 별도로 확인한다.

설치는 기본적으로 Bun `install --offline --no-env-file --frozen-lockfile --ignore-scripts --backend=copyfile`이며 private cache와 명시 registry를 사용한다. Bun의 `--offline` 지원이 필요하다(로컬 Bun 1.4.4 help에서 확인). cache가 없거나 불완전하면 실패하며 network로 재시도하지 않는다. `--cache-from`을 지정한 경우에만 그 directory를 읽고, 원본과 hardlink를 공유하지 않는 private 사본으로 만든다. seed root는 symlink가 아닌 directory여야 한다. canonical seed root 안에서 모든 경유 symlink와 최종 대상이 검증된 내부 alias만 허용하며, 절대·상대 alias 모두 private 사본의 canonical 대상 경로를 가리키는 **상대 symlink**로 다시 만든다. 원본 절대 link는 보존하지 않는다. 복사를 마친 뒤 모든 link의 대상이 private 사본 내부에 실제 존재하는지 확인한다. 외부로 벗어나는 경유·대상, dangling link, symlink chain loop·40-hop 초과, root/ancestor 자기 참조와 directory 순환, 특수 파일은 거부한다. 최대 200,000 entries/4 GiB 제한을 유지하며 alias를 통해 원본 bytes를 중복 복사하거나 hardlink하지 않는다. 원본 cache는 수정하지 않으며 private alias 대상으로 쓰더라도 원본 bytes는 바뀌지 않는다. 완전한 실제 Pi dependency cache가 제공됐다는 뜻은 아니므로 첫 offline 실행의 `install.log`와 graph 결과를 확인해야 한다. 테스트의 작은 local `file:` package fixture 통과는 실제 Pi cache provisioning 통과를 대신하지 않는다.

clean allowlist 환경은 실행 중인 Bun directory와 `/usr/local/bin:/usr/bin:/bin`의 도구 경로, private HOME/XDG/config/cache/tmp, 고정 locale와 CI/offline intent만 전달한다. 선택적 `--cc /absolute/executable`은 workspace 생성 전에 실제 대상이 현재 UID 또는 root 소유의 regular executable이고 group/world-writable·setuid/setgid가 아닌지 검사한다. 호출 경로와 모든 경유 symlink를 component별로 따라가며, `..`를 정규화하거나 다음 link를 따르기 전에 경유 directory 전체의 소유권(root 또는 현재 UID)과 group/world-write 금지를 검사한다. symlink도 root 또는 현재 UID 소유여야 하며, dangling·cycle·40-hop 초과·특수 파일은 거부한다. canonical 호출 directory에 PATH 구분자(`:`)가 있으면 escaping할 수 없으므로 거부한다. symlink compiler는 허용하되 basename-sensitive wrapper를 위해 **선택한 basename을 유지하고 부모 directory만 canonicalize한 경로**를 private `CC`로 전달하며, 그 호출 directory 하나만 Bun 다음의 `PATH`에 추가해 sibling `as`/`ld` 탐색을 허용한다. receipt의 `toolchain.compiler`에 requested 경로·실제 호출 executable·resolved target·추가 directory를 기록한다. 잘못된 경로·권한은 workspace 생성과 설치 전에 실패하며 자동 compiler 설치·host PATH 전체 상속·shim 생성은 하지 않는다. 생략하면 기존 표준 PATH 탐색을 유지하고 caller의 `CC`도 상속하지 않는다. 명시한 compiler와 해당 directory의 도구도 trusted code여야 하며 OS sandbox로 격리하지 않는다. 이 pathname 검증은 동일 UID의 동시 toolchain 교체(TOCTOU)를 막지 않는다. caller의 auth/provider key·proxy·SSH agent·loader 변수·npmrc·`.env`를 상속하지 않고 Git global/system config와 hooks를 끈다. repository-local Git config의 include/includeIf도 Git 실행 전에 거부한다. Git transport는 기본 `protocol.allow=never`를 유지하고 trusted local fixture의 `file://` clone에 필요한 `protocol.file.allow=always`만 명시적으로 허용한다. HTTPS·SSH 등 network transport는 계속 거부하며, 이 local 파일 접근 허용은 OS sandbox를 뜻하지 않는다. 선택된 source tree의 `.env*`, `.npmrc`, `bunfig.toml`, `.gitmodules`, symlink, submodule, unmerged index와 ambiguous/ref expression·glob/pathspec·escaping 경로도 fail-closed한다. local Git clone은 `--local --no-hardlinks --no-checkout`으로 만들며 external fetch, shared object hardlink, shallow history, alternates/grafts, 원본 index/ref 변경, stash/reset/move를 사용하지 않는다. source 경로는 실제 Git metadata와 nonshallow history를 가진다.

설치 뒤 기존 graph verifier로 현재 CI baseline의 여덟 Pi package `1.5.1` mapping을 확인하고 **기존 `bun run ci` 그대로** 실행한다. check/core/phase0/reaper/sessionTail의 inventory, 개별 timeout, heavy skip 금지와 JUnit 정책을 축소하지 않는다. graph 검증은 설치된 package/version graph의 증거일 뿐 모든 API 사용이나 live provider 동작을 증명하지 않는다. 외부 install 경계는 10분, 전체 CI 경계는 기존 stage 합계보다 긴 80분이며 stage 자체의 15/20분 경계는 유지한다.

runtime workspace는 canonical caller `os.homedir()` 바로 아래에 매번 새 hidden `0700` `.pi-iv-*` directory로 만든다. 생성 전에 home이 현재 UID 소유인지, root까지의 canonical 실제 directory ancestry가 현재 UID 또는 root 소유이고 group/world-writable이 아닌지 확인한다. unsafe home/ancestor 또는 ownership 검증이 불가능한 platform에서는 생성 전에 실패하며 `/tmp`나 기존 private 사용자 directory로 fallback하지 않는다. 기존 home/tmp/ancestor의 권한을 바꾸지 않는다. 새 workspace 아래의 HOME/config/cache/tmp는 모두 fresh private directory이며 기존 사용자 config/auth를 읽거나 복사하지 않는다. world-writable `/tmp` 아래의 `0700` child만으로 모든 ancestor를 검사하는 기존 executable 안전 조건을 만족한다고 가정하지 않는다. source clone은 test inventory 밖에 두며 TypeScript `.mjs` resolution을 위해 `node_modules` 아래에도 두지 않는다. project-local 테스트만 CLI에 노출하지 않는 전용 fixture seam으로 `node_modules/.cache/isolated-verification`을 사용한다. output은 test inventory 밖의 명시적 새 `0700` directory이며, 저장소 내부에서는 `node_modules/.cache/isolated-verification/` 아래만 허용한다. `receipt.json`과 install/graph/ci의 **전체 stdout/stderr를 합친** `0600` log가 남고 workspace는 정리한다. receipt는 실제 workspace 위치인 `temporaryRoot`, source commit/base tree/selected diff SHA-256/paths, 원본 `selectedManifest`와 clone의 `selectionProof`(설치 전·후·최종 비교), clone tree와 object modes·내용 digest의 전후, 원본 tracked 내용·index/HEAD/config identity의 전후, graph, production CI exit/status, 네 stage의 기존 schema-validated diagnostic와 실제 JUnit passed/skipped/failure/error count 또는 missing, cleanup 결과를 구분한다. raw nested fixture stdout에서 test 수를 추출하지 않는다. receipt는 16 MiB, 개별 source/patch 읽기와 캡처된 선택 bytes 총합은 각각 64 MiB, stage report 읽기는 기존 8 KiB로 제한한다. log는 credential-free 환경의 trusted test 출력이지만 민감한 개발 자료일 수 있으므로 공유 전 직접 검토한다.

SIGINT/SIGTERM은 소유 process 경계의 bounded 정리를 기다리고 clone의 creation `(dev, ino)` identity를 확인한 뒤에만 terminal 결과를 기록한다. process 소유권 또는 cleanup이 불확실하거나 root가 바뀌면 삭제하지 않고 실패 receipt와 workspace를 남긴다. Linux는 기존 Python 3 `/proc` subreaper/PID-start identity 경계를 재사용한다. 다른 OS는 기존 direct-child cleanup만 제공하며 detached descendant 정리를 보장하지 않는다. SIGKILL·전원 손실 뒤 자동 정리나 terminal receipt는 보장하지 않는다. Node pathname API의 same-UID TOCTOU 한계도 유지된다.

이는 **trusted code의 workspace 격리이지 보안 sandbox가 아니다**. `PI_OFFLINE=1`은 의도 표시이며 OS network 차단 장치가 아니다. full CI는 provider/live gate를 켜지 않고 loopback socket 테스트를 허용한다. `--allow-network`도 provider 실행을 허가하거나 CI 단계에 network 권한을 추가하지 않는다. 테스트가 직접 network/filesystem API를 호출하는 것까지 OS 차원에서 막지는 않는다. 실패·cancel·missing report·cleanup incomplete는 pass로 표시하지 않는다. 실제 전체 repository gate는 이 도구의 최종 receipt와 원본 `bun run ci` 증거로 별도로 확인한다.

## 승인된 opt-in acceptance와 benchmark

아래 명령은 기본 CI가 아닙니다. provider·network·실제 multiplexer·파일 기록을 사용할 수 있으므로, 실행 전에 범위와 필요한 환경 변수를 명시적으로 승인받으세요. 기본 push/schedule CI에는 포함하지 않고, live tmux와 self-hosted cmux는 `.github/workflows/live-acceptance.yml`의 수동 `workflow_dispatch`에서만 실행합니다.

### 실행 범위와 evidence 해석

opt-in acceptance는 production과 같은 deterministic runtime/backend resolver를 사용합니다. runtime path는 선택된 실행 명령이고 interpreter path는 native binary 또는 첫 shebang interpreter입니다. interactive preflight는 backend뿐 아니라 broker runtime/interpreter/entrypoint의 realpath·inode·metadata generation을 캡처하고 intent publish 및 broker spawn 직전에 다시 확인합니다. tmux는 canonical socket inode와 server PID start identity도 preflight와 publish 직전에 재검증합니다. env shebang과 Bun/Node를 `exec`하는 shell wrapper도 지원하므로 parent Pi의 `process.execPath`를 provenance로 신뢰하지 않습니다. live cmux/tmux는 명시적 environment gate가 필요합니다. cmux harness는 caller workspace를 disposable로 요구하지 않고, 자체 private workspace를 생성·정리합니다. 실제 multiplexer가 없는 CI에서는 `test/integration/fake-adapter-runner.e2e.test.ts`가 full `runAgent` completion/cancel/external-close/shutdown/reload를 검증합니다. broker acceptance에는 backend response 수신 뒤 `allocation.json` publish 전 exact STOP/kill window도 포함됩니다. live crash/reaper E2E는 reaper 직전 fixture의 실제 absent/zombie 상태와 해당 exact run ID의 `reaped` 결과를 증거로 요구하며, platform zombie liveness 판정은 parser/reaper 단위 테스트가 별도로 보장합니다. package tarball smoke는 isolated tarball의 pack/install/exact-module-import, strict `subagent` registration, bounded dashboard/aggregate `pi.events` probe와 두 public schema 포함만 확인하는 retained 실행 증거가 있고 full Pi session은 범위 밖입니다. 정적 harness/unit/package 기준은 executable **GO**다. 설계 문서에는 live cmux run `accept-929d0c06-51a6-45ca-8bfb-098d719e8171`과 tmux run `accept-e6670112-84e7-4e1a-8a3f-95f77a5bc3df`의 **PASS**가 기록되어 있지만, 그 private retained evidence는 저장소에 포함되지 않으며 현재 worktree에서 독립 재실행한 결과로 간주하지 않습니다. 상세 checkpoint·evidence·cleanup 규칙은 [`cmux-pi-tui-design.md`의 Acceptance runbook](./cmux-pi-tui-design.md#12-acceptance-runbook)을 따릅니다.

| 범위 | 대표 명령 | 실행 전 조건 |
| --- | --- | --- |
| 비변경 사전 점검 | `bun run acceptance:dry-run` | live 실행 승인 불필요 |
| package/managed profile | `acceptance:package`, `acceptance:managed-child` | 해당 environment gate를 명시 |
| live tmux/cmux·title | `acceptance:tmux`, `acceptance:cmux`, `title:live:*` | 실제 terminal mutation 승인과 canonical executable 지정 |
| provider-live record | `benchmark:phase0:live:*:record` | provider child 수와 macOS arm64 조건을 명시적으로 승인 |

```bash
bun run acceptance:dry-run
PI_SUBAGENT_PACKAGE_ACCEPTANCE=1 bun run acceptance:package -- --keep
PI_SUBAGENT_MANAGED_CHILD_ACCEPTANCE=1 bun run acceptance:managed-child
# 명시 base compatibility lane: 지정한 executable은 정확히 Pi 0.80.10이어야 한다.
# executable을 지정하지 않은 일반 base acceptance만 PATH에서 가장 높은 stable >=0.80.10을 선택한다.
PI_SUBAGENT_MANAGED_CHILD_ACCEPTANCE=1 \
PI_SUBAGENT_MANAGED_CHILD_ACCEPTANCE_PI_EXECUTABLE=/absolute/path/to/pi-0.80.10/pi/pi \
bun run acceptance:managed-child
# provider auth/network usage까지 명시적으로 허용한 managed nested smoke 및 foreground usage persistence 확인:
# live는 PATH를 탐색하지 않는다. 검증할 Pi 0.81.1 regular executable의 절대 경로를 직접 지정한다.
# 예: /absolute/path/to/pi-0.81.1/pi/pi (버전 디렉터리가 아니라 executable file)
PI_SUBAGENT_MANAGED_CHILD_ACCEPTANCE=1 \
PI_SUBAGENT_MANAGED_CHILD_LIVE_NESTED=1 \
PI_SUBAGENT_MANAGED_CHILD_ACCEPTANCE_PI_EXECUTABLE=/absolute/path/to/pi-0.81.1/pi/pi \
bun run acceptance:managed-child
# 성공 stdout JSON은 `foregroundUsagePersistence: true`를 포함한다. 이 gate는 input/output/cacheRead/cacheWrite/totalTokens
# 다섯 base token field의 top-level/nested 일치와 이에 대응하는 get_session_stats token totals, private session JSONL persistence만 검증한다.
# cost 또는 cacheWrite1h/reasoning 같은 optional usage field는 검증하지 않는다.
# live tmux/cmux only when deliberately authorized. tmux commands use the
# explicit canonical executable rather than caller PATH.
TMUX_BIN=/absolute/path/to/tmux \
PI_SUBAGENT_LIVE_TMUX=1 bun run acceptance:tmux -- --keep
PI_SUBAGENT_LIVE_CMUX=1 bun run acceptance:cmux -- --keep
TMUX_BIN=/absolute/path/to/tmux \
PI_SUBAGENT_LIVE_TITLE_SMOKE=1 bun run title:live:tmux
PI_SUBAGENT_LIVE_TITLE_SMOKE=1 bun run title:live:cmux
# isolated mutating control-client stress probe (no provider call):
TMUX_BIN=/absolute/path/to/tmux \
PI_SUBAGENT_TMUX_CONTROL_STRESS_PROBE=1 bun run tmux:control-stress-probe
# development-only exact tmux 3.7a fixture; gate/probe/snapshot, fixture-owned cleanup,
# and provider-free staged Pi TUI startup only (no provider child is dispatched):
TMUX_BIN=/absolute/path/to/tmux-3.7a \
PI_SUBAGENT_MANAGED_CHILD_ACCEPTANCE_PI_EXECUTABLE=/absolute/path/to/pi \
PI_SUBAGENT_REAL_TMUX_37A_FIXTURE=1 bun test test/acceptance/performance-phase0-live.test.ts
```

이 macOS arm64 gated test는 provider prompt/call 없이 staged Pi TUI의 `capture-pane -p` startup marker를 bounded poll한다. marker를 실제 capture에서 확인한 뒤에만 의도적 `Phase0CellFailure`를 주입하고 marker 관측을 독립적으로 assert하며, tmux server PID/start·socket generation에 결속된 teardown 뒤 server/socket root 부재를 확인한다. cleanup 증명이 실패하면 test도 실패한다.

### Phase 0 provider-live evidence (명시적 수동 record)

`benchmark:phase0:live:preflight`은 provider를 호출하거나 fixture를 읽지 않는 non-mutating 검사입니다. schema v4 live evidence는 두 tier만 지원합니다. `routine-v1`은 `inline | tmux | cmux` × 다섯 workload의 `activeRuns=1` 15 cells/15 children이며, 반복 capture에서 총 5~6분이 관찰됐습니다. `cmux-concurrency-16-v1`은 cmux `short-response`, `activeRuns=16` 한 cell/16 children이며, 반복 capture에서 약 8.2분이 관찰됐습니다. 두 값은 SLA가 아닙니다.

```bash
# non-mutating; fixture가 없더라도 실행 가능
bun run benchmark:phase0:live:preflight

# provider-backed record; scripts가 --execute-live, record gate, tier ack를 고정함
PI_SUBAGENT_MANAGED_CHILD_ACCEPTANCE_PI_EXECUTABLE=/absolute/path/to/pi \
TMUX_BIN=/absolute/path/to/tmux \
CMUX_BIN=/absolute/path/to/cmux \
bun run benchmark:phase0:live:routine:record
PI_SUBAGENT_MANAGED_CHILD_ACCEPTANCE_PI_EXECUTABLE=/absolute/path/to/pi \
TMUX_BIN=/absolute/path/to/tmux \
CMUX_BIN=/absolute/path/to/cmux \
bun run benchmark:phase0:live:concurrency:record

# fixed tier fixture paths의 current-source binding을 각각 검증
bun run benchmark:phase0:live:routine:verify
bun run benchmark:phase0:live:concurrency:verify
bun run benchmark:phase0:live:verify
```

provider-live는 caller `PATH`를 탐색해 Pi·tmux·cmux를 찾지 않으며, preflight는 **macOS arm64 native Pi profile만** 허용합니다. Pi version/auth/backend probe 또는 provider spawn 전에 selected canonical Pi generation을 `O_NOFOLLOW` descriptor로 다시 열고 path/generation을 재검증한 뒤, Mach-O 64-bit header의 CPU type이 정확히 `arm64`인지 확인합니다. Rosetta `x64`, universal Mach-O, ELF와 script를 모두 profile mismatch로 fail-closed합니다. operator는 native이며 stable `>=0.81.1`인 Pi executable과 canonical safe tmux/cmux executable의 절대 경로를 각각 `PI_SUBAGENT_MANAGED_CHILD_ACCEPTANCE_PI_EXECUTABLE=/absolute/path/to/pi`, `TMUX_BIN=/absolute/path/to/tmux`, `CMUX_BIN=/absolute/path/to/cmux`로 각 record 명령 앞에 명시적으로 prefix해야 합니다(패키지 script는 이를 설정하지 않습니다). Pi는 preflight generation의 canonical directory에서 검토된 macOS arm64 release profile인 `package.json`, `theme/{dark.json,light.json,theme-schema.json}`, `assets/clankolas.png`, `native/darwin/prebuilds/darwin-arm64/darwin-modifiers.node`, `node_modules/@mariozechner/clipboard/{index.js,package.json}`, `node_modules/@mariozechner/clipboard-darwin-arm64/{package.json,clipboard.darwin-arm64.node}`, `photon_rs_bg.wasm`만 private staged native bundle로 한 번 고정합니다. 각 cell은 executable과 모든 asset의 identity·digest를 함께 재검증합니다. JSON은 parse, JS는 strict UTF-8, binary는 type별 size cap으로 검증하며, 모든 staged asset은 exclusive `0600` file입니다. `.node`는 Node의 `dlopen`에 filesystem execute bit가 필요 없으므로 `0600`을 유지합니다. 다른 file, symlink, directory tree, recursive copy 또는 future auto-discovery는 허용하지 않습니다. synthetic child runtime의 interpreter/backend resolution은 여전히 operator가 sanitize한 `PATH`를 신뢰하므로, `PATH`에는 trusted immutable entry만 넣어야 합니다. record에는 공통으로 `PI_SUBAGENT_PHASE0_LIVE=1`, `PI_SUBAGENT_PHASE0_LIVE_RECORD=1`, `--execute-live` 및 tier별 `--ack-provider-child-runs=15|16`가 필요합니다. concurrency에는 `PI_SUBAGENT_PHASE0_LIVE_CMUX16=1`과 `--ack-cmux-active-runs=16`도 필요합니다. 기록 대상은 고정된 `test/fixtures/transport-performance-phase0-live-routine.json` 및 `test/fixtures/transport-performance-phase0-live-concurrency.json`뿐입니다.

checkpoint schema는 v4입니다. routine의 `--max-cells=1..15` completed prefix만 resume할 수 있고, claim 뒤 각 provider cell 전에 terminalize되어 one-use입니다. resume은 recorded Pi version이 현재 preflight Pi version과 정확히 같고 source/tier/plan binding도 모두 일치할 때만 가능합니다. 이 continuity contract는 Pi version만 비교하므로 같은 version의 executable/theme bundle이 byte-identical하다는 보장은 하지 않습니다. backend version은 evidence나 checkpoint continuity claim에 기록하지 않습니다. concurrency partial resume과 automatic retry는 지원하지 않습니다. live synthetic parent는 명시 allowlist의 PATH/HOME/locale, proxy/CA와 명시 transport/harness 값만 받으며 ambient `PI_SUBAGENT_*`, credential, loader/shell hook, 임의 변수와 multiplexer state를 상속하지 않습니다. 실패 root를 retain할 때에는 raw diagnostic log 대신 top-level private `0600`의 bounded `failure-summary.json` 하나만 scrub 뒤 남을 수 있습니다. scrub은 default-deny이며 valid top-level checkpoint(있다면)와 valid summary 외 모든 파일·directory·symlink를 제거하고, 둘 다 없는 terminal root 또는 malformed summary면 root 전체를 폐기합니다. final summary overwrite가 증명되지 않으면 이전 summary가 남아 있어도 root를 폐기합니다. `cleanupProven`은 cell과 transport cleanup이 모두 증명된 경우에만 true입니다. fixture 유효성은 routine 및 concurrency current-source verifier가 모두 성공할 때만 판정합니다. 이 strict current-source 증거 검증은 ordinary unit CI에 넣지 않는 명시적 evidence gate이며 `bun run benchmark:phase0:live:verify`로만 실행합니다. unit CI는 fixture schema·tier·source-binding 비교 로직을 새 synthetic fixture로 독립 검증해야 하며, retained live fixture의 historical hash를 만들거나 갱신해서는 안 됩니다. release/evidence gate의 strictness는 이 분리로 약화하지 않습니다. source/test/docs 변경은 **amend하지 않고** 먼저 commit한 뒤 fixture를 regenerate하고, 그 생성물만 담은 두 번째 fixture-only commit을 만듭니다. fixture-only commit은 이전 effective source revision을 유지합니다. effective revision은 fixture를 제외한 source commit에 도달할 수 있는 Git history가 있어야 조회됩니다. fixture-only HEAD에서 history가 shallow/incomplete하면 fail closed하여 source revision lookup이 실패하며 HEAD를 source revision으로 취급하지 않습니다. CI checkout은 full history여야 합니다. source 변경과 fixture를 섞어 commit하면 effective source revision이 전진하므로, 그 commit 뒤 다시 regenerate하여 fixture-only commit을 새로 만들어야 합니다. 그 전의 fixture를 최종 검증 결과로 간주하지 않습니다. 세부 계약은 [`interactive-runtime-performance-design.md`](./interactive-runtime-performance-design.md#m0-harness-상태)를 따릅니다.

### Phase 7 reaper local benchmark

Phase 7의 non-mutating schema preflight, current-source fixture 검증과 고정 local baseline 기록은 다음 명령으로 실행합니다. `benchmark:phase7:verify`는 retained fixture의 strict evidence gate이며 ordinary unit CI는 새 local synthetic evidence로 source-binding logic만 검증한다. 따라서 unit CI가 historical fixture hash를 갱신하거나 strict release gate를 약화하지 않는다.

```bash
bun run benchmark:phase7:preflight
bun run benchmark:phase7:verify
bun run benchmark:phase7:record-local
```

기본 record는 filesystem run-directory cap과 같은 실제 private 10,000-run filesystem 및 별도 100,000-node in-memory graph를 측정합니다. 실제 100,000-run filesystem 측정은 비용이 큰 명시적 opt-in이며 `PI_SUBAGENT_REAPER_BENCH_RUNS=100000 bun run benchmark:phase7:record-local`로만 실행합니다. 이 override는 cap overflow 관찰용이며 일반 baseline으로 남기려는 경우가 아니라면 checked-in fixture를 덮어쓰지 마세요.

TEST-only fixture 준비는 root와 seed run만 production 초기화하고, 나머지는 같은 `0700` run/shell-home directory와 exact `0600` marker를 임시 생성합니다. seed 동등성·production 경로 검증 회귀를 별도로 유지하며, 측정 대상인 실제 10,000-directory 열거·분류, 100,000-node graph와 기존 assertion/120초 timeout은 줄이지 않습니다. Bun 1.4.3의 같은 로컬 256-run 준비 비교는 약 6.23초 → 0.13초였고, 120초에 timeout하던 전체 회귀는 변경 후 약 37.6초에 통과했습니다. 이는 반복 ancestor 검사·durable publication을 생략한 비영속 test setup 관찰이며 production durability·성능 개선이나 새 retained benchmark fixture를 뜻하지 않습니다.

### Lifecycle socket close의 Bun pathname 제한

Bun의 native Unix `server.close()`는 close 직전에 path를 다른 file로 바꿔도 현재 pathname을 unlink한다. lifecycle server는 mkdtemp가 만든 private `0700` directory와 generation marker/socket의 exact `(dev, ino)`를 close 전 검증하고, 정상 소유 socket은 native close 전에 best-effort로 unlink한다. 불일치 pathname은 private directory 안에서 quarantine/restore를 최선으로 시도한 뒤 listener와 모든 connection을 닫고 authority mismatch는 fail-closed로 directory를 retain한다. startup은 `mkdtemp` 직후 cleanup을 arm하고 marker를 exclusive handle로 만든 뒤 write 전에 `fstat` identity를 저장한다. 따라서 identity가 증명된 partial marker는 제거할 수 있지만, 첫 directory probe 또는 listener pathname identity를 증명할 수 없는 I/O failure는 artifact를 retain한다. Bun/Node API에는 inode-bound close/unlink가 없으므로 same-UID peer가 마지막 검증 뒤 unlink 또는 quarantine/restore 뒤 native close 전의 어느 순간에도 pathname을 교체하는 TOCTOU window를 완전히 막거나 foreign occupant cleanup을 보장할 수 없다. 이는 `0700` directory를 신뢰하는 non-hostile same-UID model의 residual I/O uncertainty이며, test seam은 startup failure와 native interleaving을 재현한다; hostile peer 경계에는 별도 UID/MAC sandbox가 필요하다.

### Generic presence producer 집중 검증

root-only producer는 shared [`@pi/presence` protocol (v2-20261223-1)](https://github.com/spi-ca/pi-presence/tree/v2-20261223-1)의 `subagent` projection만 생산한다. shared protocol grammar는 dependency 문서를 따르며, 이 repository의 aggregate, terminal dedupe, privacy와 consumer-transport isolation은 focused test로 확인한다. 새 session은 dashboard/presence observer를 등록하기 전에 process-local scheduler를 reset하므로, 즉시 전달되는 scheduler 구독이 이전 session의 queued/running 상태를 새 presence로 투영하지 않는다.

```bash
bun test --isolate test/integration/pi-presence-producer.test.ts test/entrypoint/index.test.ts
```

그 뒤 baseline은 `bun run ci`입니다. 이 deterministic 범위는 실제 consumer UI/socket 또는 live cmux/Herdr E2E를 증명하지 않는다.

### Issue #24 완료: interactive completion boundary 집중 검증

아래는 abnormal completion의 V3 generic boundary, child/parent completion-fence·ACK FIFO(단, reaper는 proven-quiescent/dead owner 뒤 별도 observer 경로), identity-bound final replay, boundary-less V3의 delayed exact-child permit settlement, reaper transcript retention을 확인하는 비-live 범위입니다.

```bash
bun test test/runtime/completion-v3.test.ts
bun test test/runtime/session-tail.test.ts
bun test test/runtime/run-protocol.test.ts
bun test test/runtime/child-bridge.test.ts
bun test test/runtime/runner-interactive.test.ts
bun test test/runtime/interactive-reaper.test.ts
bun test test/runtime/tree-permit-authority.test.ts
bun test test/integration/fake-adapter-runner.e2e.test.ts
```

이 focused 범위는 실제 cmux/tmux acceptance를 실행하지 않습니다. 따라서 이 변경에 대해 live cmux/tmux acceptance 통과를 주장하지 않습니다. 실제 multiplexer를 의도적으로 승인해 검증할 때만 위의 `PI_SUBAGENT_LIVE_TMUX` 또는 `PI_SUBAGENT_LIVE_CMUX` 명령을 사용합니다.

## Pi 1.5 집중 회귀 검증

설치된 Pi `1.5.1`의 계약을 기준으로 user/custom 시작의 system prompt 유지, startup queue·취소, 부모 보고의 앱 소유 progress batch/native important commit reconciliation과 기존 steering boundary·settlement·MCP child 선택을 검증합니다. 아래 파일은 서로 독립된 Bun process에서 실행하며, exact `1.5.1` graph 설치 뒤 `bun run ci`를 대체하지는 않습니다. manifest pin 변경 시 lockfile 재생성과 설치를 순차적으로 완료한 뒤 전체 CI를 실행하세요.

```bash
bun test --max-concurrency 1 test/runtime/child-bridge.test.ts
bun test --max-concurrency 1 test/runtime/runner-cli.test.ts
bun test --max-concurrency 1 test/runtime/runner-interactive.test.ts -t 'MCP|managed child profile|thinking resolution|inherited extensions'
bun test --max-concurrency 1 test/ui/render.test.ts
bun test --max-concurrency 1 test/ui/inline-presentation.test.ts
bun test --max-concurrency 1 test/entrypoint/index.test.ts
bun test --max-concurrency 1 test/entrypoint/thinking-inheritance.test.ts
bun test --max-concurrency 1 test/runtime/runner-codemode.test.ts
bun test --max-concurrency 1 test/integration/managed-codemode-host.test.ts
bun test --max-concurrency 1 test/integration/session-tools-host.test.ts
bun test --max-concurrency 1 test/integration/custom-turn-host.test.ts
bun test --max-concurrency 1 test/integration/steering-boundary-host.test.ts
bun test --max-concurrency 1 test/runtime/parent-report.test.ts
bun test --max-concurrency 1 test/runtime/parent-report-attribution.test.ts
bun test --max-concurrency 1 test/runtime/parent-report-memo.test.ts
bun test --max-concurrency 1 test/ui/parent-report-render.test.ts
bun test --max-concurrency 1 test/entrypoint/parent-report-fanout.test.ts
bun test --max-concurrency 1 test/integration/parent-report-host.test.ts
```

`parent-report.test.ts`는 4096 UTF-8 본문/실제 JSON escaping 예산, pending coalescing, 32개 초과 drain, 16개/64 KiB batch, handed-off snapshot의 commit 전 예산 유지와 injected clock의 client/server 독립 16회/30초 sliding window를 확인합니다. 부모 소유 `reportId`/접수·최초 제출 시각의 retry 안정성, 최대 timestamp를 포함한 **접수 전** 64 KiB progress envelope 예약과 128 KiB important envelope의 정확한 byte 경계도 검사합니다. deferred prepare 중 24 KiB 쓰기 backpressure에서 end/settled가 실제 server에 도착한 뒤 admission을 막는지, ordered activity가 버려지지 않고 hard cap에서는 frame 크기까지 포함해 fail-closed하는지도 검사합니다. `parent-report-memo.test.ts`는 같은 tool ID의 동시/반복 성공·오류·unknown, payload/kind 충돌, 별도 ID, 256개 pending 포함 상한과 완료부터 10분 TTL/reset/close를 fake clock으로 확인합니다. `parent-report-render.test.ts`는 실제 Pi `Text`의 4–160열 Unicode·emoji·combining 렌더링, compact batch/important, full expand, terminal/bidi escape, 구형/비정상 metadata fallback과 표시 크기 제한을 확인합니다. `parent-report-host.test.ts`는 production과 같은 `registerParentReportHooks()`를 사용해 user/custom 시작, 성공 turn 경계, 뒤 handler의 draft 교체, abort/error·시작 실패 후 자연스러운 복구, reload·branch·세션 교체와 native important의 idle/busy 전달을 검증합니다. 기존 offline host fixture에서 같은 native tool-call ID를 한 batch와 후속 prompt에 반복해도 socket report/rate charge가 하나이며, 다른 payload는 본문 echo 없이 충돌하는지도 검사합니다. progress는 `nextTurn`이나 continuation을 사용하지 않으며, 예전 lifetime ledger를 복구하지 않습니다. reset/close는 앱 pending/in-flight/status를 지우지만 이미 native 제출한 important를 철회하지 못합니다.

이 범위는 실제 provider/MCP 연결 또는 live terminal acceptance를 실행하거나 증명하지 않습니다. 취소 event만으로 completion proof를 만들지 않는 동작과 기존 fence/lease/ownership 검증을 함께 유지합니다.

`runner-codemode.test.ts`는 managed inline/fork/interactive builder, fallback 우선순위, exact selection, version guard와 codemode override 오류를 검사합니다. `managed-codemode-host.test.ts`는 exact installed Pi `1.5.1`의 resource loader에서 `--no-extensions` + `builtin:codemode`를 로드하고 native session/QuickJS/nested-tool pipeline으로 읽기 도구 batch를 실행하는 provider-free 통합 테스트입니다. project 내부의 격리 temporary agent/workspace, in-memory 설정·session과 static model catalog를 사용하며 auth/config credential 조회·network/provider 호출을 차단합니다. `read`/`grep`/`find`/`ls`만 callable인지 검사하고 실제 batch는 `read` 두 호출과 `ls`로 실행합니다. native `grep`/`find`의 rg/fd 자동 다운로드 가능성을 피하려고 이 테스트에서는 그 도구를 실행하지 않습니다. bash/edit/write/recursive codemode/nested delegation, discovered extension과 MCP가 열리지 않는지 검증합니다. synthetic assistant entry는 provider 없이 native nested-call의 issuing-message 조건만 충족합니다. 기본 CI inventory가 자동 발견하며 timeout은 제한돼 있습니다. native `models=true`는 유지하지만 classifier/image 호출·session-store persistence·temp output 기능 또는 OS/no-network sandbox를 검증한 것으로 해석하지 않습니다. Pi의 기본 process-wide codemode worker 상한(2개)에 맞춰 금지 도구 검사는 한 script로 묶고, `parent-report-host.test.ts`의 같은 프로세스 안 native codemode child 실행만 실제 worker `exit`를 최대 5초 기다리는 observer로 순차화합니다. sandbox·worker admission을 대체하거나 sleep/retry로 결과를 숨기지 않습니다. `managed-codemode-host.test.ts`의 별도 회귀는 두 native session이 기본 두 worker를 실제 QuickJS/tool barrier로 점유한 동안 후속 script의 FIFO 대기·기한 만료·취소와 자리 반환 뒤 실행을 확인합니다. `PI_CODEMODE_MAX_WORKERS`를 높이지 않으며, native 기본 admission을 교체하지 않습니다. 전체 60초 대기 상한, non-interruptible 연산 중 취소와 classifier/image 호출은 이 회귀의 검증 범위가 아닙니다. direct report의 병렬 admission과 모든 leaf별 attribution 검증은 유지합니다.

`session-tools-host.test.ts`는 exact installed Pi `1.5.1`의 CLI parser와 native SDK/session manager를 연결해 raw fork snapshot과 재개 파일의 active tools를 검증합니다. 명시적 역할 allowlist가 복원보다 우선하고, 목록 생략 시 system tool delta·retain-none compaction checkpoint를 복원하며, `+/-`는 현재 host 기본값이 아닌 복원된 목록에 적용되는지 확인합니다. 빈 transcript loadout과 `--no-tools`, managed의 modifier 거부도 검사합니다. extension provenance로 수집한 `grep` override와 목록 생략 fork는 `runAgent`의 launch 이전 호환성 검사에서 거부하고, `grep` 없는 명시 목록과 spawn은 다음 shutdown fence까지 통과하는지 확인합니다. 복원 목록을 prelaunch에서 확정하지 않으므로 이 거부는 보수적이며 실제 목록에 override가 포함되는지 재해석하지 않습니다. 추가 resume/tree 회귀는 branch가 한 번도 언급하지 않은 신규 extension 도구의 활성화, `session_start`에서 늦게 등록된 복원 도구, 명시 제거와 `defaultActive: false` 유지 및 전체 allowlist·`--no-tools` 우선을 확인합니다. project 내부 temporary workspace·agent/session 파일, in-memory 설정과 static model catalog를 사용하며 global 설정·credential 조회 및 network/provider 호출 없이 실행합니다. package/bridge extension 실행이나 실제 CLI subprocess·TUI acceptance를 증명하지는 않습니다.

## Native UI 일관성 집중 회귀 검증

다음 검사는 provider/live terminal 없이 실제 Pi TUI component로 호출 형태, inline/pane의 partial·최종·복원 결과, background 관리·자동 메시지, 보고 종류·batch, widget, child `report_to_parent` 표시를 확인합니다. 각 파일은 file-global mock 격리를 위해 별도 Bun process에서 실행합니다.

```bash
bun test --max-concurrency 1 test/ui/native-ui-consistency.test.ts
bun test --max-concurrency 1 test/ui/card-click-routing.test.ts
bun test --max-concurrency 1 test/entrypoint/subagents-ui.test.ts
bun test --max-concurrency 1 test/ui/render.test.ts
bun test --max-concurrency 1 test/ui/inline-presentation.test.ts
bun test --max-concurrency 1 test/ui/background-result.test.ts
bun test --max-concurrency 1 test/ui/parent-report-render.test.ts
bun test --max-concurrency 1 test/ui/background-result-viewer.test.ts
```

공통 4항목/16행 집계, 숨겨진 실패·누락 수, 한글·emoji·combining 문자와 1–160열 폭, 제목·본문·카드 내 생략/안내 행의 로컬 클릭·전역 펼침 전환·drag 선택/scroll 비소유, dark/light 테마 재렌더링, partial의 execute 시간 생략, request/accepted/cancelling/submitted의 의미, legacy fallback·정화·원본 content/details 불변성을 검사합니다. `/subagents` 선택·details·취소 확인/알림과 기존 doctor 집중 테스트는 UI가 실행/취소/승인 권한을 만들지 않는지도 확인합니다. `card-click-routing.test.ts`는 설치된 Pi의 실제 fullscreen layout·raw SGR decoder·gesture/선택·OSC 8 우선순위·native wrapper dispatch를 사용합니다. terminal I/O와 render scheduling은 대체하되 `renderNow()`로 변경된 viewport를 동기적으로 다시 그립니다. 짧은 결과의 전체/짧은 ID 전환, 단일 클릭과 drag의 구분, custom 결과/보고·widget·독립 inline/일반 expander의 **안정된 본문 단어 시작점**(한 글자 단어 포함)에서 중간 reset 없는 raw SGR 두 번/세 번 클릭의 press/release 선택 텍스트와 펼침 상태, wheel의 ScrollView 전달, 실제 inline Markdown 링크, 인접 interactive control과 widget의 보이는 slot만 클릭되는 경계를 검사합니다. 선택 anchor에서 release할 때 Pi가 dispatch하는 `clickCount > 1`인 click은 package의 세 passive expander에서 거부합니다. handled no-op도 host가 선택을 지우므로 사용하지 않습니다. native 도구 안에서는 enclosing `MouseRegion`의 펼침 fallback이 거부된 click을 처리하고 선택을 지울 수 있습니다. 일반 expander와 실제 foreground inline 결과를 native 셸로 감싼 테스트는 이전 제목 전용 본문 거부와 수정 후의 선택 trace가 같은지 확인합니다. 이 inherited host 제약을 package에서 고쳤거나 모든 도구 선택을 보존한다고 주장하지 않습니다. widget 밖의 전체 누락 건수 표시는 펼침 버튼으로 바꾸지 않습니다. private host 진입점을 쓰는 offline 회귀이며 실제 terminal 마우스/키 입력, provider 응답, live multiplexer acceptance 또는 전체 CI를 대신하지 않습니다. 중첩 `select`/`confirm`/`input`/`editor` 및 inline `custom()` dialog stack 복구는 host 소유 UI이므로 별도 구현이나 중복 fake 검사를 추가하지 않습니다. 실제 TUI에서 두 dialog를 겹쳐 열고 위 dialog를 닫았을 때 이전 dialog·focus가 복원되고 양쪽 promise가 완료되는 smoke는 수동 검증 범위이며, 이 offline 회귀에서 실행했다고 주장하지 않습니다. 필수 최종 gate는 여전히 `bun run ci`입니다.

### Exact leaf steering 집중 검증

부모가 생성한 같은 leaf ID를 report/status/steer에서 공유하며, 병렬·체인은 명시적 현재 `childId` 없이 전송하지 않습니다. 다음 검사는 기존 인증 socket의 activity/abort 경계, exact leaf/handle 교체·종료·세션 race, 32행/64 KiB projection omission과 native picker의 single/parallel 입력·취소·fresh 검증을 확인합니다. 각 파일은 별도 process에서 실행합니다.

```bash
bun test --max-concurrency 1 test/core/subagent-steering.test.ts
bun test --max-concurrency 1 test/runtime/lifecycle-socket.test.ts
bun test --max-concurrency 1 test/runtime/inline-steering-bridge.test.ts
bun test --max-concurrency 1 test/integration/steering-boundary-host.test.ts
bun test --max-concurrency 1 test/entrypoint/parent-report-fanout.test.ts
bun test --max-concurrency 1 test/entrypoint/subagents-ui.test.ts
```

이는 provider/live terminal·실제 multiplexer 검증이 아니며, native TUI key/focus smoke는 실행했다고 주장하지 않습니다. 필수 최종 검증은 clean source sandbox의 `bun run ci`입니다.

## 개발 의존성

클린 체크아웃에서도 `bun install --frozen-lockfile`만으로 타입 체크에 필요한 Pi API 패키지와 `typebox`를 설치합니다. Pi 개발 의존성은 exact `1.5.1`이고 lockfile이 실제 설치 버전을 고정하며, `typebox`는 exact pin합니다. `tsconfig.json`은 형제 Pi 설치 경로에 의존하지 않습니다.

Pi 관련 peer dependency는 host 설치를 막지 않도록 `"*"`로 유지합니다. interactive pane 실행에 필요한 Pi `>=0.80.10`은 peer range가 아니라 runtime version policy로 검사합니다.

## 다이어그램 렌더링

Mermaid 원본과 렌더링 결과는 `docs/diagram/`에 함께 둡니다. SVG와 2x PNG는 모두 흰색 배경으로 생성합니다.

```bash
for src in docs/diagram/*.mmd; do
  stem="${src%.mmd}"
  bunx @mermaid-js/mermaid-cli \
    -p docs/diagram/puppeteer-config.json \
    -c docs/diagram/mermaid-config.json \
    -i "$src" -o "$stem.svg" -b white
  bunx @mermaid-js/mermaid-cli \
    -p docs/diagram/puppeteer-config.json \
    -c docs/diagram/mermaid-config.json \
    -i "$src" -o "$stem.png" -b white -s 2
done
```

## 프로젝트 구조

```text
index.ts                    — Pi 패키지 manifest가 참조하는 확장 진입점
src/core/                   — 에이전트 발견, 신뢰/경로 검사, 스키마, 체인 헬퍼, 이벤트 파싱, 공통 타입
src/runtime/                — 자식 runner, process-local scheduler와 durable tree permit/source ownership, cmux/tmux/Herdr/Herdr Core adapter, one-shot `pane-launch-broker.mjs`, 공통 interactive-pane backend, child bridge, lifecycle/broker protocol, session tail, inline 경로
src/integration/            — `pi-cmux` 연동과 shared V2 root-only presence producer
src/ui/                     — subagent 도구 호출·결과와 부모 보고 custom message의 TUI 렌더링
test/core/                  — 발견, 신뢰, 메타데이터, 체인 동작, 공통 타입 단위 테스트
test/runtime/               — runner, cmux/tmux/Herdr/Herdr Core backend/bridge/protocol/reaper, 인증 전파, CLI 파싱 테스트
test/integration/           — presence producer, fake-adapter e2e 같은 통합 테스트
test/ui/                    — src/ui/ TUI 렌더링 테스트
test/entrypoint/            — 공개 확장/도구 진입점 계약 테스트
test/acceptance/            — opt-in live/package acceptance와 성능 벤치마크 harness
test/fixtures/              — cmux/tmux control 프로토콜과 layout 계약, 성능 baseline/live 등 고정 JSON fixture와 acceptance 전용 parent 헬퍼 스크립트 (`package.json`의 files와 여러 설계 문서가 직접 참조)
test/helpers/               — cmux control socket 관련 runtime 단위 테스트가 공유하는 fake server 헬퍼
test/release/               — package pack/release 스모크 테스트
docs/                       — 주제별 문서
docs/diagram/               — Mermaid 원본, 흰색 배경 SVG와 2x PNG
docs/guidelines/            — 문서와 에이전트 지침 작성 가이드
```

루트 `index.ts`는 의도적으로 그대로 둡니다. `package.json`의 Pi 패키지 manifest가 이 파일을 확장 진입점으로 참조하기 때문입니다. 내부 모듈은 `src/` 아래에 있고, 테스트는 같은 core/runtime 구분을 `test/` 아래에서 따릅니다.

## 개발 설계 문서

- [`cmux-pi-tui-design.md`](./cmux-pi-tui-design.md) — legacy Zellij bridge를 제거하고 cmux/tmux/Herdr 기반 실제 Pi TUI, V2 one-shot broker, session-backed result channel, Herdr fail-closed 점검, orphan/recovery 방지와 opt-in acceptance runbook을 기록한 설계와 구현 기준
- [`pi-cmux-integration.md`](./pi-cmux-integration.md) — `pi-subagent`와 `pi-cmux`의 역할 경계 및 운영 정책
- [`pi-cmux-presence-integration.md`](./pi-cmux-presence-integration.md) — shared V2 root-only presence producer, replay/privacy/authority 경계와 focused 검증
- [`pi-herdr-presence-integration.md`](./pi-herdr-presence-integration.md) — `pi-subagent` 관점의 shared V2 Herdr presence 경계와 검증 기준
- [`interactive-pane-layout-design.md`](./interactive-pane-layout-design.md) — cmux/tmux/Herdr의 구현된 `auto`/`split` layout, strict authority 경계와 정적 테스트 범위. cmux와 tmux `auto` smoke는 2026-07-20에 모두 **PASS**했으며, Herdr는 strict fake-socket/broker·protocol test 범위이고 tmux smoke는 제한된 3 top-level + parent/2 nested 범위입니다. 기존 tmux crash/reaper **PASS**는 별도 acceptance입니다.
- [`interactive-runtime-performance-design.md`](./interactive-runtime-performance-design.md) — Linux/macOS transport 설계와 구현 상태. cmux control-socket v2, private lifecycle socket, strict `CompletionRecordV3`, healthy cmux inspect polling 제거, optional events hint와 stable-minimum gated `tmux -C`가 구현됐습니다. Windows는 forced-inline입니다.
- [`pi-subagent-hot-path-performance-design.md`](./pi-subagent-hot-path-performance-design.md) — transport 설계 다음에 읽는 companion 문서. Phase 0A cache/preflight/UI/fork·async I/O, hardened lease, Phase 5 scheduler, Phase 6 exact tail/signature와 conservative Phase 7 reaper와 managed-child opt-in profile이 구현됐고 managed-child default 전환은 남아 있습니다.
- [`pi-081-usage-accounting-design.md`](./pi-081-usage-accounting-design.md) — Pi 0.81 foreground assistant/tool/summary usage persistence, interactive verified-final replay와 advisory preview의 구분, provider-backed installed-Pi acceptance, background completion usage 회계의 명시적 비목표
- [`tmux-window-naming-design.md`](./tmux-window-naming-design.md) — 구현된 stable tmux child window label, strict V2/V3 전달과 legacy recovery 경계; 2026-07-27 isolated title/window smoke는 PASS했지만 production broker 다중 child naming live scenario는 아직 주장하지 않음

성능 설계에서 정상 run의 cmux backend `inspect()` polling 제거는 **Phase 2** 범위이고, gated `tmux -C` run의 polling 제거는 **Phase 3** 범위입니다. healthy lifecycle 경로의 주기 polling은 제거됐으며, durable completion, 약 2초 parent lease/child lease check, degraded/final exact inspection, startup reaper와 exact-target cleanup은 유지합니다.

이 문서는 구현 의도와 후속 평가 항목을 설명하며, 현재 동작의 최종 source of truth는 코드와 테스트입니다.

## 문서 작성 방식

`docs/guidelines/`의 progressive disclosure 접근을 따릅니다.

- `README.md`는 짧고 신호가 높은 진입 문서로 유지합니다.
- 자세한 동작은 주제별 문서에 둡니다.
- 전체 구현 목록보다 안정적인 개념을 우선합니다.
- 예외를 추가하기보다 모순을 제거합니다.
- 중복된 명령 목록은 최소화하고 `package.json`과 맞춥니다.

### Herdr 테스트 경계

Herdr `v0.9.5`의 bundled API schema는 설치된 `v0.9.3`·`v0.9.4`와 전체가 동일하며 protocol은 **22**입니다. 각 바이너리의 `herdr api schema --json | jq -S . | sha256sum` 결과는 `9e2af207e9aa8183d4aeca5fde9cc48e7909bb40cdbd7cf21608a6d3ea78075b`입니다. 이 비교는 기존 protocol 19/20/22 허용 목록이나 호출 계약을 바꾸지 않습니다. schema 일치는 실제 `v0.9.5` 서버에서의 allocation·focus·cancel·metadata 동작 통과를 의미하지 않으며, 기존 protocol-19 smoke의 증거 범위도 넓히지 않습니다. 설치 바이너리의 `herdr --version`과 실행 서버의 `herdr status server`는 별도로 확인하고, 사용자 승인 없이 서버 재시작·handoff를 실행하지 않습니다.

기존 Herdr (`herdr-pane`) 테스트에는 fake owner-only Unix socket을 사용하며 live mutating Herdr acceptance test는 실행하지 않습니다. 집중 검증 근거는 `bun test test/runtime/herdr.test.ts test/runtime/pane-launch-broker.test.ts test/runtime/interactive-reaper.test.ts test/runtime/runner-interactive.test.ts test/runtime/run-protocol.test.ts`입니다. protocol 19/20/22 workspace-scoped `layout.apply` 한 번(`tab_id` 없음, `focus: false`, root direct wrapper argv), strict `layout_apply.layout.root` 뒤의 `pane.get` terminal binding, `agent.get`/bounded `agent.wait`/single `agent.focus`, `pane.report_metadata`, 조용한 gate rejection, auto에서 `pane.send_text`와 parent mutation을 사용하지 않는 동작을 다룹니다. terminal `present|absent|unknown`, socket 교체와 legacy record fail-closed도 검증합니다. 현재 smoke는 non-mutating protocol-19 `agent.get`/`agent.wait`뿐이며 live focus 또는 metadata mutation을 주장하지 않습니다.

### Herdr Core 테스트 경계

[Herdr Core](./configuration.md#herdr-core)의 집중 검증: `bun test test/runtime/herdr-core.test.ts`. owner-only 가짜 Core socket과 실제 staged broker 프로세스로 관리 identity, 정확한 parent/child, gate, startup 환경 제거, ID처럼 보이는 alias 거부, PID/start 기반 정리, allocation 응답 유실 시 recovery를 검증합니다. 실제 Core를 확인할 때는 별도 임시 `HOME`/`XDG_*`/`HC_SOCKET`으로 서버를 격리하고, 기존 Core 소켓·프런트엔드·provider는 사용하지 않습니다.

## 자동 CI 호환성 매트릭스

push와 pull request의 일반 CI는 provider 인증 정보, provider 요청, live multiplexer 또는 macOS fixture를 사용하지 않는다. 각 Bun/Pi lane은 core, Phase 0, reaper, session-tail heavy의 네 독립 matrix runner를 사용하며 core 두 lane은 isolated stage 전에 typecheck도 수행한다. 모든 runner는 selected Pi graph verifier, ephemeral compatibility restore, `bun pm pack --dry-run`, lifecycle script 없는 격리 temporary consumer registration smoke를 유지한다. smoke는 `KIRO_API_KEY`를 제거하고 `PI_OFFLINE=1`을 설정한다. aggregate job은 matrix 결과가 `success`가 아니면 실패한다. stage 종료 telemetry는 schema와 8 KiB bound를 artifact upload 전에 검증하며, allowlist JSON(결과, duration, Bun, OS/arch, CPU/메모리/filesystem capacity, observed owned-process CPU/RSS/I/O)만 upload한다. environment, command argument, hostname, raw stdout/payload 및 raw JUnit XML은 저장하거나 upload하지 않는다. validation은 non-hidden report directory의 exact one-file JSON manifest만 `GITHUB_OUTPUT`에 기록하고 upload는 그 exact path만 사용한다. root의 extra entry, subdirectory, symlink, non-JSON 또는 unexpected filename은 거부한다. raw JUnit directory는 mkdtemp `(dev,ino)`와 report identity를 재확인한 경우에만 삭제하며 replacement는 retain한다. output은 existing non-symlink directory 아래 exclusive temporary file과 atomic non-replacing publication으로 쓴 뒤 directory identity를 재확인한다. Node에는 descriptor-relative `openat` API가 없으므로 attacker-controlled filesystem에 대한 완전한 race-free 보장은 제공하지 않는다. live tmux/cmux acceptance는 계속 [`live-acceptance.yml`](../.github/workflows/live-acceptance.yml)의 수동 `workflow_dispatch` gate에만 남는다.

| lane | Bun | Pi development graph | install |
| --- | --- | --- | --- |
| locked baseline | 최신 stable (`>=1.4.2`) | 선언된 모든 `@earendil-works/pi-*` devDependency의 1.5.1 lockfile 해석 | `bun install --frozen-lockfile` |
| current compatibility | 최신 stable (`>=1.4.2`) | 여덟 `@earendil-works/pi-*` 패키지의 exact `1.11.0` 임시 graph | `bun install --no-save` |

각 lane의 repository 설치 graph verifier는 Bun hoisted link와 `.bun` store의 nested symlink를 재귀 순회해 설치된 모든 `@earendil-works/pi-*`를 이름별 exact mapping과 대조한다. locked baseline mapping은 `1.5.1`, compatibility mapping은 `1.11.0`이며, 두 mapping은 실제 발행된 `agent-core`, `ai`, `codemode`, `coding-agent`, `mcp`, `schema`, `telemetry`, `tui` 여덟 Pi 패키지만 포함하며 Pi 1.2 runtime에서 제거된 `@earendil-works/chord`와 obsolete `client`/`protocol`을 요구하지 않는다. 선택된 mapping의 모든 package는 정확한 버전으로 설치되어야 한다. 별도로 tarball smoke의 격리 consumer는 wildcard 또는 transitive drift를 막는 결정적 호환성 harness로서 선택된 전체 exact Pi graph와 선언된 non-Pi peer를 의도적으로 주입한다. 이는 최소 peer 설치를 증명하는 검사가 아니다. compatibility lane은 optional peer의 `*`를 해석에 맡기지 않고 임시 `package.json`에 선택된 여덟 Pi 개발 패키지를 exact `1.11.0`으로 지정한다. 검증 뒤 원본 manifest를 복구하고 manifest와 lockfile에 변경이 남지 않았는지 검사한다. 두 lane 모두 실제 Bun 버전을 `setup-bun`이 출력한 해석된 버전과 대조하고 최소 `1.4.2` gate를 통과한 뒤, Bun 버전과 `cc`의 위치·버전을 로그로 확인한다. 수동 live acceptance의 Bun 설정도 최신 stable과 같은 최소 버전 gate를 사용한다. 이 매트릭스는 hosted CI에서 구성되는 자동 검증이며, 여기서 로컬 재설치·다운로드나 provider/live acceptance를 실행한 증거는 아니다.

retained Phase 0/7 fixture의 strict current-source verifier는 의도적으로 일반 CI에 포함하지 않는다. unit CI는 synthetic evidence로 source-binding 비교 로직만 다룬다. `benchmark:phase0:live:verify`와 `benchmark:phase7:verify`는 opt-in strict evidence gate로 남으며, source 변경 뒤 historical fixture hash를 자동 갱신하지 않는다. 따라서 retained fixture는 현재 worktree의 새 성능 측정 증거가 아니다.
