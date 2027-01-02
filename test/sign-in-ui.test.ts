import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";

import { act, createElement, Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";

import type {
  AccountState,
  AccountUser,
  CutfacDesktop,
  CutfacOnboarding,
  LicenseCheck,
} from "../web/src/desktop.ts";
import { FakeElement, installFakeWindow, main } from "./canvasWindowDom.ts";

installFakeWindow();

const computedStyle = {
  display: "block",
  visibility: "visible",
  overflow: "visible",
  overflowX: "visible",
  overflowY: "visible",
  position: "static",
  animationName: "none",
  animationDuration: "0s",
  animationTimingFunction: "ease",
  transitionProperty: "none",
  transitionDuration: "0s",
  getPropertyValue: () => "",
};

const mainPatches = [
  ["getComputedStyle", () => computedStyle],
  ["KeyboardEvent", Event],
  ["FocusEvent", Event],
  ["MouseEvent", Event],
] as const;

const savedMain = new Map<string, PropertyDescriptor | undefined>();

type FakeInput = FakeElement & { value?: string };

const appIcon = async () => ({ icon: "data:image/png;base64,iVBORw0KGgo=", name: "Cutfac" });

// SAFETY: These screens only call the bridge's appIcon.
const onboardingFixture = { appIcon } as CutfacOnboarding;

const maker: AccountUser = {
  id: "u1",
  email: "maker@example.com",
  name: "Maker",
  avatarUrl: null,
  plan: "pro",
};

const freeUser: AccountUser = { ...maker, id: "u2", email: "free@example.com", plan: "free" };

const signedOut: AccountState = { signedIn: false, user: null, status: "signed-out" };

const signingIn: AccountState = { signedIn: false, user: null, status: "signing-in" };

const signedInPro: AccountState = { signedIn: true, user: maker, status: "signed-in" };

const signedInFree: AccountState = { signedIn: true, user: freeUser, status: "signed-in" };

let original: typeof import("../web/src/desktop.ts");

let restoreFrame: (() => void) | undefined;

beforeAll(async () => {
  for (const [key, value] of mainPatches) {
    savedMain.set(key, Object.getOwnPropertyDescriptor(main, key));
    Object.defineProperty(main, key, { value, configurable: true, writable: true });
  }

  original = { ...(await import("../web/src/desktop.ts")) };
  await import("../web/src/i18n/index.ts");
  const frame = await import("../web/src/components/onboarding/frame.tsx");

  const spy = spyOn(frame, "OnboardingFrame").mockImplementation(({ children }) =>
    createElement(Fragment, null, children),
  );

  restoreFrame = () => spy.mockRestore();
});

afterAll(() => {
  restoreFrame?.();
  mock.module("../web/src/desktop.ts", () => original);

  for (const [key, descriptor] of savedMain) {
    if (descriptor !== undefined) Object.defineProperty(main, key, descriptor);
    else Reflect.deleteProperty(main, key);
  }

  savedMain.clear();
});

function testAccount(initial: AccountState, signInState?: AccountState) {
  let state = initial;
  const listeners = new Set<(state: AccountState) => void>();

  const publish = (next: AccountState) => {
    state = next;

    for (const listener of listeners) listener(next);
  };

  const signIn = mock(async () => {
    if (signInState !== undefined) publish(signInState);

    return state;
  });

  const account: CutfacDesktop["account"] = {
    get: async () => state,
    signIn,
    refresh: async () => state,
    signOut: async () => state,
    onChange: (listener) => {
      listeners.add(listener);

      return () => void listeners.delete(listener);
    },
  };

  return {
    account,
    signIn,
    emit: (next: AccountState) =>
      act(async () => {
        publish(next);
      }),
  };
}

function testDesktop(
  account: ReturnType<typeof testAccount>,
  setLicenseKey: CutfacDesktop["setLicenseKey"] = async () => "granted",
) {
  const licenseListeners = new Set<(saved: boolean) => void>();

  const requestLicenseKey = mock(() => {
    for (const listener of licenseListeners) listener(false);
  });

  const bridge: Partial<CutfacDesktop> = {
    account: account.account,
    onboarding: onboardingFixture,
    requestLicenseKey,
    onLicenseKeyRequest: (listener: (saved: boolean) => void) => {
      licenseListeners.add(listener);

      return () => void licenseListeners.delete(listener);
    },
    setLicenseKey,
    onNewVideoLinkWaiting: () => () => {},
    onQuitting: () => () => {},
  };

  // SAFETY: These tests only exercise the account and license calls on the bridge.
  return bridge as CutfacDesktop;
}

function useDesktop(desktop: CutfacDesktop | undefined) {
  mock.module("../web/src/desktop.ts", () => ({ ...original, desktop }));
}

const welcomeProps = {
  onboarding: onboardingFixture,
  step: undefined,
};

const elements = (root: FakeElement): FakeElement[] => [
  root,
  ...root.children.flatMap((child) => elements(child)),
];

const button = (root: FakeElement, text: string) =>
  elements(root).find((el) => el.localName === "button" && el.textContent === text);

const licenseInput = (root: FakeElement) =>
  // SAFETY: The license key field is an input FakeElement whose value React sets as a property.
  elements(root).find((el) => el.getAttribute("id") === "license-key") as FakeInput | undefined;

const ancestor = (node: FakeElement, match: (el: FakeElement) => boolean) => {
  let current: FakeElement | undefined = node;

  while (current !== undefined) {
    if (match(current)) return current;

    current = current.parentNode instanceof FakeElement ? current.parentNode : undefined;
  }

  return undefined;
};

const eventTargetRoot = (target: FakeElement): FakeElement =>
  ancestor(target, (el) => el.parentNode === main.document.body) ?? main.document.body;

const closestForm = (target: FakeElement) => ancestor(target, (el) => el.localName === "form");

async function click(root: FakeElement, target: FakeElement | undefined) {
  if (!target) throw new Error(`Missing button in ${root.textContent}`);

  expect(target.hasAttribute("disabled")).toBe(false);
  const dispatcher = eventTargetRoot(target);

  await act(async () => {
    const event = new Event("click", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "target", { value: target });
    dispatcher.dispatchEvent(event);

    const form = closestForm(target);

    if (target.localName === "button" && target.getAttribute("type") === "submit" && form) {
      const submit = new Event("submit", { bubbles: true, cancelable: true });
      Object.defineProperty(submit, "target", { value: form });
      dispatcher.dispatchEvent(submit);
    }
  });
}

async function type(root: FakeElement, input: FakeInput | undefined, text: string) {
  if (!input) throw new Error(`Missing license input in ${root.textContent}`);

  const dispatcher = eventTargetRoot(input);

  await act(async () => {
    Object.assign(input, { type: "text", attachEvent: () => {}, detachEvent: () => {} });
    input.value = text;

    for (const [name, init] of [
      ["focusin", {}],
      ["keydown", { key: "y", keyCode: 89 }],
    ] as const) {
      const event = new Event(name, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "target", { value: input });
      Object.assign(event, init);
      dispatcher.dispatchEvent(event);
    }
  });
}

async function mount(node: ReactNode) {
  const host = main.document.body.appendChild(main.document.createElement("div"));
  const container: Pick<Element, "nodeType"> = host;
  // SAFETY: React uses only the node operations implemented by FakeElement.
  const root = createRoot(container as Element);

  await act(async () => root.render(node));

  return {
    host,
    [Symbol.asyncDispose]: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

async function mountLicenseForm(
  desktop: CutfacDesktop,
  saved: boolean,
  onSaved: () => void = () => {},
) {
  const { LicenseKeyForm } = await import("../web/src/components/license-key-form.tsx");
  const { Dialog } = await import("../web/src/components/ui/dialog.tsx");

  return mount(
    createElement(
      Dialog,
      { open: true },
      createElement(LicenseKeyForm, { desktop, saved, onSaved }),
    ),
  );
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (check()) return;
    await flush();
  }

  throw new Error("Timed out waiting for the UI");
}

test("App signs in from Welcome, auto-closes the account dialog, and keeps the same button", async () => {
  const account = testAccount(signedOut, signingIn);
  const desktop = testDesktop(account);
  useDesktop(desktop);
  using success = spyOn(toast, "success").mockReturnValue("");
  const previous = location.hash;
  location.hash = "#/welcome";

  try {
    const { App } = await import("../web/src/App.tsx");
    await using view = await mount(createElement(App));

    await waitFor(() => view.host.textContent.includes("Already have an account?"));
    const trigger = button(view.host, "Sign in");

    if (!trigger) throw new Error("Missing Sign in button");

    await click(view.host, trigger);
    await waitFor(() => main.document.body.textContent.includes("Account & license"));

    await click(view.host, button(main.document.body, "Sign in with Google"));
    expect(account.signIn).toHaveBeenCalledTimes(1);
    expect(main.document.body.textContent).toContain("Account & license");
    expect(main.document.body.textContent).toContain("Waiting for browser");

    await account.emit({ signedIn: true, user: maker, status: "signing-in" });
    await flush();
    expect(main.document.body.textContent).toContain("Account & license");
    expect(success).not.toHaveBeenCalled();
    expect(trigger.isConnected).toBe(true);

    await account.emit(signedInPro);
    await waitFor(() => !main.document.body.textContent.includes("Account & license"));

    expect(view.host.textContent).not.toContain("Already have an account?");
    expect(view.host.textContent).toContain("Signed in as maker@example.com");
    expect(trigger.isConnected).toBe(true);
    expect(button(view.host, "Signed in as maker@example.com")).toBe(trigger);
    expect(success.mock.calls).toEqual([["Signed in as maker@example.com."]]);
    await account.emit(signedInPro);
    expect(success).toHaveBeenCalledTimes(1);
    expect(button(view.host, "Get started")?.hasAttribute("disabled")).toBe(false);
    expect(button(view.host, "Skip to the editor")?.hasAttribute("disabled")).toBe(false);

    await click(view.host, trigger);
    await waitFor(() => main.document.body.textContent.includes("Account & license"));
    await account.emit(signedInPro);
    await flush();
    expect(main.document.body.textContent).toContain("Account & license");
    expect(success).toHaveBeenCalledTimes(1);
  } finally {
    location.hash = previous;
  }
});

test("already signed-in Pro on Welcome hides the account row and fires no toast", async () => {
  useDesktop(testDesktop(testAccount(signedInPro)));
  using success = spyOn(toast, "success").mockReturnValue("");
  const { Welcome } = await import("../web/src/views/Welcome.tsx");
  await using view = await mount(createElement(Welcome, welcomeProps));
  await flush();
  expect(view.host.textContent).not.toContain("Already have an account?");
  expect(view.host.textContent).not.toContain("Signed in as");
  expect(success).not.toHaveBeenCalled();
  expect(button(view.host, "Get started")).toBeDefined();
});

test("already signed-in Free on Welcome shows the email without a prompt or toast", async () => {
  const desktop = testDesktop(testAccount(signedInFree));
  useDesktop(desktop);
  using success = spyOn(toast, "success").mockReturnValue("");
  const { Welcome } = await import("../web/src/views/Welcome.tsx");
  await using view = await mount(createElement(Welcome, welcomeProps));
  await waitFor(() => view.host.textContent.includes("Signed in as free@example.com"));
  expect(view.host.textContent).not.toContain("Already have an account?");
  expect(success).not.toHaveBeenCalled();
  const accountButton = button(view.host, "Signed in as free@example.com");
  expect(accountButton?.getAttribute("class")).not.toContain("cursor-pointer");
  await click(view.host, accountButton);
  expect(desktop.requestLicenseKey).toHaveBeenCalledTimes(1);
});

test("Welcome without the desktop bridge renders no account UI", async () => {
  useDesktop(undefined);
  const { Welcome } = await import("../web/src/views/Welcome.tsx");
  await using view = await mount(createElement(Welcome, welcomeProps));
  await flush();
  expect(view.host.textContent).not.toContain("Already have an account?");
  expect(view.host.textContent).not.toContain("Sign in");
  expect(view.host.textContent).not.toContain("Signed in as");
});

test("the legacy license key form stays collapsed until asked for and toggles", async () => {
  const desktop = testDesktop(testAccount(signedOut));
  useDesktop(desktop);
  await using view = await mountLicenseForm(desktop, false);
  expect(view.host.textContent).toContain("Sign in with Google");
  expect(view.host.textContent).toContain("Have a license key?");
  expect(licenseInput(view.host)).toBeUndefined();
  await click(view.host, button(view.host, "Have a license key?"));
  expect(licenseInput(view.host)).toBeDefined();
  expect(button(view.host, "Save")).toBeDefined();
  await click(view.host, button(view.host, "Have a license key?"));
  expect(licenseInput(view.host)).toBeUndefined();
});

test("saved licenses open the legacy form by default", async () => {
  const desktop = testDesktop(testAccount(signedOut));
  useDesktop(desktop);
  await using view = await mountLicenseForm(desktop, true);
  expect(licenseInput(view.host)).toBeDefined();
  expect(view.host.textContent).toContain("Have a license key?");
  expect(view.host.textContent).toContain("A valid new key replaces the one saved on this Mac.");
});

test("a pending legacy license response reopens a collapsed form with its error", async () => {
  const account = testAccount(signedOut);
  const result = Promise.withResolvers<LicenseCheck>();
  const setLicenseKey = mock(() => result.promise);
  const onSaved = mock(() => {});
  const desktop = testDesktop(account, setLicenseKey);
  useDesktop(desktop);
  await using view = await mountLicenseForm(desktop, false, onSaved);
  await click(view.host, button(view.host, "Have a license key?"));
  await type(view.host, licenseInput(view.host), "bad-key");
  await click(view.host, button(view.host, "Save"));
  expect(setLicenseKey).toHaveBeenCalledWith("bad-key");

  await click(view.host, button(view.host, "Have a license key?"));
  expect(licenseInput(view.host)).toBeUndefined();

  await act(async () => {
    result.resolve("invalid");
  });
  await waitFor(() => view.host.textContent.includes("That key isn't valid"));

  expect(licenseInput(view.host)).toBeDefined();
  expect(view.host.textContent).toContain("That key isn't valid");
  expect(onSaved).not.toHaveBeenCalled();
});

test("a stale license response does not close a reopened DesktopLicense dialog", async () => {
  const account = testAccount(signedOut);
  const result = Promise.withResolvers<LicenseCheck>();
  const setLicenseKey = mock(() => result.promise);
  const desktop = testDesktop(account, setLicenseKey);
  using savedToast = spyOn(toast, "success").mockReturnValue("");
  const { DesktopLicense } = await import("../web/src/components/desktop-license.tsx");

  await using view = await mount(createElement(DesktopLicense, { desktop }));
  void view;
  await act(async () => desktop.requestLicenseKey());
  await waitFor(() => main.document.body.textContent.includes("Account & license"));

  await click(main.document.body, button(main.document.body, "Have a license key?"));
  await type(main.document.body, licenseInput(main.document.body), "key-1");
  await click(main.document.body, button(main.document.body, "Save"));
  expect(setLicenseKey).toHaveBeenCalledWith("key-1");

  await click(main.document.body, button(main.document.body, "Cancel"));
  await waitFor(() => !main.document.body.textContent.includes("Account & license"));

  await act(async () => desktop.requestLicenseKey());
  await waitFor(() => main.document.body.textContent.includes("Account & license"));

  await act(async () => {
    result.resolve("granted");
  });
  await flush();

  expect(main.document.body.textContent).toContain("Account & license");
  expect(savedToast).not.toHaveBeenCalled();
});

test("changing the signed-in account resets the legacy license draft and disclosure", async () => {
  const account = testAccount(signedInPro);
  const desktop = testDesktop(account, async () => "invalid");
  useDesktop(desktop);
  await using view = await mountLicenseForm(desktop, false);
  await click(view.host, button(view.host, "Have a license key?"));
  await type(view.host, licenseInput(view.host), "bad-key");
  await click(view.host, button(view.host, "Save"));
  await waitFor(() => view.host.textContent.includes("That key isn't valid"));
  expect(licenseInput(view.host)).toBeDefined();

  await account.emit({
    signedIn: true,
    user: { ...maker, id: "u3", email: "other@example.com", name: "Other" },
    status: "signed-in",
  });
  await waitFor(() => licenseInput(view.host) === undefined);

  expect(view.host.textContent).not.toContain("That key isn't valid");
  expect(view.host.textContent).toContain("other@example.com");
  expect(view.host.textContent).toContain("Have a license key?");

  await click(view.host, button(view.host, "Have a license key?"));
  expect(licenseInput(view.host)?.value).toBe("");
  expect(view.host.textContent).not.toContain("That key isn't valid");
});
