export const timelineWordMessages: Record<string, readonly [string, string, string, string]> = {
  "단어 맞춤": ["Snap to words", "単語にスナップ", "吸附到词", "Ajustar a palabras"],
  "자막 경계를 드래그하면 같은 화자의 단어 경계에 맞춥니다.": [
    "Drag caption edges to snap to the same speaker’s word boundaries.",
    "字幕の端をドラッグすると同じ話者の単語の境界に揃います。",
    "拖动字幕边缘时，吸附到同一说话人的词边界。",
    "Arrastra los bordes del subtítulo para ajustarlos a las palabras del mismo hablante.",
  ],
  "단어를 보려면 더 확대하세요.": ["Zoom in further to see words.", "さらに拡大すると単語が表示されます。", "继续放大以查看单词。", "Amplía más para ver palabras."],
  "발화 공백 검토": ["Review pauses", "発話の間を確認", "检查停顿", "Revisar pausas"],
  "단어 사이의 시간으로 찾은 후보입니다. 음악이나 인식되지 않은 말이 있을 수 있으니 듣고 선택하세요. 원본은 유지됩니다.": [
    "These gaps between words may contain music or unrecognized speech. Listen before selecting. Your original stays intact.",
    "単語の間隔から検出した候補です。音楽や未認識の音声が含まれる場合があるため、試聴して選んでください。元の素材は維持されます。",
    "这些候选停顿来自单词之间的时间间隔，可能有音乐或未识别的语音。请试听后选择。原始内容将保留。",
    "Estas pausas entre palabras pueden contener música o voz sin reconocer. Escúchalas antes de elegir. Se conserva el original.",
  ],
  "최소 공백": ["Minimum pause", "最短の間隔", "最短停顿", "Pausa mínima"],
  "양쪽에 남길 시간": ["Keep on each side", "前後に残す長さ", "两侧各保留", "Conservar a cada lado"],
  "조건에 맞는 공백이 없습니다. 단어 시간이 있는 자막이 필요합니다.": [
    "No pauses match. Captions need word timings.", "該当する間隔がありません。単語の時刻がある字幕が必要です。",
    "没有符合条件的停顿。需要带有词时间戳的字幕。", "No hay pausas que coincidan. Se necesitan subtítulos con tiempos por palabra.",
  ],
  "앞뒤 포함 듣기": ["Play with context", "前後を含め試聴", "连同前后试听", "Oír con contexto"],
  "앞뒤 포함 듣기 {range}": ["Play {range} with context", "{range} の前後を含め試聴", "连同前后试听 {range}", "Oír {range} con contexto"],
  "선택 {count}개 · {time} 단축": ["{count} selected · Save {time}", "{count}件選択 · {time}短縮", "已选 {count} 处 · 缩短 {time}", "{count} elegidas · Se acorta {time}"],
  "선택한 공백 제외": ["Exclude selected pauses", "選択した間を除外", "排除所选停顿", "Excluir pausas elegidas"],
};
