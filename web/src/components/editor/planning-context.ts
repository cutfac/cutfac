import { createContext, use } from "react";

import type { usePlanningController } from "./planning-controller.tsx";

export const PlanningContext = createContext<ReturnType<typeof usePlanningController> | undefined>(
  undefined,
);

export const usePlanning = () => use(PlanningContext);
