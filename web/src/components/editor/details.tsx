import { FileTextIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

import { api, type ItemDetail } from "../../api.ts";
import { href, useLive } from "../../hooks.ts";
import { useMessages } from "../../i18n/index.ts";
import { saveDetails } from "../../lib/item-details.ts";
import { itemStore, StaleWrite } from "../../lib/item-store.ts";
import { sendFailed } from "../../lib/notify.ts";
import { Sources } from "./sources.tsx";

interface TextFieldProps {
  item: ItemDetail;
  field: "title" | "hook" | "notes";
  label: string;
  placeholder?: string;
  multiline?: boolean;
  /** Shown instead of saving an empty value. */
  required?: string;
}

/**
 * A field that saves when it loses focus. Enter leaves a one-line field, ⌘ or Ctrl+Enter a longer
 * one, and Escape puts back what was saved.
 */
function TextField({
  item,
  field,
  label,
  placeholder,
  multiline = false,
  required,
}: TextFieldProps) {
  const id = `item-${field}`;
  const value = item.doc[field] ?? "";
  const [draft, setDraft] = useState<{ text: string; original: ItemDetail }>();
  const [emptied, setEmptied] = useState(false);
  const discard = useRef(false);

  function edit(text: string) {
    setDraft({ text, original: draft?.original ?? item });
    setEmptied(false);
  }

  function commit() {
    const sent = draft;
    const next = sent?.text.trim();

    if (discard.current || !sent || next === undefined || next === value) {
      discard.current = false;
      setDraft(undefined);

      return;
    }

    if (next === "" && required !== undefined) {
      setEmptied(true);
      setDraft(undefined);

      return;
    }

    // The draft stays up until the saved item replaces it, unless typing went on meanwhile.
    saveDetails(sent.original, { [field]: next }).then(
      (saved) => {
        if (saved) setDraft((current) => (current === sent ? undefined : current));
      },
      (cause) => {
        if (cause instanceof StaleWrite) {
          const fresh = itemStore(item.id).data;

          if (fresh && fresh.doc.created === sent.original.doc.created)
            setDraft((current) =>
              current?.original === sent.original ? { ...current, original: fresh } : current,
            );
        }

        sendFailed(cause);
      },
    );
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    // Enter while an IME is composing (Korean, Japanese, …) confirms the syllable, not the field.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;

    if (event.key === "Escape") {
      discard.current = true;
      event.currentTarget.blur();
    } else if (event.key === "Enter" && (!multiline || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.currentTarget.blur();
    }
  }

  return (
    <Field data-invalid={emptied}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {multiline ? (
        <Textarea
          id={id}
          value={draft?.text ?? value}
          placeholder={placeholder}
          onChange={(event) => edit(event.target.value)}
          onBlur={commit}
          onKeyDown={onKeyDown}
        />
      ) : (
        <Input
          id={id}
          value={draft?.text ?? value}
          placeholder={placeholder}
          onChange={(event) => edit(event.target.value)}
          onBlur={commit}
          onKeyDown={onKeyDown}
        />
      )}
      {emptied ? <FieldError>{required}</FieldError> : null}
    </Field>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    // A label beside its value, rows split by hairlines, as Codex lists a plugin's information.
    <div className="flex gap-3 py-2">
      <dt className="w-24 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 whitespace-pre-wrap">{children}</dd>
    </div>
  );
}

/**
 * The item's plan. Title, hook, and notes save when you leave the field, as changes you can undo.
 */
export function Details({ item }: { item: ItemDetail }) {
  const { doc } = item;
  const docs = Object.entries(item.docs);
  const t = useMessages();
  const { data: formats } = useLive("formats", api.formats);
  const format = formats?.find((f) => f.id === doc.format);

  // Inputs read best by the titles their template gives them, as written when it is gone.
  const inputs = Object.entries(doc.inputs ?? {}).flatMap(([id, value]) => {
    if (value === undefined) return [];

    const field = format?.doc.inputs.find((f) => f.id === id);
    const choice = field?.choices.find((c) => c.id === value);

    return [{ id, label: field?.title ?? id, value: choice?.title ?? value }];
  });

  return (
    <div className="flex flex-col gap-6">
      <FieldGroup>
        <TextField item={item} field="title" label={t.item.title} required={t.item.titleRequired} />
        <TextField
          item={item}
          field="hook"
          label={t.item.hook}
          placeholder={t.item.hookPlaceholder}
          multiline
        />
        <TextField
          item={item}
          field="notes"
          label={t.item.notes}
          placeholder={t.item.notesPlaceholder}
          multiline
        />
        <Sources item={item} />
      </FieldGroup>
      {doc.format === undefined ? null : (
        <dl className="flex flex-col divide-y">
          <Fact label={t.item.format}>
            <a href={href("templates", doc.format)} className="underline underline-offset-4">
              {format?.doc.title ?? doc.format}
            </a>
          </Fact>
          {inputs.map((input) => (
            <Fact key={input.id} label={input.label}>
              {input.value}
            </Fact>
          ))}
        </dl>
      )}
      {docs.map(([name, text]) =>
        text === undefined ? null : (
          <details key={name} className="group/doc">
            <summary className="-mx-1 flex items-center gap-1.5 rounded-2xl px-1 font-medium outline-none select-none focus-visible:bg-muted">
              <FileTextIcon className="size-4 text-muted-foreground" />
              {name}
            </summary>
            <div className="typeset typeset-chat mt-2">
              <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
            </div>
          </details>
        ),
      )}
    </div>
  );
}
