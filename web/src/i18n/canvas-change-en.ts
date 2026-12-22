export const canvasChangeEn = {
  request: "Canvas",
  changedOnBoard: "That item changed on the board.",
  changed: (count: number) =>
    count === 1 ? "The agent changed 1 canvas item" : `The agent changed ${count} canvas items`,
  skipped: (count: number) =>
    count === 1
      ? "1 changed in the meantime, so it was skipped"
      : `${count} changed in the meantime, so they were skipped`,
  repeated: (count: number) =>
    count === 1 ? "1 item was already there" : `${count} items were already there`,
  undone: "Undone",
  undoSkipped: (count: number) =>
    count === 1
      ? "1 changed in the meantime, so it was left as it was"
      : `${count} changed in the meantime, so they were left as they were`,
  undo: "Undo",
  dismiss: "Dismiss",
  requestChanged: (count: number) =>
    count === 1 ? "Changed 1 on canvas" : `Changed ${count} on canvas`,
  skippedCount: (count: number) => `${count} skipped`,
  repeatedNotes: (count: number) =>
    count === 1 ? "1 item was already on the canvas" : `${count} items were already on the canvas`,
  undoneShort: "Undone",
  writeTimedOut: "The server didn't answer in time, so the canvas change may not be saved",
  notLoaded: "Couldn't load the latest canvas from the server",
  reload: "Reload",
};
