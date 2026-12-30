# Optional speech tool model provenance

Weights are separate, user-prepared local downloads. No weight is bundled in the installer.

| Model | Immutable revision | Original declaration |
| --- | --- | --- |
| [WeSpeaker ResNet34-LM](https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM) | `f0c48c298fd835726c27956a5d617bad7115627e` | CC-BY-4.0 model weights; the inference implementation is Apache-2.0 |
| [SpeechBrain SepFormer WSJ0-2Mix](https://huggingface.co/speechbrain/sepformer-wsj02mix) | `3a2826343a10e2d2e8a75f79aeab5ff3a2473531` | Apache-2.0 model and runtime |
| [Alibaba Speech Lab MossFormer2 SS 16K](https://huggingface.co/alibabasglab/MossFormer2_SS_16K) | `407cb030cd66340918ebb6c8cc63b18f8592cdbe` | Apache-2.0 model and separation code |

The original WeSpeaker and SepFormer cards are retained verbatim in this directory. WeSpeaker card SHA-256: `af2f6592a73d1333b872f75c6047f24bd1bb53346c0597edc1544140aa9c7e73`. SepFormer card SHA-256: `839e9b410929ccea560c75640438e8c8145ef812ebfe1ecd2ffbcf461edd8829`.

Attribution: WeNet/WeSpeaker contributors for the pretrained speaker model, and SpeechBrain contributors for SepFormer. This application performs preprocessing, similarity scoring, short-window separation and retranscription; it does not modify their weight files. Preserve original attribution and license references when redistributing these model files. Model outputs are experimental candidates, not identity or transcription guarantees.

License references: [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/), [pinned WeSpeaker pretrained-model declarations](https://github.com/wenet-e2e/wespeaker/blob/9fecd6cb4f47475d01761d87c826298dff4ef18c/docs/pretrained.md), and the original SpeechBrain 1.1.2 Apache license preserved as `SpeechBrain-LICENSE.txt` (SHA-256 `c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4`).

The model manifests in `voice_embedding_cache.py`, `overlap_model_cache.py` and `mossformer.py` specify the required byte lengths and SHA-256 hashes. Downloaded weights are verified before use. The model download process executes no downloaded Python or model YAML.

The optional two-speaker runtime uses the unmodified `models/mossformer2_ss` module from [ClearVoice 0.1.2](https://pypi.org/project/clearvoice/0.1.2/) by Alibaba Speech Lab contributors. The [upstream Apache 2.0 license](https://github.com/modelscope/ClearerVoice-Studio/blob/6b3774dc79c46ae8bed2a4fa5f706f0ac8c75c61/LICENSE) is byte-identical to the copy in `SpeechBrain-LICENSE.txt`. The wheel SHA-256 is `e92f300a6b41b5c0d2bb4a0455db100680581eb62f34a67db0ab5bfad09aa88a`. Only the separation layers and their dependencies are bundled. The [16 kHz weights](https://huggingface.co/alibabasglab/MossFormer2_SS_16K/tree/407cb030cd66340918ebb6c8cc63b18f8592cdbe) are downloaded separately on request.
