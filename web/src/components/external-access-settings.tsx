import { useEffect, useEffectEvent, useRef, useState } from "react";

import { EXTERNAL_ACCESS_CHANGED } from "@/components/external-access-approval";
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
import { Switch } from "@/components/ui/switch";

import { desktop, type ExternalAccessSnapshot } from "../desktop.ts";
import { useMessages } from "../i18n/index.ts";
import { errorText } from "../lib/notify.ts";

export function ExternalAccessControls({ reloadSignal }: { reloadSignal?: number }) {
  const headless = desktop?.headless;
  const { agents, externalAccess: t } = useMessages().setup;
  const [snapshot, setSnapshot] = useState<ExternalAccessSnapshot>();
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const writing = useRef(false);
  const pending = useRef(false);

  const load = () => {
    if (!headless?.externalAccess) return;

    if (writing.current) {
      pending.current = true;

      return;
    }

    const turn = ++revision.current;
    headless.externalAccess().then(
      (next) => {
        if (turn !== revision.current) return;
        setSnapshot(next);
        setFailure(undefined);
      },
      (cause: unknown) => {
        if (turn === revision.current) setFailure(t.error(errorText(cause)));
      },
    );
  };

  const refresh = useEffectEvent(load);

  useEffect(() => {
    const reload = () => refresh();
    refresh();
    window.addEventListener("focus", reload);
    window.addEventListener(EXTERNAL_ACCESS_CHANGED, reload);

    return () => {
      window.removeEventListener("focus", reload);
      window.removeEventListener(EXTERNAL_ACCESS_CHANGED, reload);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Connecting an agent invalidates the snapshot even when the bridge is unchanged.
  }, [reloadSignal]);

  const change = (write: () => Promise<ExternalAccessSnapshot>, label?: string) => {
    if (writing.current) return;
    writing.current = true;
    revision.current += 1;
    setBusy(true);
    setFailure(undefined);
    write()
      .then(setSnapshot, (cause: unknown) => {
        const detail = errorText(cause);
        setFailure(label === undefined ? t.error(detail) : t.revokeError(label, detail));
      })
      .finally(() => {
        writing.current = false;
        setBusy(false);

        if (pending.current) {
          pending.current = false;
          load();
        }
      });
  };

  if (!headless?.externalAccess) return null;

  return (
    <ItemGroup>
      <Item variant="row">
        <ItemContent>
          <ItemTitle>{t.title}</ItemTitle>
          {snapshot && (
            <ItemDescription>
              {snapshot.enabled ? t.descriptionOn : t.descriptionOff}
            </ItemDescription>
          )}
          {failure && (
            <SelectionArea role="alert" className="text-xs break-words text-destructive">
              {failure}
            </SelectionArea>
          )}
        </ItemContent>
        <ItemActions>
          <Switch
            aria-label={t.toggleLabel}
            checked={snapshot?.enabled ?? false}
            disabled={!snapshot || !headless.setExternalAccess}
            readOnly={busy}
            onCheckedChange={(next) => {
              if (headless.setExternalAccess) change(() => headless.setExternalAccess(next));
            }}
          />
        </ItemActions>
      </Item>
      {snapshot && (
        <>
          <h3 className="py-2 text-xs font-medium text-muted-foreground">{t.approvedTitle}</h3>
          {snapshot.approvedClients.length === 0 && (
            <p className="pb-3 text-sm text-muted-foreground">{t.approvedEmpty}</p>
          )}
          {snapshot.approvedClients.map((client) => {
            const label = client.agent === undefined ? client.label : agents[client.agent];

            return (
              <Item key={client.key} variant="row" size="sm">
                <ItemContent className="min-w-0">
                  <ItemTitle>
                    <SelectionArea className="break-all">{label}</SelectionArea>
                  </ItemTitle>
                  <ItemDescription>
                    {client.source === "preapproved" ? t.sourcePreapproved : t.sourceUser}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || !headless.revokeExternalClient}
                    aria-label={t.revokeClient(label)}
                    onClick={() => {
                      if (headless.revokeExternalClient)
                        change(() => headless.revokeExternalClient(client.key), label);
                    }}
                  >
                    {t.revoke}
                  </Button>
                </ItemActions>
              </Item>
            );
          })}
        </>
      )}
    </ItemGroup>
  );
}
