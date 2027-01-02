import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState, type SubmitEvent } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DialogClose, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import type { AccountState, CutfacDesktop } from "../desktop.ts";
import { useAccount } from "../hooks.ts";
import { useMessages, type Messages } from "../i18n/index.ts";
import { CUSTOMER_PORTAL_URL } from "../lib/license.ts";
import { sendFailed } from "../lib/notify.ts";

interface LicenseKeyFormProps {
  desktop: CutfacDesktop;
  /** A key is saved already, so a new one replaces it. */
  saved: boolean;
  onSaved: () => void;
}

type AccountAction = "signIn" | "refresh" | "signOut";

function GoogleMark() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-icon="inline-start"
      className="size-[18px] shrink-0"
    >
      <path
        fill="var(--color-antigravity-from)"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.76h3.56c2.08-1.92 3.28-4.74 3.28-8.09Z"
      />
      <path
        fill="var(--color-antigravity-via)"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.56-2.76c-.99.66-2.26 1.05-3.72 1.05-2.86 0-5.29-1.93-6.16-4.53H2.16v2.84A11 11 0 0 0 12 23Z"
      />
      <path
        fill="var(--color-antigravity-yellow)"
        d="M5.84 14.1a6.66 6.66 0 0 1 0-4.2V7.06H2.16a11 11 0 0 0 0 9.88Z"
      />
      <path
        fill="var(--color-antigravity-to)"
        d="M12 5.37c1.62 0 3.06.56 4.2 1.64l3.15-3.15A10.56 10.56 0 0 0 12 1a11 11 0 0 0-9.84 6.06L5.84 9.9C6.71 7.3 9.14 5.37 12 5.37Z"
      />
    </svg>
  );
}

function accountErrorText(error: string, errors: Messages["account"]["errors"]): string {
  switch (error) {
    case "invalid_code":
    case "storage_unavailable":
    case "browser_failed":
    case "request_failed":
      return errors[error];
    default:
      return error;
  }
}

/**
 * Takes the license key that unlocks the paid plan, inside a dialog. Electron has no text field
 * dialog of its own.
 */
export function LicenseKeyForm({ desktop, saved, onSaved }: LicenseKeyFormProps) {
  const t = useMessages();
  const account = useAccount(desktop);
  const [pending, setPending] = useState<AccountAction | null>(null);

  const user = account?.signedIn ? account.user : null;
  const accountError = account?.error;
  const openingSignIn = pending === "signIn";
  const waitingForBrowser = account?.status === "signing-in";
  const signingIn = openingSignIn || waitingForBrowser;
  const refreshing = pending === "refresh" || account?.status === "refreshing";
  const signingOut = pending === "signOut";

  function runAccount(action: AccountAction, request: () => Promise<AccountState>) {
    setPending(action);
    request()
      .catch(sendFailed)
      .finally(() => setPending((current) => (current === action ? null : current)));
  }

  function handleSignIn() {
    runAccount("signIn", () => desktop.account.signIn());
  }

  function handleRefresh() {
    runAccount("refresh", () => desktop.account.refresh());
  }

  function handleSignOut() {
    runAccount("signOut", () => desktop.account.signOut());
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t.account.dialogTitle}</DialogTitle>
      </DialogHeader>
      <div className="grid gap-4">
        <section className="grid gap-3">
          <div className="grid gap-1">
            <h3 className="text-sm font-medium">{t.account.title}</h3>
            <p className="text-xs text-muted-foreground">{t.account.description}</p>
          </div>
          {user === null ? (
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={handleSignIn}
              disabled={openingSignIn}
              className="w-full"
            >
              {signingIn ? <Spinner data-icon="inline-start" /> : <GoogleMark />}
              {signingIn ? t.account.signingIn : t.account.signInGoogle}
            </Button>
          ) : (
            <div className="grid gap-3 rounded-xl border bg-muted/40 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="grid min-w-0 gap-0.5">
                  {user.name === "" ? null : (
                    <p className="truncate text-sm font-medium">{user.name}</p>
                  )}
                  <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                </div>
                <Badge variant={user.plan === "pro" ? "default" : "secondary"}>
                  {user.plan === "pro" ? t.account.planPro : t.account.planFree}
                </Badge>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleRefresh}
                  disabled={refreshing || signingOut || signingIn}
                >
                  {refreshing ? <Spinner data-icon="inline-start" /> : null}
                  {refreshing ? t.account.refreshing : t.account.refresh}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleSignOut}
                  disabled={signingOut || refreshing}
                >
                  {t.account.signOut}
                </Button>
              </div>
            </div>
          )}
          {accountError === undefined ? null : (
            <p className="text-xs text-destructive select-text" role="alert">
              {accountErrorText(accountError, t.account.errors)}
            </p>
          )}
        </section>
        <Separator />
        <LegacyLicenseSection
          key={user?.id ?? ""}
          desktop={desktop}
          saved={saved}
          signedIn={user !== null}
          onSaved={onSaved}
        />
      </div>
    </>
  );
}

function LegacyLicenseSection({
  desktop,
  saved,
  signedIn,
  onSaved,
}: {
  desktop: CutfacDesktop;
  saved: boolean;
  signedIn: boolean;
  onSaved: () => void;
}) {
  const t = useMessages();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"invalid" | "unchanged" | null>(null);
  const [licenseChosen, setLicenseChosen] = useState<boolean | undefined>(undefined);
  const mounted = useRef(true);
  const ready = key.trim() !== "" && !busy;
  const licenseOpen = licenseChosen ?? (saved || error !== null);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  function submit(event: SubmitEvent) {
    event.preventDefault();

    if (!ready) return;

    setBusy(true);
    setError(null);
    desktop
      .setLicenseKey(key)
      .then((check) => {
        if (!mounted.current) return;

        if (check === "invalid" || check === "unchanged") {
          setError(check);
          setLicenseChosen(true);

          return;
        }

        onSaved();

        if (check === "granted") toast.success(t.license.granted);
        else toast.warning(t.license[check]);
      })
      .catch((cause) => {
        if (mounted.current) sendFailed(cause);
      })
      .finally(() => {
        if (mounted.current) setBusy(false);
      });
  }

  return (
    <Collapsible open={licenseOpen} onOpenChange={setLicenseChosen}>
      <CollapsibleTrigger
        render={<Button type="button" variant="quiet" size="xs" className="-ml-2" />}
      >
        <ChevronRightIcon
          data-icon="inline-start"
          className={cn("transition-transform", licenseOpen && "rotate-90")}
        />
        {t.account.haveLicenseKey}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <form onSubmit={submit} className="mt-3 grid gap-4">
          <Field data-invalid={error !== null}>
            <div className="grid gap-1">
              <FieldLabel htmlFor="license-key">{t.account.licenseSection}</FieldLabel>
              <p className="text-xs text-muted-foreground select-text">
                {t.license.description((text) => (
                  <a
                    href={CUSTOMER_PORTAL_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline underline-offset-4 hover:text-foreground"
                  >
                    {text}
                  </a>
                ))}
              </p>
            </div>
            <Input
              id="license-key"
              required
              autoComplete="off"
              spellCheck={false}
              aria-invalid={error !== null}
              aria-describedby={error !== null ? "license-error" : undefined}
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setError(null);
              }}
              placeholder={t.license.placeholder}
            />
            {error !== null ? (
              <FieldError id="license-error" className="select-text">
                {t.license[error]}
              </FieldError>
            ) : saved ? (
              <FieldDescription>{t.license.replace}</FieldDescription>
            ) : null}
          </Field>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>
              {t.common.cancel}
            </DialogClose>
            <Button type="submit" variant={signedIn ? "default" : "secondary"} disabled={!ready}>
              {busy ? <Spinner data-icon="inline-start" /> : null}
              {busy ? t.license.checking : t.license.save}
            </Button>
          </DialogFooter>
        </form>
      </CollapsibleContent>
    </Collapsible>
  );
}
