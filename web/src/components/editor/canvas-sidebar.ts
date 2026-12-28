import { createContext } from "react";

export const CanvasSidebar = createContext<(open: boolean | undefined) => void>(() => {});
