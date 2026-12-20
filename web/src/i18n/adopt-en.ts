export const adoptEn = {
  action: "Apply to video",
  title: "Apply to video",
  remake: (minutes: number | undefined) =>
    minutes === undefined
      ? "The AI will remake the changed cuts in the video. It can take a few minutes."
      : `The AI will remake the changed cuts in the video. Last time it took about ${minutes} min.`,
  summary: (cuts: string, scenes: string, time: string, multiple: boolean) =>
    `${multiple ? "Cuts" : "Cut"} ${cuts} → film ${multiple ? "scenes" : "scene"} ${scenes} (${time})`,
  apply: "Apply",
  cancel: "Cancel",
  choose: "Cuts to apply",
  cut: (number: number) => `Cut ${number}`,
  checking: "Checking the cuts…",
  pick: "Pick at least one cut.",
  body: (cuts: string) => `Apply only the selected cuts to the video: cuts ${cuts}`,
  opening: "opening",
  video: "video",
  longerMoved: (subject: string, amount: string, scenes: string) =>
    `The ${subject} gets ${amount}s longer, so scenes ${scenes} start ${amount}s later.`,
  shorterMoved: (subject: string, amount: string, scenes: string) =>
    `The ${subject} gets ${amount}s shorter, so scenes ${scenes} start ${amount}s earlier.`,
  longer: (subject: string, amount: string) => `The ${subject} gets ${amount}s longer.`,
  shorter: (subject: string, amount: string) => `The ${subject} gets ${amount}s shorter.`,
  moved: (scenes: string, multiple: boolean) =>
    `${multiple ? `Scenes ${scenes} start` : `Scene ${scenes} starts`} at a different time.`,
  sound: "Music and sound stay where they are.",
  stale: "The video changed since you checked. Check the cuts again.",
  touched: (scenes: string, multiple: boolean) =>
    `${multiple ? "Scenes" : "Scene"} ${scenes} changed in the video after this row was made. Applying replaces that change with this one.`,
  missing: (cuts: string, multiple: boolean) =>
    `${multiple ? `Cuts ${cuts} aren't` : `Cut ${cuts} isn't`} in the video. Pick the cuts again.`,
  pieces: (cuts: string, multiple: boolean) =>
    `${multiple ? `Cuts ${cuts} play` : `Cut ${cuts} plays`} in several pieces in the video. Pick the cuts again.`,
};
