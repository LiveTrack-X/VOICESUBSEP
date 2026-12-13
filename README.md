<p align="center"><img src="public/app-icon.png" width="88" alt="VOICESUBSEP logo" /></p>

# VOICESUBSEP

**Turn interviews, meetings and video into editable, speaker-aware subtitles.** VOICESUBSEP runs local speech recognition and speaker analysis by default, then gives you a timeline editor to check every result against the original media.

**인터뷰·회의·영상의 음성을 화자별 자막으로 만들고 직접 검수하세요.** VOICESUBSEP은 기본적으로 내 컴퓨터에서 음성 인식과 화자 분석을 실행하고, 원본을 들으며 결과를 고치는 타임라인 편집기를 제공합니다.

[![Download VOICESUBSEP for Windows](https://img.shields.io/badge/Download-Windows%20x64-6846e8?style=for-the-badge)](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.3.8/VOICESUBSEP-0.3.8-Online-Setup-x64.exe)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/livetrack)

[Windows 다운로드](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.3.8/VOICESUBSEP-0.3.8-Online-Setup-x64.exe) · [모든 릴리즈](https://github.com/LiveTrack-X/VOICESUBSEP/releases) · [사용자 가이드](docs/USER-GUIDE.md) · [기능 현황과 제한](docs/FEATURE-STATUS.md)

## From recording to subtitles / 녹음에서 자막까지

1. **Extract subtitles / 자막 추출** — Open an audio or video file. Whisper transcribes the speech and Nemotron estimates who spoke when. Turn off speaker analysis if you only need the words. / 영상·음성 파일을 엽니다. 기본 설정은 로컬 Whisper 전사와 Nemotron 화자 구분입니다. 대사만 필요하면 화자 구분을 끄세요.
2. **Apply results / 결과 적용** — Check the text and speaker names against the recording. When word times are available, select a word to hear it or correct its timing on the waveform. / 원본을 들으며 문구와 인물 이름을 확인합니다. 단어 시각이 있으면 단어를 눌러 듣고 파형에서 시작과 끝을 조절할 수 있습니다.
3. **Save SRT / SRT 저장** — Click **SRT** in the header to save all captions on the source timeline. Choose **Export → Dialogue only SRT** to leave out speaker labels. / 상단 **SRT**로 원본 시간 기준 자막을 저장합니다. 이름과 ‘미지정’ 표시를 빼려면 **내보내기 → 대사만 SRT**를 선택하세요.

**Already have a project?** Open the saved JSON to export subtitles even if the original media is disconnected. You can apply cuts to SRT or ASS without encoding video.

**저장된 프로젝트가 있다면** 원본을 다시 연결하지 않아도 JSON에서 자막을 저장할 수 있습니다. 영상 렌더링 없이 컷을 반영한 SRT·ASS도 만들 수 있습니다.

### What you can do / 주요 기능

- **Local-first transcription and diarization.** Choose a language and a local model. Cohere Transcribe 2 and Nano support offline file transcription after setup. Optional cloud providers are separate and only receive audio after you select them and confirm. / **로컬 음성 인식·화자 분석.** 음성 언어와 로컬 모델을 선택합니다. Cohere Transcribe 2와 Nano는 준비 후 오프라인으로 파일을 전사합니다. 클라우드 공급자는 별도 선택과 전송 확인 후에만 음성을 받습니다.
- **Word and transcript editing.** Replay a phrase, correct timed words or try local retranscription. Review unassigned speakers, filler words and gaps before applying changes. / **단어·대본 편집.** 선택한 구간을 반복 재생하며 단어를 고치거나 다시 인식합니다. 미배정 화자, 추임새와 발화 공백은 직접 검토한 뒤 적용합니다.
- **Optional video export.** Test a cut, compare the result with the source and burn styled subtitles into MP4. Use a saved audio mix or enhance vocals on one source track. / **선택형 영상 출력.** 컷 주변을 시험 출력해 원본과 비교하고 MP4에 자막을 입힙니다. 저장한 오디오 믹스를 쓰거나 원본 한 트랙의 보컬을 강화할 수 있습니다.

- **Interview and meeting workflows.** Arrange a speaker transcript by time, add interview answers and meeting notes yourself, and export documents or subtitles. Meeting summaries are not generated automatically. / **인터뷰·회의 작업.** 화자별 발언을 시간순으로 정리하고 인터뷰 답변과 회의 메모를 직접 작성해 문서·자막으로 내보냅니다. 회의 요약을 자동 작성하지는 않습니다.
- **Optional audio processing.** Preview local Demucs vocal enhancement, RNNoise or separately installed VST3 effects before choosing a processing chain. / **선택형 오디오 처리.** 로컬 Demucs 보컬 강화, RNNoise, 별도 설치한 VST3 효과를 미리 듣고 적용할 조합을 정합니다.

## Get started / 시작하기

Use the Windows x64 online setup for 0.3.8. The helper downloads and verifies the multi-gigabyte app package. Speech-model weights are downloaded separately when needed. Keep at least **16 GiB free** for setup, working data and models, with additional space for the optional Cohere Python runtime. A compatible NVIDIA driver is needed for NVIDIA GPU acceleration. CPU processing is available. [Windows x64 online setup](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.3.8/VOICESUBSEP-0.3.8-Online-Setup-x64.exe)

0.3.8용 Windows x64 온라인 설치기가 수 GB 실행 패키지를 내려받아 검증합니다. 음성 모델 가중치는 필요할 때 별도로 받습니다. 설치·작업 파일·모델을 위해 **16 GiB 이상 여유 공간**을 권장하며, Cohere 로컬 실행환경에는 추가 공간이 필요합니다. NVIDIA GPU 가속에는 호환 드라이버가 필요합니다. CPU로도 처리할 수 있습니다. [Windows x64 온라인 설치기](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.3.8/VOICESUBSEP-0.3.8-Online-Setup-x64.exe)

Windows 10/11 x64 is supported. The online setup requires an internet connection and .NET Framework 4.8 or later. Windows executables are Authenticode-unsigned. The optional Cohere offline setup has its own ZIP. / Windows 10/11 x64에서 사용할 수 있습니다. 온라인 설치에는 인터넷 연결과 .NET Framework 4.8 이상이 필요합니다. Windows 실행 파일은 Authenticode 미서명입니다. 선택형 Cohere 오프라인 환경은 전용 ZIP으로 준비합니다. [Cohere offline setup ZIP](https://github.com/LiveTrack-X/VOICESUBSEP/releases/download/v0.3.8/VOICESUBSEP-0.3.8-Cohere-Offline-Setup.zip)

## What to expect / 알아둘 점

Speech recognition and speaker labels are drafts: listen to the original before publishing. Quiet speech, overlapping voices, music and noise can cause misses or wrong assignments. Speaker diarization does not separate mixed audio or restore inaudible words. The new speaker-review suggestions are not automatic corrections, and real-audio accuracy gains have not been measured.

음성 인식과 화자 표시는 초안입니다. 공개하기 전에 원본을 확인하세요. 작은 목소리·겹친 대화·음악·잡음은 누락이나 오배정을 만들 수 있습니다. 화자 분석은 섞인 음성을 분리하거나 들리지 않는 말을 복원하지 않습니다. 새 미배정 검토 후보는 자동 수정이 아니며 실제 음성의 정확도 개선은 아직 측정하지 않았습니다.

Project files save edits and references, **not the original media**. Keep the source file and a separate project backup. / 프로젝트 파일에는 편집 내용과 참조 정보가 저장되며 **원본 미디어는 포함되지 않습니다.** 원본과 별도 프로젝트 백업을 함께 보관하세요.

## 0.3.8 / 변경 사항

| Workflow / 작업 | New in 0.3.8 / 달라진 점 |
| --- | --- |
| Subtitles / 자막 | Quick SRT, dialogue-only SRT, styled ASS and word highlighting / SRT 바로 저장, 대사만 SRT, 스타일·단어 강조 ASS |
| Editing / 편집 | Continuous transcript, word snapping, reviewed gap removal and draggable caption positions / 대본 연속 스크롤, 단어 경계 맞춤, 검토 후 공백 제외, 자막 위치 드래그 |
| Longer videos / 긴 영상 | Optional reusable 720p preview. Transcription and final export use the original / 재사용 가능한 720p 미리보기. 전사와 최종 출력에는 원본 사용 |
| Video / 영상 | Up to 10 seconds of test output, 720p–4K and portrait MP4, CPU or automatic GPU encoding, EDL/XML cut lists / 최대 10초 시험 출력, 720p~4K·세로 MP4, CPU 또는 GPU 자동 인코딩, EDL·XML 컷 목록 |

[0.3.8 release record / 릴리즈 기록](docs/releases/v0.3.8.md) · [Editing guide / 편집 방법](docs/USER-GUIDE.md#4-자막인물타임라인-편집) · [Cohere offline setup / 오프라인 모델 준비](docs/MODEL-SETUP.md#cohere-transcribe-2-로컬-준비)

## Learn more / 더 알아보기

- [User guide / 사용자 가이드](docs/USER-GUIDE.md)
- [Feature status and remaining work / 기능 현황과 남은 작업](docs/FEATURE-STATUS.md)
- [All documentation / 문서 목차](docs/INDEX.md)
- [Speaker-assignment strategy / 화자 배정 개선 전략](docs/SPEAKER-ASSIGNMENT-STRATEGY.md)
- [Dependency notices and redistribution terms / 의존성 고지와 재배포 조건](docs/BUNDLED-NOTICES.md)
- [GitHub repository / GitHub 저장소](https://github.com/LiveTrack-X/VOICESUBSEP)

## Run from source / 소스에서 실행

Requires Node.js 22.12+, npm, uv and FFmpeg/FFprobe on `PATH`. Setup creates a Python 3.12 environment. Model weights are separate. This is for development; installer users do not need these tools.

Node.js 22.12 이상, npm, uv, `PATH`에 등록된 FFmpeg/FFprobe가 필요합니다. setup은 Python 3.12 환경을 준비합니다. 모델 가중치는 별도입니다. 개발 환경용이며 설치형 사용자는 아래 도구를 준비할 필요가 없습니다.

```powershell
powershell -NoProfile -File .\scripts\setup.ps1 -Check
powershell -NoProfile -File .\scripts\setup.ps1
npm start
```

See [development and release documentation](docs/INDEX.md#development-and-release--개발배포). / 자세한 개발·배포 문서는 [문서 목차](docs/INDEX.md#development-and-release--개발배포)를 참고하세요.
