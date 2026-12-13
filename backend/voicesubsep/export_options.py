"""Shared API controls for project renders and mixer renders. No paths or filter expressions."""
from __future__ import annotations

import json
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_ASS_BYTES = 16 * 1024**2
RESOLUTIONS = {"720p": (1280, 720), "1080p": (1920, 1080), "2160p": (3840, 2160), "vertical": (1080, 1920)}
_BAD_TEXT = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_STYLE = re.compile(r"Caption[0-9]{1,7}(?:Box|Shadow)?")
_STAMP = re.compile(r"[0-9]{1,4}:[0-5][0-9]:[0-5][0-9]\.[0-9]{2}")
_COLOR = r"\\1c&H[0-9a-fA-F]{6}&"
_TIMED = r"\\t\([0-9]{1,10},[0-9]{1,10},"
_NUMBER = r"[0-9]{1,6}(?:\.[0-9]{1,18})?"
_TAG = re.compile(
    r"\{(?:\\pos\(-?" + _NUMBER + r",-?" + _NUMBER + r"\)\\an[1-9](?:\\blur[0-9]{1,2}(?:\.[0-9]{1,18})?)?"
    r"|" + _COLOR + r"(?:" + _TIMED + _COLOR + r"\)){0,2}"
    r"(?:" + _TIMED + r"\\fscx114\\fscy114\)" + _TIMED + r"\\fscx100\\fscy100\)|\\fscx100\\fscy100)?)\}")
_LITERAL = re.compile(r"\\(?:N|[{}]|\u200b)|[^\\{}]+")


def validate_ass(text: str) -> None:
    """Only allow the editor's standalone ASS subset, including escaped literal braces.

    The renderer writes this to a fixed private file and uses the ASS filter
    directly. Do not pass subtitle text, font locations or filenames into a graph.
    """
    if not isinstance(text, str) or len(text.encode("utf-8")) > MAX_ASS_BYTES:
        raise ValueError("Subtitle data exceeds 16 MiB.")
    text = text.removeprefix("\ufeff").replace("\r\n", "\n")
    if _BAD_TEXT.search(text):
        raise ValueError("Invalid control character in subtitles.")
    sections = ("[Script Info]", "[V4+ Styles]", "[Events]")
    section = -1
    styles: set[str] = set()
    events = 0
    for line in text.split("\n"):
        if not line or line.startswith(";"):
            continue
        if section < 2 and line == sections[section + 1]:
            section += 1
            continue
        if section == 0 and line.startswith(("Title: ", "ScriptType: ", "ScaledBorderAndShadow: ",
                                             "YCbCr Matrix: ", "WrapStyle: ")):
            continue
        if section == 0 and re.fullmatch(r"PlayRes[XY]: [1-9][0-9]{1,3}", line):
            continue
        if section in (1, 2) and re.fullmatch(r"Format: [A-Za-z0-9, ]{1,512}", line):
            continue
        if section == 1 and line.startswith("Style: "):
            fields = line[7:].split(",")
            if (len(fields) != 23 or not _STYLE.fullmatch(fields[0]) or not fields[1] or len(fields[1]) > 120
                    or re.search(r"[/\\:{}]", fields[1]) or not re.fullmatch(_NUMBER, fields[2])
                    or not 1 <= float(fields[2]) <= 256
                    or not all(re.fullmatch(r"&H[0-9A-Fa-f]{8}", c) for c in fields[3:7])
                    or not all(re.fullmatch("-?" + _NUMBER, v) for v in fields[7:])
                    or any(abs(float(v)) > 500 for v in fields[7:])):
                raise ValueError("Invalid ASS style.")
            styles.add(fields[0])
            continue
        if section == 2 and line.startswith("Dialogue: "):
            fields = line[10:].split(",", 9)
            if (len(fields) != 10 or fields[0] not in {"0", "1"} or not _STAMP.fullmatch(fields[1])
                    or not _STAMP.fullmatch(fields[2]) or fields[3] not in styles
                    or fields[4:9] != ["", "0", "0", "0", ""]):
                raise ValueError("Invalid ASS dialogue.")
            body = fields[9]
            pos = 0
            while pos < len(body):
                match = _LITERAL.match(body, pos) or _TAG.match(body, pos)
                if not match:
                    raise ValueError("Unsupported ASS override.")
                pos = match.end()
            events += 1
            continue
        raise ValueError("Only editor-generated ASS subtitles are supported.")
    if not events:
        raise ValueError("There are no captions to burn into the output.")


class KeepRange(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    start: float = Field(ge=0)
    end: float = Field(gt=0)


class ExportOptions(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    frameRate: Literal["original", "30", "60"] = "30"
    resolution: Literal["source", "720p", "1080p", "2160p", "vertical"] = "source"
    encoder: Literal["auto", "cpu"] = "cpu"
    normalizeAudio: bool = False
    cutFadeMs: int = Field(default=0, ge=0, le=100)
    expectedKeepRanges: list[KeepRange] | None = Field(default=None, min_length=1, max_length=200)
    subtitleAss: str | None = Field(default=None, max_length=MAX_ASS_BYTES, repr=False)
    projectSnapshot: dict | None = Field(default=None, repr=False)

    @field_validator("projectSnapshot")
    @classmethod
    def bounded_snapshot(cls, value):
        # Match the compact UTF-8 representation used by serializeProject
        # when indentation would take a large transcript over the limit.
        if value is not None and (len(json.dumps(value, ensure_ascii=False, allow_nan=False,
                                                 separators=(",", ":")).encode("utf-8")) > 8 * 1024**2
                                  or value.get("schemaVersion") not in {1, 2}
                                  or not isinstance(value.get("captions"), list)
                                  or not isinstance(value.get("notes"), list)):
            raise ValueError("Invalid or oversized project snapshot.")
        return value

    @model_validator(mode="after")
    def verify_subtitles(self):
        if self.subtitleAss is not None:
            if self.format != "mp4":
                raise ValueError("Burned-in captions require MP4 output.")
            validate_ass(self.subtitleAss)
        return self


def render_options(request: dict) -> dict:
    """Old renderer callbacks need no additional keywords for default exports."""
    keys = [("resolution", "resolution", "source"), ("encoder", "encoder", "cpu"),
            ("vocalModel", "vocal_model", None),
            ("normalizeAudio", "normalize_audio", False), ("cutFadeMs", "cut_fade_ms", 0),
            ("expectedKeepRanges", "expected_ranges", None), ("subtitleAss", "subtitle_ass", None)]
    return {target: request[key] for key, target, default in keys if key in request and request[key] != default}
