import { Columns2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";

import { useMessages } from "../../i18n/index.ts";

export function StripCompareButton({ number, compare }: { number: number; compare: () => void }) {
  const t = useMessages().strip;

  return (
    <Button size="xs" variant="secondary" title={t.compareCutTip(number)} onClick={compare}>
      <Columns2Icon />
      {t.compareCut(number)}
    </Button>
  );
}
