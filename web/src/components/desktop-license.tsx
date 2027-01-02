import { useEffect, useRef, useState } from "react";

import { LicenseKeyForm } from "@/components/license-key-form";
import { Dialog, DialogContent } from "@/components/ui/dialog";

import type { AccountState, CutfacDesktop } from "../desktop.ts";

interface DesktopLicenseProps {
  desktop: CutfacDesktop;
  closeOnSignIn?: boolean;
}

interface LicenseSession {
  open: boolean;
  id: number;
}

function closeIfCurrent(
  sessionRef: { current: LicenseSession },
  setOpen: (open: boolean) => void,
  expected: number,
) {
  if (sessionRef.current.open && sessionRef.current.id === expected) {
    sessionRef.current.open = false;
    sessionRef.current.id += 1;
    setOpen(false);
  }
}

/** The desktop app's license key dialog, which its menu and the board's plan card open. */
export function DesktopLicense({ desktop, closeOnSignIn = false }: DesktopLicenseProps) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [sessionId, setSessionId] = useState(0);
  const sessionRef = useRef<LicenseSession>({ open: false, id: 0 });

  useEffect(
    () =>
      desktop.onLicenseKeyRequest((hasKey) => {
        setSaved(hasKey);

        if (!sessionRef.current.open) {
          sessionRef.current.id += 1;
          sessionRef.current.open = true;
          setSessionId(sessionRef.current.id);
        }

        setOpen(true);
      }),
    [desktop],
  );

  function handleOpenChange(next: boolean) {
    sessionRef.current.open = next;

    if (!next) sessionRef.current.id += 1;

    setOpen(next);
  }

  useEffect(() => {
    if (!open || !closeOnSignIn) return;

    let active = true;
    let received = false;
    let wasSignedIn: boolean | undefined;

    const receive = (state: AccountState) => {
      if (!active) return;

      if (
        state.status === "signing-in" ||
        (state.status === "refreshing" && wasSignedIn === false)
      ) {
        if (wasSignedIn === undefined) wasSignedIn = false;

        return;
      }

      if (
        wasSignedIn === false &&
        state.signedIn &&
        state.user !== null &&
        state.status === "signed-in"
      )
        closeIfCurrent(sessionRef, setOpen, sessionId);

      wasSignedIn = state.signedIn;
    };

    const unsubscribe = desktop.account.onChange((state) => {
      received = true;
      receive(state);
    });

    void desktop.account.get().then(
      (state) => {
        if (active && !received) receive(state);
      },
      () => undefined,
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [open, closeOnSignIn, desktop, sessionId]);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <LicenseKeyForm
          key={sessionId}
          desktop={desktop}
          saved={saved}
          onSaved={() => closeIfCurrent(sessionRef, setOpen, sessionId)}
        />
      </DialogContent>
    </Dialog>
  );
}
