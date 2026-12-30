"""Review metadata is independent of ASR and the primary subtitle pass."""
import pytest
from voicesubsep import inference


def build(intervals, *, mode="standard", records=None):
    return inference.build_result(records or [], [
        {"Start": a, "End": b, "Speaker": speaker} for a, b, speaker in intervals
    ] if intervals is not None else None, duration=60, speaker_count=2, mode=mode, audio_track=4)


@pytest.mark.parametrize("mode", ["overlap", "standard"])
def test_no_transcript_still_retains_all_detected_pairs_and_track(mode):
    result = build([(0, 60, "a")] + [(2*i, 2*i+.4, "b") for i in range(14)], mode=mode)
    assert not result["captions"]
    queue = result["overlapReview"]
    assert queue["audioTrack"] == 4
    assert len(queue["ranges"]) == 14
    assert queue["ranges"][9] == {"start": 18, "end": 18.4, "speakerIds": ["speaker-1", "speaker-2"]}


def test_identity_changes_are_not_silently_folded_into_a_two_speaker_request():
    data = build([(0, 15, "a"), (0, 1, "a"), (1, 4, "b"), (3, 8, "c"), (8, 9, "b")])
    spans = data["overlapReview"]["ranges"]
    assert [(x["start"], x["end"], x["speakerIds"]) for x in spans] == [
        (1, 3, ["speaker-1", "speaker-2"]),
        (3, 4, ["speaker-1", "speaker-2", "speaker-3"]),
        (4, 8, ["speaker-1", "speaker-3"]),
        (8, 9, ["speaker-1", "speaker-2"]),
    ]


def test_long_activity_splits_without_gaps_or_a_short_tail():
    ranges = build([(0, 55, 1), (0, 60, 2)])["overlapReview"]["ranges"]
    assert ranges[0]["start"] == 0 and ranges[-1]["end"] == 55
    assert all(2 <= r["end"] - r["start"] <= 18 for r in ranges)
    assert all(a["end"] == b["start"] for a, b in zip(ranges, ranges[1:]))


def test_plain_extraction_is_preserved_including_overlap_safety():
    records = [{"start": 3, "end": 4, "text": "여기요", "words": [{"start": 3, "end": 4, "text": "여기요"}]}]
    for intervals in (None, [], [(0, 4, 1), (3, 5, 1)], [(0, 4, 1), (4, 6, 2)]):
        result = build(intervals, records=records)
        assert "overlapReview" not in result and result["captions"][0]["text"] == "여기요"
    caption = build([(0, 4, 1), (2, 6, 2)], records=records)["captions"][0]
    assert caption["speakerId"] is None and not caption["reviewed"]
    assert caption["text"] == "여기요" and "overlap" in caption["reasons"]
    assert caption["words"][0]["start"] == 3 and caption["words"][0]["end"] == 4


def test_distinct_adjacent_solo_speakers_are_hints_only_for_one_continuous_pair():
    for intervals, expected in [
        ([(0, 2, "a"), (1, 4, "b")], ["speaker-1", "speaker-2"]),
        ([(0, 2, "a"), (.5, 4, "b")], None),
        ([(0, 2, "a"), (1.8, 4, "b")], None),
        ([(0, 2, "a"), (1, 2.5, "b")], None),
        ([(0, 4, "a"), (1, 2, "b")], None),
        ([(0, 1, "c"), (1, 2, "a"), (1, 3, "b")], None),
        ([(0, 24, "a"), (1, 30, "b")], None),
        ([(0, 2, "a"), (1, 4, "b"), (1.6, 1.8, "c")], None),
    ]:
        spans = build(intervals)["overlapReview"]["ranges"]
        assert all(span.get("edgeSpeakers") == expected for span in spans)


@pytest.mark.parametrize("rate", [8000,16000])
def test_solo_audio_hint_needs_both_sides_and_simultaneous_audio_in_the_center(rate):
    import numpy as np
    from voicesubsep.overlap_recovery import _edge_streams
    t=np.arange(3*rate)/rate
    stems=np.column_stack([.1*np.sin(2*np.pi*200*t)*(t<2),.1*np.sin(2*np.pi*600*t)*(t>=1)])
    source=stems.sum(1)
    assert _edge_streams(source,stems,rate)==[0,1]
    assert _edge_streams(source,stems[:,::-1],rate)==[1,0]
    assert _edge_streams(source,np.stack([source,source],axis=1),rate) is None
    assert _edge_streams(source,np.stack([source,np.zeros_like(source)],axis=1),rate) is None
    assert _edge_streams(source,stems+.5*stems[:,::-1],rate) is None
    silent=stems.copy()
    silent[rate:rate*2]=0
    assert _edge_streams(silent.sum(1),silent,rate) is None
    assert _edge_streams(source[:int(2.1*rate)],stems[:int(2.1*rate)],rate) is None
