export const canvasSelectEn = {
  ask: (numbers: string, multiple: boolean) =>
    `What should change in ${multiple ? "shots" : "shot"} ${numbers}?`,
  inspect: "Inspect",
  tryAnother: "Try another version",
  tryThree: "Try 3 variations",
  combineCuts: "Combine into new row",
  incompatibleArtwork: "Selected cuts have different frame sizes and cannot be combined.",
  tooManyArtworkAssets: "Selected cuts use more than 128 artwork assets and cannot be combined.",
  crossRowComposerHint: "Combine selected cuts into a new row or press Esc to clear.",
  mixSuffix: "Mix",
  actions: "Selection actions",
};
