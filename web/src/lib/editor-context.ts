import { createContext } from "react";

import type { EditorSession } from "./editor-session.ts";

export const EditorContext = createContext<EditorSession | undefined>(undefined);
