import { useEffect, useEffectEvent, useRef, useState } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@/components/ui/item";

import { desktop, type ClaudeAllowPreset } from "../desktop.ts";
import { useMessages } from "../i18n/index.ts";
import { errorText } from "../lib/notify.ts";

export function ClaudeAllowPresetCard({ claudeDetected }: { readonly claudeDetected: boolean }) {
  const headless = desktop?.headless;
  const t = useMessages().setup.claudeAllowPreset;
  const [preset, setPreset] = useState<ClaudeAllowPreset>();
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const writing = useRef(false);
  const pending = useRef(false);

  const load = () => {
    if (!headless?.claudeAllowPreset || !headless.setClaudeAllowPreset) return;

    if (writing.current) {
      pending.current = true;

      return;
    }

    const turn = ++revision.current;
    headless.claudeAllowPreset().then(
      (next) => {
        if (turn !== revision.current) return;
        setPreset(next);
        setFailure(undefined);
      },
      (cause: unknown) => {
        if (turn !== revision.current) return;
        setPreset(undefined);
        setFailure(errorText(cause));
      },
    );
  };

  const refresh = useEffectEvent(load);

  useEffect(() => {
    const reload = () => refresh();
    refresh();
    window.addEventListener("focus", reload);

    return () => window.removeEventListener("focus", reload);
  }, []);

  const change = () => {
    if (
      !headless?.setClaudeAllowPreset ||
      !preset ||
      preset.collision !== undefined ||
      writing.current
    )
      return;
    writing.current = true;
    revision.current += 1;
    setBusy(true);
    setFailure(undefined);
    headless
      .setClaudeAllowPreset(!preset.enabled)
      .then(setPreset, (cause: unknown) => setFailure(t.error(errorText(cause))))
      .finally(() => {
        writing.current = false;
        setBusy(false);

        if (pending.current) {
          pending.current = false;
          load();
        }
      });
  };

  if (!headless?.claudeAllowPreset || !headless.setClaudeAllowPreset) return null;

  if (!claudeDetected && !preset?.enabled) return null;

  const alert = preset?.collision ?? failure;

  return (
    <ItemGroup>
      <Item variant="outline">
        <ItemContent className="min-w-0">
          <ItemTitle>{t.title}</ItemTitle>
          <ItemDescription>{t.description}</ItemDescription>
          {preset && (
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-muted-foreground">{t.file}</dt>
              <SelectionArea render={<dd />} className="font-mono break-all">
                {preset.path}
              </SelectionArea>
              <dt className="text-muted-foreground">{t.rule}</dt>
              <SelectionArea render={<dd />} className="font-mono break-all">
                {preset.rule}
              </SelectionArea>
            </dl>
          )}
          {alert !== undefined && (
            <SelectionArea role="alert" className="text-xs break-words text-destructive">
              {alert}
            </SelectionArea>
          )}
        </ItemContent>
        {preset && (
          <ItemActions>
            <Button
              variant="outline"
              size="sm"
              disabled={busy || preset.collision !== undefined}
              onClick={change}
            >
              {preset.enabled ? t.remove : t.allow}
            </Button>
          </ItemActions>
        )}
      </Item>
    </ItemGroup>
  );
}
