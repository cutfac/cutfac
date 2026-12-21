import type { ItemDetail } from "../web/src/api.ts";
import { EditorSessions } from "../web/src/lib/editor-sessions.ts";
import type { EditorSnapshot } from "../web/src/lib/editor-snapshot.ts";

export const snapshot = (id: string, extra: Partial<EditorSnapshot> = {}): EditorSnapshot => ({
  id,
  time: 0,
  muted: false,
  target: {},
  loop: true,
  tab: "chat",
  message: "",
  versions: 1,
  boxMessage: "",
  boxVersions: 1,
  attachments: [],
  boxAttachments: [],
  history: false,
  ...extra,
});

export const episode = (id: string, created = "2026-10-01"): ItemDetail => ({
  revisions: { item: "item", planning: "plan", history: "none", kept: "none" },
  id,
  dir: `items/${id}`,
  running: false,
  media: [],
  references: [],
  docs: {},
  doc: { title: id, status: "drafting", sources: [], sessions: {}, feedback: [], created },
  history: { cursor: 0, entries: [], versions: [], heads: {} },
  updatedAt: 0,
});

export const editor = (sessions: EditorSessions, id: string, route = id) => {
  const session = sessions.open(route);

  session.rememberItem(episode(id));
  sessions.activate(route);

  return session;
};

export const saving = () => {
  const written = { json: "" };

  const sessions = new EditorSessions("/work", null, (value) => {
    written.json = value;
  });

  return { sessions, written };
};
