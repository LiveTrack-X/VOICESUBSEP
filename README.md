<p align="center"><img src="public/app-icon.png" width="88" alt="VOICESUBSEP logo" /></p>

# VOICESUBSEP

**Turn interviews, meetings and video into editable, speaker-aware subtitles.** VOICESUBSEP runs local speech recognition and speaker analysis by default, then gives you a timeline editor to check every result against the original media.

**인터뷰·회의·영상의 음성을 화자별 자막으로 만들고 직접 검수하세요.** VOICESUBSEP은 기본적으로 내 컴퓨터에서 음성 인식과 화자 분석을 실행하고, 원본을 들으며 결과를 고치는 타임라인 편집기를 제공합니다.

[![Download VOICESUBSEP for Windows](https://img.shields.io/badge/Download-Windows%20x64-6846e8?style=for-the-badge)](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.5.1/VOICESUBSEP-0.5.1-Online-Setup-x64.exe)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/livetrack)

[Windows 다운로드](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.5.1/VOICESUBSEP-0.5.1-Online-Setup-x64.exe) · [0.5.1 릴리즈](https://github.com/LiveTrack-X/VOICESUBSEP/releases/tag/v0.5.1) · [0.5.0에서 업데이트](docs/USER-GUIDE.md#11-앱-업데이트) · [사용자 가이드](docs/USER-GUIDE.md) · [기능 현황과 제한](docs/FEATURE-STATUS.md)

**자막만 필요하면** 파일 선택 후 자막 추출 → 결과 적용 → **SRT**로 끝입니다. 검수와 영상 출력은 필요할 때만 진행하세요.

**Just need subtitles?** Select a recording, apply the transcription and click **SRT**. Review and video rendering are optional.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/evidence/editor-v050-dark.png">
  <img alt="VOICESUBSEP 0.5.0 · 한국어 예제 인터뷰의 화자별 자막, 검수 도구와 오디오 파형" src="docs/evidence/editor-v050.png">
</picture>

## 0.5.1에서 달라진 점 / What’s new in 0.5.1

**자막 추출과 SRT 저장은 그대로입니다.** 화자 구분 결과에서 [겹침 검수](docs/SPEECH-TOOLS.md#겹침-복원-실험)를 열면 자막이 비어 있는 구간도 순서대로 확인할 수 있습니다. 필요한 구간에서만 SepFormer 8 kHz 또는 MossFormer2 16 kHz와 로컬 Whisper를 실행합니다. 중복 대사와 화자 후보를 비교한 뒤 원하는 문장만 추가하세요.

두 사람이 한국어로 동시에 말한 [실제 대화 72구간](docs/OVERLAP-EVALUATION.md)에서 두 사람의 문자를 합산한 오류율은 MossFormer2 16.30%, SepFormer 58.00%였습니다. 같은 시간대의 두 마이크를 섞어 비교한 결과입니다. MossFormer2는 CPU 처리에 시간이 걸릴 수 있습니다. **다음 2인 구간 미리 분석**을 켜면 현재 항목을 듣는 동안 다음 항목 하나만 준비합니다.

긴 영상을 검수할 때 화면 주변 파형과 자막을 먼저 그립니다. 8시간 길이의 시험 영상 중간에서 5분 범위를 보며 스크롤할 때 앱 CPU 사용률 중앙값은 5.92%에서 3.65%로 줄었습니다. [측정 조건과 확대 수준별 차이](docs/PLAYBACK-051.md)를 확인하세요.

0.5.0 프로젝트는 0.5.1에서 열 수 있습니다. 다시 0.5.0에서 열려면 **내보내기 → 0.5.0용 사본 저장**을 사용하세요. 이 버튼은 겹침 검수 목록이 있는 프로젝트에 표시됩니다. 검수 진행 상태는 일반 프로젝트 JSON으로 따로 저장하세요.

Version 0.5.1 adds a queue of overlapping speech, optional local separation and retranscription, and a shared playhead for smoother long-form review. For projects with overlap reviews, use **Export → Save a copy for 0.5.0** to reopen the subtitles in the older version. Retain the regular JSON to resume review.

[한국어 대화 비교 / Korean speech evaluation](docs/OVERLAP-EVALUATION.md) · [재생·스크롤 측정 / Timeline checks](docs/PLAYBACK-051.md) · [다운로드와 검증 기록 / Release checks](docs/releases/v0.5.1.md)

## 자주 쓰는 편집 기능 / Editing shortcuts

| 하고 싶은 일 / Task | 시작 위치 / Where to start |
| --- | --- |
| [겹침 검수](docs/SPEECH-TOOLS.md#겹침-복원-실험) / Overlap review | **결과 적용 → 겹침 검수**에서 원음 **0**, 분리한 음성 **1·2**를 비교하고 **Ctrl+Enter**로 선택한 대사만 추가합니다. / Compare the original with both voices, then add selected lines. |
| [긴 인터뷰 검수](docs/UTTERANCE-REVIEW.md#긴-작업을-나누어-진행하기) / Review in batches | **검수 필요 → 필터 → 다음 20개** 또는 **현재부터 10분**. 앞뒤 듣기 `Alt+R`, 보류 `Alt+H`, 완료 `Alt+Enter`. / Review 20 captions or 10 minutes at a time. Resume on this device. |
| [화자 배정](docs/UTTERANCE-REVIEW.md#원본-연결과-검수) / Choose a speaker | **미배정 → 상세 → 미배정 보완 검토**에서 듣고 직접 배정합니다. 비율은 화자 활동이 겹친 시간입니다. / Listen before assigning. Overlap measures time, so several people can total more than 100%. |
| [세밀한 편집](docs/UTTERANCE-REVIEW.md#단어-수정과-컷-영상-저장) / Edit words and cuts | **단어**를 우클릭해 문구를 고치거나 해당 시간을 편집본에서 제외합니다. 나눌 때는 두 문장과 분할 시각을 먼저 확인합니다. / Right-click a timed word to edit text or skip that interval on every track. Preview both halves before splitting. |
| [긴 영상 탐색](docs/UTTERANCE-REVIEW.md#긴-영상의-타임라인) / Navigate long files | **5초 보기**나 **선택 자막 맞춤**으로 확대하세요. 목록과 타임라인은 따로 움직입니다. / Drop a source, track reconnection progress, zoom to a caption and scroll independently during playback. |
| [발화 경계 듣기](docs/UTTERANCE-REVIEW.md#첫-음절과-말끝-확인) / Check utterances | **상세 → 발화 경계 검수**에서 앞뒤 소리를 비교합니다. **내보내기**에서 외부 도구용 구간 JSON도 저장할 수 있습니다. / Compare boundaries and export cue JSON for [tts-segmentation](https://github.com/LiveTrack-X/tts-segmentation). |

[0.5.1 릴리즈 / Release notes](docs/releases/v0.5.1.md) · [장시간 작업 확인 / Review tests](docs/REVIEW-WORKFLOW-CHECK.md) · [재생 중 타임라인 측정 / Playback measurements](docs/PLAYBACK-051.md)

## From recording to subtitles / 녹음에서 자막까지

1. **Extract subtitles / 자막 추출** — Open an audio or video file. Whisper transcribes the speech and Nemotron estimates who spoke when. Turn off speaker analysis if you only need the words. / 영상·음성 파일을 엽니다. 기본 설정은 로컬 Whisper 전사와 Nemotron 화자 구분입니다. 대사만 필요하면 화자 구분을 끄세요.
2. **Apply results / 결과 적용** — Check the text and speaker names against the recording. When word times are available, select a word to hear it or correct its timing on the waveform. / 원본을 들으며 문구와 인물 이름을 확인합니다. 단어 시각이 있으면 단어를 눌러 듣고 파형에서 시작과 끝을 조절할 수 있습니다.
3. **Save SRT / SRT 저장** — Click **SRT** in the header to save all captions on the source timeline. Choose **Export → Dialogue only SRT** to leave out speaker labels. / 상단 **SRT**로 원본 시간 기준 자막을 저장합니다. 이름과 ‘미지정’ 표시를 빼려면 **내보내기 → 대사만 SRT**를 선택하세요.

**Already have a project?** Open the saved JSON to export subtitles even if the original media is disconnected. You can apply cuts to SRT or ASS without encoding video.

**저장된 프로젝트가 있다면** 원본을 다시 연결하지 않아도 JSON에서 자막을 저장할 수 있습니다. 영상 렌더링 없이 컷을 반영한 SRT·ASS도 만들 수 있습니다.

**컷이 있을 때** 상단 **원본용 SRT**는 모든 자막의 원래 시간을 유지합니다. **편집본용 SRT**는 제외 구간을 반영합니다. 영상 파일은 원본을 연결하고 **내보내기 → 편집본 내보내기**에서 MP4로 저장하세요. 제외해도 원본 파일과 자막은 남습니다.

**With cuts**, choose the source SRT to keep the original times or the edited SRT to follow the cut. To save a separate MP4, connect the source video and open **Export → Export edit**.

### What you can do / 주요 기능

- **Local-first transcription and diarization.** Choose a language and a local model. Cohere Transcribe 2 and Nano support offline file transcription after setup. Optional cloud providers are separate and only receive audio after you select them and confirm. / **로컬 음성 인식·화자 분석.** 음성 언어와 로컬 모델을 선택합니다. Cohere Transcribe 2와 Nano는 준비 후 오프라인으로 파일을 전사합니다. 클라우드 공급자는 별도 선택과 전송 확인 후에만 음성을 받습니다.
- **Word and transcript editing.** Replay a phrase, correct timed words or try local retranscription. Review unassigned speakers, filler words and gaps before applying changes. / **단어·대본 편집.** 선택한 구간을 반복 재생하며 단어를 고치거나 다시 인식합니다. 미배정 화자, 추임새와 발화 공백은 직접 검토한 뒤 적용합니다.
- **Optional video export.** Test a cut, compare the result with the source and burn styled subtitles into MP4. Use a saved audio mix or enhance vocals on one source track. / **선택형 영상 출력.** 컷 주변을 시험 출력해 원본과 비교하고 MP4에 자막을 입힙니다. 저장한 오디오 믹스를 쓰거나 원본 한 트랙의 보컬을 강화할 수 있습니다.

- **Interview and meeting workflows.** Arrange a speaker transcript by time, add interview answers and meeting notes yourself, and export documents or subtitles. Meeting summaries are not generated automatically. / **인터뷰·회의 작업.** 화자별 발언을 시간순으로 정리하고 인터뷰 답변과 회의 메모를 직접 작성해 문서·자막으로 내보냅니다. 회의 요약을 자동 작성하지는 않습니다.
- **Optional audio processing.** Preview local Demucs vocal enhancement, RNNoise or separately installed VST3 effects before choosing a processing chain. / **선택형 오디오 처리.** 로컬 Demucs 보컬 강화, RNNoise, 별도 설치한 VST3 효과를 미리 듣고 적용할 조합을 정합니다.

## 0.5.0에서 업데이트 / Updating to 0.5.1

1. **저장**으로 프로젝트 JSON을 보관하고 녹음·분석·영상 출력을 마치세요. / Save the project JSON and finish recording, analysis and rendering.
2. 0.5.0은 기본 설정에서 시작 약 10초 후에 새 버전을 확인합니다. 알림이 없거나 0.3.8을 사용하면 상단 **앱 업데이트 → 업데이트 확인**을 누르세요. / Version 0.5.0 checks automatically by default. For a manual check, including on 0.3.8, use **App update → Check for updates**.
3. **다운로드**를 선택하고 준비가 끝나면 **설치하고 재시작**을 누르세요. 다시 열린 앱 상단에 **0.5.1**이 표시되는지 확인하세요. / Choose **Download**, then **Install and restart**. Check that the header shows **0.5.1**.

업데이트 파일은 약 2.40 GB입니다. **설정 및 오류 로그 → 앱 업데이트**에서 자동 확인을 끌 수 있습니다. 다운로드와 설치는 직접 선택합니다. / The update is about 2.40 GB. You can turn off automatic checks in Settings. Downloads and installation each require your approval.

[0.5.0 → 0.5.1 설치·재시작·자막 복원 확인 / Verified Windows upgrade](https://github.com/LiveTrack-X/VOICESUBSEP/actions/runs/52744786449) · [업데이트 문제 해결 / Troubleshooting](docs/USER-GUIDE.md#11-앱-업데이트) · [설치 파일 SHA-256 / Checksums](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.5.1/SHA256SUMS.txt)

## Get started / 시작하기

Use the Windows x64 online setup for 0.5.1. The helper downloads and verifies the 2.40 GB app package. Speech-model weights are downloaded separately when needed. Keep at least **16 GiB free** for setup, working data and models, with additional space for the optional Cohere Python runtime. A compatible NVIDIA driver is needed for NVIDIA GPU acceleration. CPU processing is available. [Windows x64 online setup](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.5.1/VOICESUBSEP-0.5.1-Online-Setup-x64.exe)

0.5.1용 Windows x64 온라인 설치기가 약 2.40 GB의 실행 패키지를 내려받아 검증합니다. 음성 모델 가중치는 필요할 때 별도로 받습니다. 설치·작업 파일·모델을 위해 **16 GiB 이상 여유 공간**을 권장하며, Cohere 로컬 실행환경에는 추가 공간이 필요합니다. NVIDIA GPU 가속에는 호환 드라이버가 필요합니다. CPU로도 처리할 수 있습니다. [Windows x64 온라인 설치기](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.5.1/VOICESUBSEP-0.5.1-Online-Setup-x64.exe)

Windows 10/11 x64 is supported. The online setup requires an internet connection and .NET Framework 4.8 or later. Windows executables are Authenticode-unsigned. The optional Cohere offline setup has its own ZIP. / Windows 10/11 x64에서 사용할 수 있습니다. 온라인 설치에는 인터넷 연결과 .NET Framework 4.8 이상이 필요합니다. Windows 실행 파일은 Authenticode 미서명입니다. 선택형 Cohere 오프라인 환경은 전용 ZIP으로 준비합니다. [Cohere offline setup ZIP](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.5.1/VOICESUBSEP-0.5.1-Cohere-Offline-Setup.zip)

## What to expect / 알아둘 점

Speech recognition and speaker labels are drafts. Listen to the original before publishing. Quiet speech, overlapping voices, music and noise can cause misses or wrong assignments. Speaker diarization does not separate mixed audio or restore inaudible words. The new speaker-review suggestions are not automatic corrections, and real-audio accuracy gains have not been measured.

음성 인식과 화자 표시는 초안입니다. 공개하기 전에 원본을 확인하세요. 작은 목소리·겹친 대화·음악·잡음은 누락이나 오배정을 만들 수 있습니다. 화자 분석은 섞인 음성을 분리하거나 들리지 않는 말을 복원하지 않습니다. 새 미배정 검토 후보는 자동 수정이 아니며 실제 음성의 정확도 개선은 아직 측정하지 않았습니다.

Project files save edits and references, **not the original media**. Keep the source file and a separate project backup. / 프로젝트 파일에는 편집 내용과 참조 정보가 저장되며 **원본 미디어는 포함되지 않습니다.** 원본과 별도 프로젝트 백업을 함께 보관하세요.

## Learn more / 더 알아보기

- [Previous releases / 이전 버전](https://github.com/LiveTrack-X/VOICESUBSEP/releases)
- [User guide / 사용자 가이드](docs/USER-GUIDE.md)
- [Feature status and remaining work / 기능 현황과 남은 작업](docs/FEATURE-STATUS.md)
- [All documentation / 문서 목차](docs/INDEX.md)
- [Speaker-assignment strategy / 화자 배정 개선 전략](docs/SPEAKER-ASSIGNMENT-STRATEGY.md)
- [Dependency notices and redistribution terms / 의존성 고지와 재배포 조건](docs/BUNDLED-NOTICES.md)
- [GitHub repository / GitHub 저장소](https://github.com/LiveTrack-X/VOICESUBSEP)

## Run from source / 소스에서 실행

Requires Node.js 22.12+, npm, uv and FFmpeg/FFprobe on `PATH`. Setup creates a Python 3.12 environment. Model weights are separate. These tools are only needed to run from source.

Node.js 22.12 이상, npm, uv, `PATH`에 등록된 FFmpeg/FFprobe가 필요합니다. setup은 Python 3.12 환경을 준비합니다. 모델 가중치는 별도입니다. 개발 환경용이며 설치형 사용자는 아래 도구를 준비할 필요가 없습니다.

```powershell
powershell -NoProfile -File .\scripts\setup.ps1 -Check
powershell -NoProfile -File .\scripts\setup.ps1
npm start
```

See [development and release documentation](docs/INDEX.md#development-and-release--개발배포). / 자세한 개발·배포 문서는 [문서 목차](docs/INDEX.md#development-and-release--개발배포)를 참고하세요.
