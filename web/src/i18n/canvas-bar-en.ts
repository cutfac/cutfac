export const canvasBarEn = {
  saved: "Saved",
  edits: (count: number) => `${count} ${count === 1 ? "edit" : "edits"}`,
  viewing: (before: string) => `Viewing: ${before}`,
  versionCompare: "Compare versions…",
  compareToggle: (label: string) => `View: ${label}`,
  make: "Make video",
  makeWithRequest: "Add a request and make…",
  detach: "Open in new window",
  dock: "Move back to main window",
  exit: "Back to editor",
};
