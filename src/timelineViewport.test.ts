import { describe, expect, it } from "vitest";
import { densityTile } from "./timelineDensity";
import { overviewWindow, tileCovers, wordAtOffset, compactWordLane } from "./timelineViewport";

describe("buffered timeline during playback", () => {
  it("retains a tile across small scrolls and invalidates zoom, resize, DPI and exposed edges", () => {
    const tile = densityTile(200_000, 9000, 10200, 1.25, 192);
    for (const x of [8820, 9010, 9185]) expect(tileCovers(tile, 200_000, x, x + 1200, 1.25)).toBe(true);
    for (const x of [8800, 9200]) expect(tileCovers(tile, 200_000, x, x + 1200, 1.25)).toBe(false);
    expect(tileCovers(tile, 200_000, 9000, 10500, 1.25)).toBe(false);
    expect(tileCovers(tile, 100_000, 9000, 10000, 1.25)).toBe(false);
    expect(tileCovers(tile, 200_000, 9000, 10000, 2)).toBe(false);
    expect(tileCovers(densityTile(900, -20, 930, 1), 900, -20, 930, 1)).toBe(true);
  });
  it("keeps even a five-second overview window visible at either end of an eight-hour project", () => {
    expect(overviewWindow(0, 1, 260)).toEqual({x:0,width:260});
    expect(overviewWindow(0, 5/28800, 260)).toEqual({x:0,width:4});
    expect(overviewWindow(1-5/28800, 1, 260)).toEqual({x:256,width:4});
    expect(overviewWindow(.3, .5, 260)).toEqual({x:78,width:52});
  });
  it("keeps word hits exact with gaps, overlapping words and shared edges", () => {
    const words = [{start:1,end:4},{start:2,end:2.5},{start:2.5,end:3},{start:5,end:6}]
      .map(({start,end}, i)=>({start,end,latestEnd: i===3?6:4, text:String(i),captionId:"c",index:i}));
    expect(wordAtOffset(words, .1)).toBe(-1);
    expect(wordAtOffset(words, 2.49)).toBe(1);
    expect(wordAtOffset(words, 2.5)).toBe(2);
    expect(wordAtOffset(words, 3.5)).toBe(0);
    expect(wordAtOffset(words, 4)).toBe(-1);
    expect(wordAtOffset(words, 5.9)).toBe(3);
    expect(compactWordLane(words, 1)).toBe(false);
    const dense = Array.from({length: 750}, (_,i)=>({...words[0],start:i,end:i+.2}));
    expect(compactWordLane(dense, 5)).toBe(true);
    expect(compactWordLane(dense, 100)).toBe(false);
    // One long interjection in an otherwise dense interview should keep its
    // text without turning the other 749 words into independent buttons.
    const mixed = dense.map((word,i) => i%100===0 ? {...word,end:word.start+3} : word);
    expect(compactWordLane(mixed,5)).toBe(true);
    expect(compactWordLane(dense.map((word,i) => i%2 ? {...word,end:word.start+3} : word),5)).toBe(false);
  });
});

import { waveformRequests } from "./waveformTiles";
import { createPlaybackIndex } from "./captionPlayback";
import { playingCaptionId } from "./captionFollow";
import { nextKeepSpan, sourceToOutput, outputToSource } from "./cuts";

it("never begins a full scan of an eight-hour video at five-minute or 64x zoom", () => {
  for (const visible of [300, 450]) {
    const tiles = waveformRequests(14340, 14750, visible, 28800);
    expect(tiles.map(t => t.start)).toEqual([14400,14100,14700]);
    expect(tiles.every(t=>t.size===300)).toBe(true);
  }
  expect(waveformRequests(28785, 28800, 10, 28800)).toEqual([{start:28770,size:30}]);
  expect(waveformRequests(0, 28800, 28800, 28800)).toEqual([{start:0,size:0}]);
  expect(waveformRequests(20, 42, 30, 42).map(t=>t.size)).toEqual([30,30]);
});

it("preserves filter order and the prior speaker when using an index for follow", () => {
  const cues = Array.from({length:14400},(_,i)=>({id:String(i),start:i*2,end:i*2+11})).reverse();
  const at = createPlaybackIndex(cues);
  for (const t of [0, 5, 200, 14272.1, 28799, 30000]) {
    for (const id of [null, String(Math.floor(t/2)-5)]) {
      expect(at(t,id ?? undefined)[0]?.id ?? null).toEqual(playingCaptionId(cues,t,id));
    }
  }
});

it("seeks near the end of thousands of cuts in logarithmic time and preserves joins", () => {
  let reads = 0;
  const spans = Array.from({length:4000},(_,i)=>({
    sourceStart:i*2,get sourceEnd(){ reads++; return i*2+1; },outputStart:i,outputEnd:i+1,
  }));
  expect(nextKeepSpan(7997,spans)).toBe(spans[3999]);
  expect(nextKeepSpan(7999,spans)).toBeUndefined();
  expect(sourceToOutput(7997,spans)).toBeNull();
  expect(sourceToOutput(7999,spans)).toBe(4000);
  expect(outputToSource(3999,spans)).toBe(7998);
  expect(reads).toBeLessThan(80);
});
