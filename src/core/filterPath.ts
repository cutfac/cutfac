// FFmpeg splits filter options on ':' and the filter graph on ',' and ';'. Level 1 protects the
// option value, level 2 the whole filter, and each level needs its own backslashes and quotes.
const escapeOption = (value: string) =>
  value.replaceAll("\\", "\\\\").replaceAll(":", "\\:").replaceAll("'", "\\'");

const escapeGraph = (value: string) =>
  value
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'")
    .replaceAll(",", "\\,")
    .replaceAll(";", "\\;")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");

/** A file path as one value inside an FFmpeg filter graph, such as `lut3d=file=` or `sendcmd=f=`. */
export const filterPath = (path: string) => escapeGraph(escapeOption(path));
