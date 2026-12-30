# Feature status / 요청 기능 현황

This page covers **Windows 0.5.0** and the [0.5.1 release candidate](releases/v0.5.1.md). See the [release record](releases/v0.5.0.md) for build, publication and installation checks.

**Windows 0.5.0**과 [0.5.1 배포 후보](releases/v0.5.1.md)의 기능과 한계를 정리했습니다. 빌드·게시·설치 검증 상태는 [릴리즈 기록](releases/v0.5.0.md)을 확인하세요.

Earlier release records / 이전 릴리즈 기록 · [0.3.8](releases/v0.3.8.md) · [0.3.7](releases/v0.3.7.md) · [0.3.6](releases/v0.3.6.md) · [0.3.5](releases/v0.3.5.md) · [0.3.4](releases/v0.3.4.md) · [0.3.3](releases/v0.3.3.md) · [0.3.2](releases/v0.3.2.md) · [0.3.1](releases/v0.3.1.md)

## 0.5.1 배포 후보 / Release candidate

아래 기능은 0.5.1 배포 후보에서 사용할 수 있습니다. 공개된 0.5.0의 기능은 다음 절을 참고하세요.

| 기능 | 동작과 제한 |
| --- | --- |
| 겹침 검수 목록 | 화자 구분 결과에서 자동 생성합니다. 보류·완료·선택 추가를 저장하며 화자 활동만 검출된 부분도 확인합니다. |
| 다음 구간 미리 분석 | 직접 켜면 다음 0.25초 이상 2인 구간 한 개를 준비합니다. 짧은 반응·3인 이상·이전 프로젝트 추정 구간은 목록에서 개별 검수합니다. |
| 두 사람 음성 분리 | 로컬 CPU에서 SepFormer 8 kHz와 MossFormer2 16 kHz 중 선택합니다. [한국어 비교와 한계](OVERLAP-EVALUATION.md)를 참고하세요. |
| 재전사와 인물 연결 | 로컬 Whisper가 만든 문장 중 중복·유사·문맥 후보를 구분하고, 등록한 목소리와 발화 시각으로 [인물 후보](SPEECH-TOOLS.md#인물을-연결하는-근거)를 표시합니다. 선택해 추가한 자막은 미검수 상태입니다. |
| 프로젝트 호환 | 0.5.0 프로젝트를 열 수 있습니다. 새 검수 목록이 있으면 **내보내기 → 0.5.0용 사본 저장**으로 구버전용 파일을 만들 수 있습니다. 진행 상태는 일반 프로젝트 JSON에 저장합니다. |
| 장시간 재생 | [재생선·파형·스크롤](PLAYBACK-051.md)을 최적화했습니다. 실제 비용은 코덱, 트랙 수, 화면 크기와 PC 부하에 따라 달라집니다. |

## 0.5.0 changes / 0.5.0 변경

| Workflow / 작업 | What you can do / 사용 범위 | Limits / 제한 |
| --- | --- | --- |
| [Review](UTTERANCE-REVIEW.md#긴-작업을-나누어-진행하기) / 검수 | Filter by reason or speaker, take 20 at a time or 10 minutes, defer and resume. / 사유·인물별로 20개 또는 10분 단위 검수, 보류 및 이어서 편집 | Deferrals travel in JSON. Resume positions stay on this device for up to 25 projects. / 보류 상태는 JSON에 저장하고 위치는 기기에 최대 25개까지 기억합니다. |
| [Speakers](UTTERANCE-REVIEW.md#원본-연결과-검수) / 화자 | Listen and choose a detected person even without a recommendation. / 추천이 없어도 활동 후보를 듣고 한 명을 직접 배정 | Overlap measures time. Several speakers can overlap at once. / 동시 발화 시 중첩 비율 합계는 100%를 넘을 수 있습니다. |
| [Long media](LONG-MEDIA-TIMELINE.md) / 긴 영상 | Drop a file, cancel reconnection, zoom to 5 seconds or a caption, move the timeline independently. / 파일 끌어놓기, 연결 취소, 5초 보기와 자막 맞춤, 독립 스크롤 | File checks still read data. High resolution waveforms load on demand. / 원본 확인은 파일을 읽습니다. 상세 파형은 요청 시 불러옵니다. |
| [Word cuts](UTTERANCE-REVIEW.md#단어-수정과-컷-영상-저장) / 단어·컷 | Right-click a timed word, preview a split, export edited SRT or MP4. / 단어 우클릭, 분할 결과 확인, 편집본 SRT·MP4 저장 | A cut skips time on every track. MP4 requires the source video. / 컷은 모든 트랙에 적용되며 MP4에는 영상 원본이 필요합니다. |
| [Utterances](UTTERANCE-REVIEW.md#첫-음절과-말끝-확인) / 발화 | Compare the start and end by ear and export cue JSON for an external tool. / 앞뒤 경계를 듣고 비교, 외부 도구용 구간 JSON 저장 | Up to 30 seconds per cue. The JSON contains no audio. / 한 구간 최대 30초, JSON에는 음성이 들어가지 않습니다. |

## 0.3.8 changes / 0.3.8 변경

| Workflow / 작업 | What you can do / 사용 범위 | Limits / 제한 |
| --- | --- | --- |
| [Subtitles](USER-GUIDE.md#4-자막인물타임라인-편집) / 자막 | Save SRT immediately, omit speaker names or apply cuts to SRT and ASS without rendering. / 상단 SRT 저장, 이름 없는 대사만 저장, 영상 없이 컷 적용 SRT·ASS 출력 | The header uses source time. A cut through a word needs review. / 상단 SRT는 원본 시간 기준이며 단어 중간을 자르면 검수가 필요합니다. |
| [Words and transcript](../src/components/WordEditor.tsx) / 단어·대본 | Replay, correct timing, select across captions, review fillers and pauses, or retry recognition. / 구간 반복, 단어 시각 수정, 여러 자막 선택, 추임새·발화 공백 검토, 선택 재인식 | Requires matching word times. Retranscription uses one caption, 0.1–30 s and a prepared local Whisper or Cohere model on CPU. / 단어 편집은 원문과 맞는 시각이 필요합니다. 재인식은 한 자막 안의 0.1~30초, 준비된 로컬 Whisper·Cohere와 CPU를 사용합니다. |
| [Preview](../src/components/usePreviewProxy.tsx) / 미리보기 | Reuse a 720p copy and scroll a long transcript continuously. / 720p 사본 재사용과 긴 대본 연속 스크롤 | First conversion uses disk and processes the full video. Analysis and export use the original. / 첫 변환에 원본 전체 처리와 디스크 공간이 필요합니다. 분석과 출력은 원본을 씁니다. |
| [Styles and timeline](CAPTION-STYLE-ZOOM.md) / 스타일·타임라인 | Apply presets, drag text into nine positions and snap caption edges to words. / 프리셋, 드래그로 9개 위치 선택, 단어 경계 맞춤 | Word selection on the timeline starts at 2×. SRT stores plain text and timing. / 타임라인 단어 선택은 2배부터 지원합니다. SRT는 글자와 시간만 저장합니다. |
| [Video](USER-GUIDE.md#5-간단한-컷과-출력) / 영상 | Test up to ten seconds. Burn standard or timed subtitles into MP4, including portrait output. Use a saved mix or local Demucs on a single track. / 최대 10초 시험 출력, 일반·단어 효과 자막을 입힌 가로·세로 MP4, 저장한 믹스 또는 단일 트랙 Demucs | Demucs processes the entire source even for tests. Automatic GPU encoding can fall back to CPU. / Demucs는 시험 출력도 원본 전체 트랙을 처리합니다. GPU 자동 선택 시 실패하면 CPU로 재시도합니다. |
| [EDL and XML](../src/editDecision.ts) / 컷 목록 | Export cuts at the source frame rate. / 원본 프레임률 기준 컷 내보내기 | Relink media with starting timecode zero. Premiere import remains unverified. / 원본 재연결과 시작 타임코드 0을 가정합니다. Premiere에서의 실제 가져오기는 미검증입니다. |

## 0.3.7 changes / 0.3.7 변경

| Change / 변경 | Source status / 소스 상태 | Actual scope / 실제 범위 |
| --- | --- | --- |
| Large video import / 대용량 영상 가져오기 | Electron and FFprobe benchmark / Electron·FFprobe 실측 | The Windows app copies the selected file to its cache and calculates SHA-256 in one read. Median registration time was 4.35 → 0.69 seconds on one Windows PC in three runs per path with a synthetic 512 MiB MP4. / 선택 파일을 한 번 읽어 캐시에 복사하며 SHA-256을 계산합니다. 같은 Windows PC에서 512 MiB 합성 MP4를 각 방식으로 세 번 등록했을 때 중앙값은 4.35초 → 0.69초였습니다. |
| Demucs vocal enhancement / Demucs 보컬 강화 | Real model and preview checked / 실제 모델·미리듣기 검증 | Optional local preprocessing with original/processed audio comparison. The model takes about 319 MiB and is prepared once. / 선택형 로컬 사전처리이며 원음과 처리음을 비교할 수 있습니다. 약 319 MiB 가중치를 처음 한 번 받습니다. [Demucs setup](VST-CHAIN.md#demucs-보컬-강화) |
| Cohere Transcribe 2 and Nano / Cohere Transcribe 2·Nano | Real offline inference and mocked cloud transport / 실제 오프라인 추론·API 모의 검사 | Offline file transcription with word timing after separate runtime/model preparation. The optional API mode requires a key and audio-upload consent. / 실행환경과 모델을 준비하면 파일을 오프라인으로 전사하고 단어별 시간을 생성합니다. API 경로는 키와 음성 전송 동의가 필요합니다. [Model setup](MODEL-SETUP.md#cohere-transcribe-2-로컬-준비) |

## 0.3.6 changes / 0.3.6 변경

| Change / 변경 | Source status / 소스 상태 | Actual scope / 실제 범위 |
| --- | --- | --- |
| Flexible split/merge / 유연한 나누기·합치기 | Implemented / 구현 | Preview cursor/playhead splits with editable boundary time; merge consecutive captions with spacing and explicit mixed-speaker choice; one Undo restores the edit. Hidden intervening captions and stale previews are protected / 커서·재생 시점 분할 미리보기와 시간 조절, 연속 자막 병합·문구 연결·다른 인물 명시 선택, 한 번의 실행 취소, 숨겨진 중간 자막·오래된 미리보기 보호 |
| Subtitle fonts and effects / 자막 글꼴·효과 | Implemented; local render checked / 구현·로컬 렌더 확인 | Named installed fonts, outline width/color and independent shadow color/blur/offset. Project/ASS preserve settings; SRT is plain; YTT uses limited approximations. Fonts are not embedded / 설치 글꼴 이름·획 두께/색상·그림자 색상/흐림/거리, 프로젝트·ASS 저장, SRT 평문·YTT 제한 근사, 글꼴 미포함 |
| Timeline ratios 1–64× / 1~64배 확대 | Implemented; synthetic App checked / 구현·합성 앱 확인 | Keeps a visible playhead or viewed source center; millisecond ruler labels where needed; viewport-sized density canvas with bounded overscan. No new frame snap or automatic alignment / 보이는 재생 위치 또는 구간 중심 유지·필요시 밀리초 눈금·보이는 영역과 제한 여유만 그리기, 프레임 스냅·자동 정렬 추가 아님 |
| Project vocabulary / 프로젝트 사전 | Implemented / 구현 | Saves proper names/game terms with the project and passes validated hints to supported engines; does not replace existing captions or guarantee recognition / 고유명사·게임 용어 저장·지원 엔진 힌트 전달, 기존 자막 자동 치환·인식 보장 없음 |
| Confirmed-voice candidates / 확인한 목소리 후보 | Beta / 베타 | Explicitly registered and listened-to references rank unassigned solo speech; selected apply/undo preserves wording/times. Cosine scores are not calibrated speaker probabilities / 확인·청취·등록한 기준으로 미배정 단독 발화 비교, 선택 적용/실행 취소·원문/시간 유지, 유사도는 보정된 확률 아님 |
| Selected-window separation/retranscription / 선택 구간 분리·재전사 | Experimental / 실험 | Local CPU two-source, 8 kHz English-trained separator; inspect/listen before adding candidates. Existing captions remain. The synthetic mixed English/Korean smoke did not recover the Korean phrase / 로컬 CPU·2인·8kHz 영어 학습 분리, 듣고 후보 추가·기존 자막 보존, 영한 합성 겹침 시험에서 한국어 복원 실패 |

## Historical 0.3.5 changes / 이전 0.3.5 변경

| Change / 변경 | Source status / 소스 상태 | Actual scope / 실제 범위 |
| --- | --- | --- |
| Speaker-assignment review / 미배정 화자 검토 | Implemented; synthetic browser checked / 구현·합성 브라우저 확인 | [Reason evidence, conservative boundary candidates, source playback, selected apply/undo and stale/manual-edit protection](SPEAKER-ASSIGNMENT-STRATEGY.md). Voice-reference matching and overlap recovery remain proposals; no real-audio accuracy or unassigned-rate improvement is claimed / 원인 근거·보수적 경계 후보·원음 재생·선택 적용/실행 취소·오래된 후보/수동 편집 보호. 기준 음성 비교·겹침 복원은 후속 제안이며 실음성 정확도·미배정률 개선을 주장하지 않음 |
| VST window states and focus / VST 창 상태·앞으로 가져오기 | Implemented; synthetic UI and backend tests / 구현·합성 UI·백엔드 검사 | Separates requesting, opening and visible states; allows explicit focus of the plugin window. Clear's native initialization remains about 8.09 seconds in paired local measurements; the native GUI was not verified / 요청·열림·실제 창 표시 구분과 명시적 앞으로 가져오기. Clear 네이티브 초기화는 비교 측정 약 8.09초로 여전히 느리며 실제 GUI는 확인하지 않음 |
| Repository and creator links / 저장소·제작자 링크 | Implemented / 구현 | Header logo links to the VOICESUBSEP repository; footer credit links to the LiveTrack profile / 상단 로고는 VOICESUBSEP 저장소, 하단 제작자 표기는 LiveTrack 프로필로 연결 |
| Large-project autosave / 대형 프로젝트 자동 저장 | Implemented; recovery test / 구현·복구 검사 | When a project exceeds the 8 MiB project limit, optional speaker evidence is reduced before saving and the user is told; caption text and timing remain / 프로젝트가 8MiB 제한을 넘으면 저장 전 선택형 화자 근거를 줄이고 사용자에게 알림. 자막 문장·시간은 유지 |

## 0.3.4 changes / 0.3.4 변경

| Change / 변경 | Source status / 소스 상태 | Actual scope / 실제 범위 |
| --- | --- | --- |
| Panel widths / 패널 너비 | Implemented and browser checked / 구현·브라우저 확인 | Sidebar and preview/cut panel resize independently with saved preferences, keyboard/reset and viewport clamps; narrow screens keep stacking / 설정·미리보기/컷 폭 개별 조절·저장·키보드·복원·창 크기 제한, 좁은 화면 세로 배치 유지 |
| Caption columns / 자막 표 열 | Implemented and browser checked / 구현·브라우저 확인 | Time/speaker header boundaries resize separately; text gets remaining width, review controls remain; temporary clamps preserve wide-screen preferences / 시간·인물 경계 개별 조절, 자막 잔여 폭·검수 유지, 임시 제한 후 기존 폭 복원 |
| Maximum preview fit / 미리보기 최대 맞춤 | Implemented and browser checked / 구현·브라우저 확인 | Measured available width/height, original ratio and no cropping; replaces the height slider/old saved manual height. Collapse/playback/fullscreen remain / 실측 가로·세로 안에서 비율·전체 영상 유지, 높이 슬라이더·옛 수동 높이 제한 대체. 접기·재생·전체 화면 유지 |
| Notes layout and times / 메모 크기·시간 | Implemented and browser checked / 구현·브라우저 확인 | Saved vertical resize, responsive cards, seconds/timecode input and current-time boundaries, compact empty state / 높이 조절 저장·가변 카드 배치·초/시간 코드·현재 위치 시작/종료·빈 화면 축소 |
| Original auto-reconnect / 원본 자동 재연결 | Implemented; temporary backend integration checked / 구현·임시 서버 통합 확인 | Private per-device location registry, original SHA256/size and cache-byte verification, streamed local upload when needed; changed/missing originals require reconnect. Browser File restoration/native-picker restart UI not verified / 기기별 위치·원본 해시/크기·캐시 바이트 검사, 필요 시 로컬 스트리밍 재업로드. 변경/누락 시 재연결·브라우저 File 복원 아님·파일 선택 후 앱 재시작 전체 UI 미검증 |
| Clear media state / 원본 연결 표시 | Implemented and browser checked / 구현·브라우저 확인 | Checking/connected/disconnected text and icons; a saved name alone does not mean a connected source / 확인 중·연결·미연결 글자·아이콘, 파일명만 남은 상태를 연결됨으로 표시하지 않음 |
| Connected cache protection / 연결 캐시 보호 | Implemented and React DOM checked / 구현·React DOM 확인 | Current desktop source excluded from single/bulk cleanup and reclaimable bytes; confirmation rechecks source/list changes and excludes later uploads. App UI protection only, not an external-API or multi-client playback lease / 현재 연결된 설치형 원본 단건·일괄 정리/가능 용량에서 제외, 확인 뒤 연결/목록 변경 재검사·새 업로드 제외. 앱 UI 보호이며 외부 API·여러 클라이언트 재생 예약 아님 |
| Timeline item menu / 타임라인 항목 메뉴 | Implemented and browser checked / 구현·브라우저 확인 | Caption/note right-click or Shift+F10: edit, seek, move to playhead, delete; duration/end-boundary protection and undo. Merely opening does not play / 자막·메모 우클릭/Shift+F10 편집·이동·현재 위치 배치·삭제, 길이/끝 경계·실행 취소, 메뉴 열기만으로 재생하지 않음 |
| Dense timeline clarity / 밀집 타임라인 선명도 | Implemented and browser checked / 구현·브라우저 확인 | Visible-area DPR-aware canvas at high zoom, scroll-preserving click/context selection; synthetic 8× and DPR 1.25 checked / 보이는 구간만 화면 배율에 맞춰 그리기·스크롤 보존 클릭/메뉴, 합성 8배·DPR 1.25 확인 |
| Repeated progress controls / 진행창 조작 중복 | Fixed and Electron checked / 수정·Electron 확인 | Distinct queue/details keys prevent duplicate controls and confirmation resets during polling; new jobs still reset state / 대기열/상세 키 분리로 갱신 중 조작 누적·확인 상태 초기화 방지, 다른 작업 전환 초기화 유지 |
| VST click ignored / VST 클릭 무반응 | Reproduced path fixed / 재현 경로 수정 | Preview context changes release the old lock and reject stale replies; clicked-slot status/errors are visible. Mocked API/browser regression is not proof of every installed native-window failure / 비교 입력 변경 때 옛 잠금·응답 정리, 클릭 슬롯 상태/오류 즉시 표시. 모의 API·화면 검증이며 모든 설치본 창 실패 원인 확정 아님 |
| Creator links / 제작자 링크 | Implemented / 구현 | Header logo and footer credit both linked to the creator GitHub profile / 상단 로고와 하단 제작자 표기 모두 제작자의 GitHub 프로필로 연결 |

Verification / 검증: **843 frontend + 84 Node tests**, **1,023 backend passed / 1 skipped**, web build, 42-module frozen-source match, offline runtime/shutdown, final-package integrity, source/tag CI and anonymous public-file checks passed. Local 0.3.4 installation and relaunch passed with 60 checked profile files unchanged. No fresh inference was run. [Structured evidence / 검증 기록](evidence/v0.3.4-validation.json).

프런트 **843개 + Node 84개**, 백엔드 **1,023개 통과·1개 건너뜀**, 웹 빌드·동결 소스·실행환경·최종 패키지·CI·공개 파일 검증을 통과했습니다. 로컬 0.3.4 설치·재실행을 확인했고 확인한 사용자 저장 파일 60개는 변경되지 않았습니다. 새 추론은 실행하지 않았습니다.

## Editing / 자막 편집

See the [editing guide](USER-GUIDE.md#4-자막인물타임라인-편집) for precise timing, [subtitle styles](CAPTION-STYLE-ZOOM.md) for format differences and [speech tools](SPEECH-TOOLS.md) for optional models. / [편집 안내](USER-GUIDE.md#4-자막인물타임라인-편집)에서 시간 조정 방법을, [자막 스타일](CAPTION-STYLE-ZOOM.md)에서 형식별 차이를, [음성 도구](SPEECH-TOOLS.md)에서 선택형 모델의 제한을 확인하세요.

| Request / 요청 | Status / 상태 | Actual scope / 실제 범위 |
| --- | --- | --- |
| Flexible split/merge / 유연한 나누기·합치기 | Introduced in 0.3.6 / 0.3.6 도입 | Cursor/playback split, exact whitespace, time adjustment, previous/next/consecutive selection merge, explicit mixed-speaker choice, spacing/line breaks, preview/undo, context menus, customizable shortcuts and legacy preference migration. No automatic resegmentation or audio realignment / 커서·재생 시점 분할, 공백·줄바꿈 보존, 시간 조절, 이전·다음·연속 선택 병합, 화자 직접 선택, 연결 방식, 미리보기·실행 취소, 우클릭·단축키·이전 설정 호환. 자동 재분절·음성 재정렬 없음 |
| Subtitle editor as main pane / 자막 중심 화면 | Implemented / 구현 | Subtitle focus leaves quick extraction and SRT available. Show all panels to return to the media and speaker settings. / 자막 집중 중에도 자막 추출과 SRT를 사용할 수 있습니다. 전체 패널 보기로 원본과 인물 설정을 다시 엽니다. |
| Preview sizing / 미리보기 크기 | Automatic since 0.3.4 / 0.3.4부터 자동 맞춤 | The old height slider was replaced by automatic fitting. Adjust the panel width, collapse or expand the preview. / 기존 높이 슬라이더는 자동 맞춤으로 바뀌었습니다. 패널 폭 조절, 접기, 전체 화면 보기를 지원합니다. |
| Light/Dark and clear Language control / 라이트·다크·Language 표시 | Implemented in 0.3.1 / 0.3.1 구현 | Explicit device-persisted theme, native controls follow theme; interface language visibly labeled separately from ASR language / 기기에 기억하는 테마 직접 선택·기본 선택 목록 반영, 화면 언어와 음성 언어 구분 |
| Timeline click → caption and playback / 타임라인 클릭→자막·재생 | Implemented / 구현 | Seeks, selects and reveals caption; playback requires connected original media / 시간 이동·자막 선택·스크롤, 재생에는 원본 연결 필요 |
| Personal shortcuts / 개인 단축키 | Implemented in 0.3.3 / 0.3.3 구현 | F1 hub, command search, assign/unassign/defaults, conflicts/reserved-key validation, device persistence. Space/undo/5-second/caption navigation defaults; text, IME, dialogs and button activation protected / F1 검색·변경·해제·기본값·충돌/예약 키·기기 저장. Space/실행취소/5초/자막 이동, 입력·IME·대화상자·버튼 고유 동작 보호 |
| Playback follow and clearer cuts / 재생 따라가기·컷 조작 개선 | Implemented in 0.3.3 / 0.3.3 구현 | Current caption centers during playback and paused seeking without changing selection/filter or seeking on its own. Editing, IME and dialogs suspend follow; manual reading pauses it for four seconds. IN/OUT timecodes, bounded audition and separate exclusion review / 재생·일시정지 이동의 현재 자막 중앙 표시, 선택·필터 보존·자동 시간 이동 없음. 입력·IME·대화상자 중 중지, 직접 읽기 후 4초 일시중지. IN/OUT 시간·구간 재생·제외 검토 분리 |
| Timeline name editing / 타임라인 이름 편집 | Implemented in 0.3.3 / 0.3.3 구현 | Edit names beside lanes; Enter/blur saves once, Escape cancels, undo restores project-wide names without seeking / 트랙 옆 이름 수정·Enter/바깥 클릭 저장·Escape 취소, 실행 취소로 프로젝트 전체 이름 복원·재생 이동 없음 |
| Completed result clarity / 완료 결과 정리 | Implemented in 0.3.3 / 0.3.3 구현 | Last draft and processing notes start collapsed under Details; counts, JSON/source checks and apply remain visible. Running/failure/cancellation remain visible; Korean draft Han highlighting does not rewrite text / 마지막 초안·처리 안내는 상세 보기로 접고 개수·JSON·원본 확인·적용은 표시. 진행·실패·취소는 숨기지 않고 한국어 초안 한자는 원문 수정 없이 확인 표시 |
| Exact transcript jump and renewed review / 정확한 발언 선택·수정 후 재검수 | Implemented in 0.3.2 / 0.3.2 구현 | Transcript jumps carry caption IDs, so overlapping same-start turns select the requested cue. Text/speaker changes clear reviewed and add manual-edit review; time changes add timing review. No-op/style-only edits preserve review / 동일 시작 시각도 자막 ID로 선택. 내용·화자 변경은 수동 수정, 시간 변경은 시간 검수 표시·검수 완료 해제. 실제 변경 없음·스타일만 수정은 유지 |
| Correct original after project reopen / 재열기 때 올바른 원본 | Implemented in 0.3.2 / 0.3.2 구현 | Saved SHA256 + byte count, streamed server upload; identical renamed content preserves cuts. Different content needs explicit new-project confirmation; legacy identity-free projects require first-binding confirmation. Bound render inputs are rehashed before rendering / SHA256·바이트 수 저장·서버 스트리밍, 이름이 달라도 내용 일치 시 컷 유지. 다른 내용은 새 프로젝트 확인, 기존 식별 정보 없는 프로젝트는 첫 연결 확인. 렌더 직전 실제 파일 재검증 |
| Names, colors, individual styles / 인물 이름·색·개별 스타일 | Implemented / 구현 | Speaker defaults and individual cue overrides; ASS preserves styles, plain SRT does not / 인물별 기본값·개별 자막 덮어쓰기, ASS 스타일 전달·SRT는 글자와 시간만 |
| Fullscreen / 전체 화면 | Implemented with fallback / 대안 포함 구현 | Native request with in-app expanded fallback; embedded-browser native fullscreen is not guaranteed / 네이티브 요청 실패 시 앱 안 확대 |
| Editing notes on timeline / 편집 메모·타임라인 | Implemented / 구현 | Timed point/range, category, completion and jump-to-card / 시점·범위·분류·완료·메모 카드 이동 |
| Audio files MP3/M4A/etc. / 음성 파일 | Implemented / 구현 | FFmpeg/FFprobe analysis; browser preview depends on codec support / 오디오 분석 지원, 미리보기는 브라우저 코덱에 따름 |
| Large source-media upload / 큰 원본 업로드 | 0.3.2 removes fixed cap / 0.3.2 고정 상한 제거 | No application byte cap for raw media; retired MAX_UPLOAD_BYTES ignored. Disk spool, 1 MiB copy/hash blocks, invalid-media rejection and failure cleanup remain. Real free space/filesystem constraints and separate JSON/live/provider limits still apply / 원본 파일 고정 바이트 상한·옛 환경변수 제한 제거. 디스크 임시 저장·1MiB 복사/해시·미디어 검사·실패 정리 유지. 실제 여유 공간·파일시스템과 JSON/라이브/API 별도 한도 유지 |
| Simple cuts and actual output / 간단 컷·파일 출력 | Implemented / 구현 | Non-destructive exclusions, kept-range preview, MP4/WAV/MP3/M4A rendering and output-time SRT/notes / 원본 보존 제외·미리보기·렌더·편집본 시간 자막과 메모 |
| Audio track mixing / 여러 파일·트랙 합치기 | Implemented / 구현 | Up to 16 file/OBS tracks, gain/offset/mute/limiter, project cuts, WAV/MP3/M4A/MP4 and history. Individual/solo previews extract the selected stream for up to 10 seconds and show pre-limiter/playback sample peaks. No whole-file true-peak guarantee, drift correction or VST mix rendering / 최대 16트랙·음량·시간 이동·음소거·리미터·컷·출력·이력, 선택 OBS 스트림 개별/솔로 최대 10초·샘플 피크. 전체 true-peak·드리프트·VST 믹스 없음 |
| Automatic edits / 자동 편집 | Review required / 검토 후 적용 | Filler and pause candidates need confirmation. A gap may contain unrecognized speech. No Premiere plug-in or clip rearrangement. / 추임새·공백 후보는 확인 후 적용합니다. 공백에 미인식 발화가 있을 수 있습니다. Premiere 플러그인·클립 재배열은 지원하지 않습니다. |
| Undo, bulk editing, search/replace / 실행 취소·일괄 수정·치환 | Implemented; 0.3.1 continuous list / 구현·0.3.1 연속 목록 | Bounded undo, literal replacement and review navigation. 0.3.1 removes 100-row pages; captions/transcripts scroll continuously while only nearby rows are drawn. Bulk filtered selection and full exports include off-screen content / 실행 취소·문자열 치환·검수 이동. 0.3.1은 100행 페이지 대신 연속 스크롤·주변 행 표시, 필터 전체 선택·출력에는 화면 밖 내용 포함 |
| New project retains names / 새 프로젝트 이름 잔존 | Main reset fixed / 주요 경로 수정 | New/open project changes reset session/undo. Old job results cannot silently apply to another project. The sample-project action was removed in 0.3.3 / 새 프로젝트·열기 전환 시 세션·실행 취소 분리, 다른 프로젝트 결과 자동 적용 없음. 샘플 프로젝트 조작은 0.3.3에서 제거 |
| Expected one speaker shows two / 예상 1명인데 두 인물 | Display fixed; explicit correction / 표시 수정·명시적 보정 | Sidebar uses assigned speakers; interview/report participants come from captions/evidence. Expected count does not silently merge distinct existing identities; explicit merge supports undo / 실제 배정·근거의 인물만 표시. 예상 수 변경으로 임의 통합하지 않고 명시적 통합·실행 취소 제공 |
| Unused speaker choices / 미사용 인물 선택지 | Implemented in 0.3.1 / 0.3.1 구현 | Assignment/filter/bulk selectors retain expected preparation entries plus every assigned identity; unused entries outside that count are hidden without deleting saved names/styles / 배정·필터·일괄 선택기는 예상 인원과 실제 배정 인물을 유지, 인원 밖 미사용 항목은 숨기고 저장 이름·스타일은 보존 |
| App and internal icons / 앱·내부 아이콘 | Implemented / 구현 | Shared brand asset, favicon and Windows icon; OS icon cache can affect display / 브랜드·파비콘·Windows 아이콘 통일, OS 캐시 영향 가능 |
| YouTube styled CC / YouTube 스타일 CC | Implemented in 0.3.2 / 0.3.2 구현 | SRV3/YTT speaker-name color and cue styles, original/edited time with cut-evidence guards. No automatic upload, verified YouTube rendering, karaoke or animation. YTT is absent from YouTube's public format list; see [format boundary / 형식 한계](YOUTUBE-CAPTIONS.md) / 인물 이름색·자막 스타일, 원본/편집본 시간·컷 근거 검사. 자동 업로드·실제 YouTube 표시 검증·노래방·애니메이션 없음 |

Sources / 근거: [App](../src/App.tsx), [editor layout](../src/workspace-layout.css), [speaker operations](../src/speakerOperations.ts), [fullscreen](../src/components/useMediaFullscreen.ts), [rendering](../backend/voicesubsep/rendering.py), [mixer contract](AUDIO-MIXER.md), [project session](../src/projectSession.ts).

## Recognition and preprocessing / 인식·화자 구분·전처리

| Request / 요청 | Status / 상태 | Actual scope / 실제 범위 |
| --- | --- | --- |
| Local GPU and large Whisper / 로컬 GPU·큰 Whisper | Implemented / 구현 | CUDA/local faster-whisper large-v3 and large-v3-turbo; model weights downloaded separately / 로컬 CUDA·faster-whisper large-v3·turbo, 가중치 별도 |
| Faster Whisper XXL / XXL 실행기 | Not integrated / 미연결 | The faster-whisper library is used; Purfview's separate XXL executable is not launched / 라이브러리 사용, 별도 XXL EXE 미실행 |
| Core Nemotron diarization / 핵심 Nemotron 화자 구분 | Implemented / 구현 | Regular nvidia/Nemotron-3-Diarization, pinned revision; library bundled, weights separate; not the preview model / 정식 고정 모델, 라이브러리 포함·가중치 별도 |
| Speaker selection and 4+ / 화자 방식·4명 이상 | Implemented / 구현 | Nemotron/manual correction or isolated source-track mapping; expected 4+ preserves additional detected speakers / Nemotron·수동 수정·분리 트랙 매핑, 4명 이상 추가 인물 보존 |
| Frequent short unassigned words / 짧은 단어 미배정 | Implemented adjustment / 보정 구현 | Boundary/nearby speaker assignment controls with review; ambiguous overlap may remain unassigned / 경계·인접 화자 보정과 검수, 모호한 겹침은 남을 수 있음 |
| Overlapping speech / 동시 발화 | Partial / 부분 | Activity overlap detection and review, not acoustic source separation or recovery of missing words / 겹친 활동 표시·검수, 음원 분리·누락 대사 복원 아님 |
| AUTO or explicit ASR language / AUTO·직접 언어 | Implemented; 0.3.1 local AUTO fix / 구현·0.3.1 로컬 AUTO 수정 | Local Whisper files retain initial language; live retains first confident detected language with committed speech and retries empty/uncertain windows. No forced Korean fallback or text deletion; direct selection recommended when main language is known. Groq/xAI/Gemini/Qwen policies unchanged / 로컬 파일 초반 감지 언어 유지·라이브 첫 유효 고확률 언어 유지, 불확실·빈 결과 재시도. 한국어 강제·텍스트 삭제 없음, 주 언어를 알면 직접 지정. 다른 엔진 정책 유지 |
| Visible speech settings and local defaults / 음성 설정·로컬 기본값 안내 | Improved in 0.3.3 / 0.3.3 개선 | Speech language is distinct from UI language; explicit reset selects local large-v3 + Nemotron without silently replacing saved choices / 화면 언어와 음성 언어 구분, 직접 기본값 복원하면 로컬 large-v3+Nemotron 선택·저장한 사용자 선택 자동 변경 없음 |
| Latest 1–2 recognized lines / 인식 중 1–2줄 | Implemented; 0.3.1 time-label clarification / 구현·0.3.1 시각 표시 명확화 | Latest completed segments and job elapsed time; last result update is explicitly a local clock time, not time since last result. Not token streaming or confirmed speaker identity / 완료 구간 두 개·작업 경과 시간, 마지막 갱신은 지난 시간이 아닌 현지 시각으로 명시. 토큰 스트리밍·화자 확정 아님 |
| Recognition without clear speech / 발화가 불분명한 인식 결과 | Guarded checks in 0.3.3 / 0.3.3 조건부 검사 | Local Whisper compares spans with CPU Silero activity and signal level, including diarizer-guided clips. Strong silence evidence suppresses a span; weaker evidence plus low recognition confidence preserves it with a speech-review flag. Missing evidence fails open; no phrase blacklist or accuracy guarantee / 화자 구간별 인식도 CPU Silero·신호 크기 대조. 엄격한 무음 조건만 제외, 낮은 음성 근거·인식 신뢰도는 음성 확인 표시로 보존. 검사 근거 없으면 내용 유지·문구 차단 목록이나 정확도 보장 아님 |
| Analysis queue and priority / 분석 대기열·우선 실행 | 0.3.1 cooperative; 0.3.2 isolated force-stop / 0.3.1 일반 중단·0.3.2 격리 강제 종료 | Position/current-job progress, move next, or stop the confirmed current job. 0.3.2 can terminate its owned analysis process tree, then start the chosen job after exit confirmation; app/backend and unrelated processes remain. Stale target rejected; cleanup failure pauses the queue. Windows tree behavior verified with synthetic processes; no hard real-time GPU deadline / 순서·현재 진행률·다음으로·대상 확인 중단. 0.3.2는 소유 분석 프로세스 트리 종료 확인 후 우선 작업 시작, 앱·백엔드·다른 프로세스 유지. 바뀐 대상 거부·정리 실패 시 큐 보류. Windows 합성 프로세스 검증이며 GPU 종료 시간 보장 아님 |
| Qwen3 ASR + forced aligner | Source adapter, mocked verification / 소스 구현·모의 검증 | Optional development runtime; no real-weight inference verification and excluded from frozen installers pending tokenizer distribution audit / 개발 환경 선택 기능, 실제 모델 추론 미검증·토크나이저 배포 감사로 설치본 미포함. [Details / 근거](QWEN-RUNTIME.md) |
| Confucius4-R2T2, Audio8 | Research only / 조사만 | No selectable runtime adapters / 실행 어댑터 없음 |
| CLEAR/RX and minimal VST chain / 최소 VST 체인 | Implemented / 구현 | Up to four installed Windows x64 VST3 effects, order/bypass/parameters, original/processed preview / 설치된 VST3 최대 4개·순서·우회·파라미터·비교 |
| Automatic plug-in delay compensation / 플러그인 지연 자동 보정 | 0.3.2 adds guarded residual measurement / 0.3.2 조건부 잔여 측정 추가 | Reported delay first, then bounded real input/output comparison per effect. Extra compensation requires strong unambiguous correlation and agreement across at least three windows; uncertain/negative/time-varying delay is reported with zero extra shift. Real 12-second CLEAR→RX fixture checked, not all content/settings or ASR quality / 보고 지연 보정 후 효과별 실제 입출력의 일부 구간 비교. 높은 상관·유일한 피크·3개 이상 창 일치 때만 추가 보정, 불확실·음수·가변 지연은 추가 이동 없이 보고. 12초 CLEAR→RX 실처리 확인, 모든 내용·설정·인식 품질 검증 아님 |
| Built-in RNNoise / RNNoise 내장 | Implemented in 0.3.3 / 0.3.3 구현 | Default off, initial 70% mix, CPU FFmpeg arnndn + pinned 303 KB Xiph model. Works without VST; RNNoise→VST, ASR-only/both scope, A/B. Fixed 10 ms compensated and exact frames validated; no ASR-quality claim or live/final-render processing / 기본 꺼짐·첫 비율 70%·CPU·고정 Xiph 모델. VST 없이 사용·RNNoise→VST·인식만/화자 포함·비교. 고정 10ms/샘플 수 보정 확인, 인식 품질·라이브·최종 렌더 적용 아님 |
| Native VST editor and state / VST 전용 창·내부 상태 | Implemented in 0.3.3 / 0.3.3 구현 | Isolated open/close/apply, cancel discards, slot state up to 256 KiB and settings restore. Actual CLEAR open/apply/restore/cancel verified. Title-bar placement helper; universal GUI scaling/vendor preset import unsupported. Transient WinError 5 response-lock retries / 별도 프로세스 전용 창·닫고 적용·취소·슬롯 상태 256KiB 복원. 실제 CLEAR 확인. 제목 표시줄 위치 보조·범용 배율/제조사 프리셋 가져오기 없음, WinError 5 일시 잠금 재시도 |

Sources / 근거: [inference and alignment](../backend/voicesubsep/inference.py), [model cache](../backend/voicesubsep/model_cache.py), [VST contract](VST-CHAIN.md), [model options](GPU-MODELS.md), [model research](ALTERNATIVES-ANALYSIS.md).

0.3.2 sources / 변경 근거: [worker and cancellation](../backend/voicesubsep/jobs.py), [isolated analysis](../backend/voicesubsep/analysis_process.py), [owned process tree](../backend/voicesubsep/process_tree.py), [queue controls](../src/components/AnalysisQueueControls.tsx), [source identity](../src/mediaIdentity.ts), [render verification](../backend/voicesubsep/media_identity.py), [review changes](../src/editorOperations.ts), [VST residual measurement](../backend/voicesubsep/vst_latency.py).

## Documents, languages and optional providers / 문서·언어·선택 API

| Request / 요청 | Status / 상태 | Actual scope / 실제 범위 |
| --- | --- | --- |
| Korean/Japanese/English/Chinese/Spanish UI / 5개 화면 언어 | Implemented / 구현 | ko/en/ja/zh/es; raw system/provider errors may remain untranslated / 5개 언어, 외부 오류 원문은 남을 수 있음 |
| Subtitle translation / 자막 번역 | Removed by user decision / 사용자 결정으로 제거 | No translation UI/API or Ollama dependency. Legacy project data remains readable without exposing translation controls / 번역 화면·실행 API·Ollama 제거, 기존 저장 자료는 비파괴 호환 |
| Speaker: utterance document / 인물: 발언 문서 | Implemented; 0.3.1 scroll/colors / 구현·0.3.1 스크롤·색 개선 | Chronological original, optional timestamps, DOCX/TXT/HTML/XLSX/PDF; no text generation. 0.3.1 continuous preview and colored names/markers in DOCX/HTML/PDF/XLSX, with readable contrast. TXT remains plain; all turns exported, not only visible ones / 원문 시간순·시간 선택·Word/TXT/HTML/XLSX/PDF, 텍스트 생성 없음. 0.3.1 연속 미리보기·문서 인물 색/표식·읽기 위한 대비 조정, TXT는 평문·전체 발언 출력 |
| Interview mode / 인터뷰 | Implemented / 구현 | Manual interviewer/respondent roles and Q/A tagging, source links; no automatic question-answer pairing / 역할·문답 분류·근거 이동, 자동 문답 짝짓기 없음 |
| Document search and listening / 문서 검색·재생 | Implemented in 0.3.3 / 0.3.3 구현 | Text/speaker filtering and time lookup reveal matching/following turns without playback. Transcript/interview listening keeps the dialog open with play/pause and clock. Exports include the full document, not only search matches / 내용·인물 검색·시간 찾기는 재생 없이 해당/다음 발언 표시. 발언록·인터뷰 재생 중 창 유지·재생/일시정지·시간 표시. 출력은 검색 결과만이 아닌 전체 문서 |
| Manual meeting notes / 수동 회의 메모 | Implemented / 구현 | User-written discussion/decision/action items with owner, due date, source evidence and review. Old notes remain editable / 직접 작성한 논의·결정·할 일·담당·기한·근거·검수, 기존 자료 편집 유지 |
| Automatic AI summaries / AI 자동 요약 | Removed by user decision / 사용자 결정으로 제거 | No Ollama, AI draft generation or global synthesis. Export original documents for external LLM use if desired / Ollama·AI 초안·전체 통합 요약 제거, 필요하면 원문을 출력해 외부 LLM에 직접 사용 |
| PDF and Excel / PDF·엑셀 | Implemented in source / 소스 구현 | Desktop save dialog + Electron printToPDF; browser print fallback. Actual Chromium PDF, Korean text extraction and page rendering verified with a mocked Save dialog. XLSX includes appropriate transcript/report/actions/evidence sheets / 실제 PDF 생성·한글·렌더 확인, 저장 창은 모의. 문서별 XLSX 시트 제공 |
| Document output consistency / 문서 형식 통일 | Implemented in source / 소스 구현 | Transcript, interview and manual notes all have DOCX/TXT/HTML/XLSX/PDF paths; reports preserve review/evidence/owner/due. Markdown and project JSON remain available / 세 문서 Word/TXT/HTML/XLSX/PDF, 근거·검수·담당·기한 보존, Markdown·프로젝트 JSON 유지 |
| Paid ASR providers / 유료 음성 인식 | Implemented, mocked verification / 구현·모의 검증 | Advanced Groq/xAI/Gemini, independent from the speaker stage. Explicit consent and session-only keys; no real paid authentication/billing/quality test / 고급 Groq·xAI·Gemini, 화자 단계와 별도·명시 동의·세션 키, 실제 유료 호출 미검증 |
| Other diarization providers / 다른 화자 모델 선택 | Implemented, mocked verification / 구현·모의 검증 | Opt-in Deepgram v2 beside default local Nemotron; full-audio app limit 2h/256MiB, no chunked identity stitching. Intervals only; its transcript does not replace selected ASR / 선택 Deepgram v2·앱 한도 2시간/256MiB·구간만 사용, 선택 ASR 전사문을 덮어쓰지 않음 |
| ChatGPT OAuth / ChatGPT 로그인 | Not implemented / 미구현 | No supported general third-party contract established; no token reuse or OpenAI API adapter / 독립 앱용 공식 계약 확인 못함, 토큰 재사용·OpenAI 어댑터 없음 |

Sources / 근거: [transcript export](../src/transcriptDocument.ts), [documents dialog](../src/components/DocumentsDialog.tsx), [report outputs](../src/documentExports.ts), [desktop PDF](../desktop/document-pdf.cjs), [provider contracts](ADVANCED-PROVIDERS.md), [Deepgram limits](DEEPGRAM-DIARIZATION.md).

## Recording, persistence and delivery / 녹음·저장·배포

| Request / 요청 | Status / 상태 | Actual scope / 실제 범위 |
| --- | --- | --- |
| Microphone/system recording / 입력·컴퓨터 소리 녹음 | Implemented / 구현 | Browser/Electron mic/system/both, local chunk journal, input level, recovery; record-only or optional live analysis / 브라우저·Electron 마이크/시스템/둘 다, 조각 저장·레벨·복구·녹음 후 분석 또는 라이브 선택 |
| Full microphone list / 마이크 목록 | Permission flow; Electron fix in 0.3.3 / 권한 흐름·0.3.3 Electron 수정 | Explicit probe stops immediately; post-approval audio-device enumeration now works in Electron and approval expires on reload/navigation. Fake-device Electron verified; actual user microphone remains unverified. No camera grant or silent fixed-input fallback / 명시 확인 스트림 즉시해제·Electron 승인 후 이름 조회 수정·새로고침/이동 때 무효화. 가짜 장치 실앱 검사·실사용 마이크 미검증. 카메라 허용·임의 기본 전환 없음 |
| Remember capture input / 녹음 입력 기억 | Implemented in 0.3.2 / 0.3.2 구현 | Saves mic/system/both and chosen microphone on this app/browser profile. Reopening does not start capture or grant permissions; missing fixed input still requires selection. System-mode close/reopen tested without opening devices / 앱·브라우저 프로필에 입력 모드·선택 마이크 기억. 재열기 자동 녹음·권한 승인 없음, 사라진 고정 입력은 재선택. 장치 접근 없이 시스템 모드 닫기/재열기 검증 |
| Real-time captions and OBS output / 실시간 자막·OBS 송출 | Implemented with latency / 지연 있는 구간 인식 구현 | Persistent cached-only local Whisper + Nemotron; roughly 4-second commits, first result needs about 5 seconds of audio plus inference. Read-only loopback OBS URL, output mute/clear; one session up to 2h. Provisional speaker labels, not acoustic separation / 로컬 캐시 전용 모델 유지·약 4초 단위·첫 약 5초+추론, 읽기 전용 OBS 주소·송출 끄기/지우기·한 세션 최대 2시간, 화자는 검수할 초안 |
| WASAPI endpoint/ASIO/routing / 출력 장치별 선택·라우팅 | Planned / 설계만 | No arbitrary playback-device endpoint or ASIO channel routing / 재생 출력 장치별·ASIO 채널 라우팅 없음 |
| Settings and error logs / 설정·오류 로그 | Implemented / 구현 | Language/analysis/VST/shortcut backup and sanitized diagnostic export; API keys are memory-only. Native plug-in state may contain vendor data: review backups before sharing / 언어·분석·VST·단축키 백업·진단 출력, API 키는 메모리 전용. 플러그인 내부 상태의 제조사 데이터는 공유 전 확인 |
| Autosave and recovery / 자동 저장·복구 | Implemented with limits / 제한 있음 | Current/previous/damaged JSON, job history; not unlimited versions or original-media backup / 현재·직전·손상 JSON·작업 이력, 원본 미디어 백업 아님 |
| Background analysis status and reopen / 백그라운드 분석 상태·재열기 | Implemented in 0.3.1 / 0.3.1 구현 | Dialog close preserves tracked footer state; page reload restores job reference or discovers active history. Result application stays explicit after same project/source verification; completion never auto-applies. Repeated connection errors pause polling, not the server job / 창 닫기 후 하단 상태, 새로고침 작업 참조 복원·진행 이력 확인. 같은 프로젝트/원본 확인 후 명시 적용·자동 덮어쓰기 없음. 연결 오류는 조회만 중지 |
| History updates while open / 열린 작업 이력 갱신 | Implemented in 0.3.2 / 0.3.2 구현 | Polls active history and refreshes the selected job's state/result; terminal completion becomes visible without closing/reopening. Error/backoff remains bounded and results never auto-apply / 진행 이력과 선택 작업 상태·결과를 갱신해 창 재열기 없이 완료 확인. 오류 조회 제한 유지·결과 자동 적용 없음 |
| Manual unused-cache bulk cleanup / 미사용 캐시 일괄 정리 | Implemented in 0.3.1 / 0.3.1 구현 | User confirms a snapshot of up to 1,000 media IDs; reservations and deletion share a lock, new reservations are rechecked. Active and retained jobs protect inputs. Counts distinguish removal/skip/failure; originals/models/recordings/results are outside scope, no automatic age/quota deletion / 최대 1,000개 사본 확인 목록·예약/삭제 동일 락·삭제 직전 재검사. 실행/보관 이력 입력 보호, 삭제·건너뜀·실패 구분, 원본·모델·녹음·결과 제외·자동 삭제 없음 |
| Public repo, bilingual docs, small EXE / 공개·한영 문서·작은 EXE | 0.3.3 published and locally installed / 0.3.3 공개·로컬 설치 | Final package hashes/CRC/blockmap checked; local setup exited successfully, four installed core hashes match and 25 checked profile files are unchanged. Installed API reports 0.3.3 and the app reopened. All ten public asset digests and the manifest signature match; small anonymous downloads and 0.3.2 update detection passed. Full payload was not downloaded again / 최종 패키지 해시·CRC·청크 확인, 설치 정상 종료·핵심 파일 4개 해시 일치·검사한 프로필 25개 보존. 설치 API 0.3.3·앱 재실행 확인, 공개 파일 10개 해시·명세 서명·작은 파일 익명 다운로드·0.3.2 업데이트 감지 확인, 전체 payload 재다운로드는 하지 않음 |
| In-app update / 인앱 업데이트 | [0.5.0 release checks / 배포별 검증](releases/v0.5.0.md) | Manual or scheduled checks and user-initiated download and installation using public GitHub split assets, Ed25519-authenticated manifest plus SHA256, bundled public key/private key outside repo. Windows EXEs remain Authenticode-unsigned / 수동·자동 확인, 다운로드·설치 직접 선택, Ed25519 명세 인증·SHA256, 공개키 포함·개인키 외부, Windows 코드 서명 아님 |
| Update notices / 업데이트 안내 | [0.5.0 확인 기록](UPDATE-REVIEW-CHECK.md) | Automatic checks default on, with a device opt-out. Download, installation and restart require user action. / 자동 확인 기본 켜짐, 기기별 해제 가능. 새 버전·진행률·재시도 안내, 다운로드 및 설치·재시작은 직접 선택 |
| Bandwidth cap / 대역폭 제한 | Scoped download limits / 다운로드별 제한 | Online setup 80/40 Mbps/unlimited; in-app update serial 80 Mbps. No OS QoS reservation or all-model-download limit / 온라인 설치기 선택 제한·인앱 순차 80Mbps, OS 10Mbps 예약·전체 모델 다운로드 제한은 없음 |
| SDAD adoption / SDAD 도입 | Not adopted / 미도입 | Documents/tests exist, but no SDAD adapter/state workflow; earlier question was not treated as completed adoption / 문서·테스트는 있으나 SDAD 체계 도입은 아님 |

Sources / 근거: [live capture](../src/liveCapture.ts), [persistent live engine](../backend/voicesubsep/live_native.py), [live sessions and OBS](../backend/voicesubsep/live_api.py), [microphone devices](../src/microphoneDevices.ts), [settings](../src/settings.ts), [GitHub updater](../desktop/release-updater.cjs), [desktop/update contract](DESKTOP.md).

0.3.1 persistence sources / 상태·정리 근거: [background job monitor](../src/backgroundJob.ts), [reopened result controls](../src/components/BackgroundJobStatus.tsx), [cache protection and cleanup](../backend/voicesubsep/media_cache.py), [cleanup snapshot UI](../src/components/JobHistoryDialog.tsx).

## Remaining priorities / 남은 우선순위

1. Validate the user's real microphone/interface/system capture, sustained GPU throughput, speaker stability and long-session recovery; native output endpoint/ASIO routing remains separate scope. / 실제 마이크·오인페·시스템 캡처, 지속 처리 속도·화자 안정성·장시간 복구 검증. 출력 endpoint·ASIO는 별도 범위.
2. Validate OBS Browser Source display and live-to-editor handoff in a real broadcast; four-second segmentation and model time remain visible latency. / 실제 방송의 OBS 표시·편집 전환 검증, 4초 구간·추론 지연 확인.
3. Check mixer timing, Word/Excel rendering and native PDF saving with real user files; use the release record for final packaged/installed evidence. / 실사용 믹서·Word/Excel·PDF 검증, 최종 패키지·설치 증거는 릴리즈 기록 확인.
4. Exercise signed-manifest updates from an installed previous version through restart and data preservation. Windows Authenticode signing remains separate and incomplete. / 설치본의 명세 서명 업데이트·재시작·데이터 보존 검증, Windows Authenticode 서명은 별도 미완료.
5. Resolve Qwen distribution declarations before bundling, and separately validate real models and paid ASR/diarization quality. / Qwen 배포 고지 해소 후 번들 검토, 실제 모델·유료 인식·화자 품질 검증.
6. Check long 4K projects and round-trip the cut lists in Premiere with relinked media. / 장시간 4K 프로젝트와 Premiere 원본 재연결 후 컷 목록 검증.

These are open work items, not promises that they are already in the installer. Removed translation and AI summarization are intentional scope decisions, not outstanding implementation tasks. / 위 항목은 남은 작업이며 설치기에 포함됐다는 뜻이 아닙니다. 제거한 번역·AI 요약은 사용자의 범위 결정이며 미완료 개발 항목으로 계산하지 않습니다.
