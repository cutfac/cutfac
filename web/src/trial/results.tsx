import { Schema } from "effect";
import { DownloadIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { SelectionArea } from "@/components/selection-area";
import { Button, buttonVariants } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

import { Status } from "../../../src/core/trialSchema.ts";

function FilePreview({ access, round, name }: { access: string; round: number; name: string }) {
  const [src, setSrc] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const video = name.endsWith(".mp4");
  useEffect(
    () => () => {
      if (src !== "") URL.revokeObjectURL(src);
    },
    [src],
  );

  async function load() {
    setBusy(true);

    try {
      const response = await fetch(`/download?round=${round}&name=${name}`, {
        headers: { "x-request-key": access },
      });

      if (!response.ok) throw new Error();

      const mime = video
        ? "video/mp4"
        : name.endsWith(".jpg")
          ? "image/jpeg"
          : name.endsWith(".png")
            ? "image/png"
            : "image/webp";

      const blob = await response.blob();
      setSrc(URL.createObjectURL(blob.slice(0, blob.size, mime)));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return src === "" ? (
    <Button variant="outline" className="max-w-full" disabled={busy} onClick={() => void load()}>
      {busy ? "불러오는 중…" : failed ? "다시 열기" : "파일 열기 · " + name.slice(0, 18)}
    </Button>
  ) : (
    <div className="space-y-3">
      {video ? (
        <video src={src} muted controls playsInline aria-label={name} className="max-h-96 w-full" />
      ) : (
        <img src={src} alt={name} className="max-h-96 w-full object-contain" />
      )}
      <a className={buttonVariants()} href={src} download={name}>
        <DownloadIcon />
        {name} 저장
      </a>
    </div>
  );
}

export function Results({ access }: { access: string }) {
  const [ticket, setTicket] = useState<Status>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();

    async function read() {
      try {
        const res = await fetch(`/status?refresh=${refresh}`, {
          headers: { "x-request-key": access },
          signal: controller.signal,
        });

        if (!res.ok) throw new Error();
        const data = Schema.decodeUnknownSync(Status)(await res.json());

        if (!controller.signal.aborted) {
          setTicket(data);
          setError("");
        }
      } catch {
        if (!controller.signal.aborted)
          setError("요청을 불러오지 못했어요. 링크와 연결을 확인해 주세요.");
      }
    }

    void read();

    return () => controller.abort();
  }, [access, refresh]);

  async function revise(round: number) {
    setSending(true);

    try {
      const res = await fetch("/revision", {
        method: "POST",
        headers: { "content-type": "application/json", "x-request-key": access },
        body: JSON.stringify({ round, message: message.trim() }),
      });

      if (!res.ok) throw new Error();
      setMessage("");
      setTicket(undefined);
      setRefresh((n) => n + 1);
    } catch {
      setError("수정 요청을 확인하지 못했어요. 새로고침 후 다시 확인해 주세요.");
    } finally {
      setSending(false);
    }
  }

  const pending = ticket?.deliveries.length === ticket?.changes.length;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">
          {ticket === undefined
            ? error !== ""
              ? "확인 필요"
              : "확인 중…"
            : pending
              ? ticket.changes.length === 0
                ? "제작 요청을 받았어요"
                : "수정 요청을 받았어요"
              : "콘텐츠가 준비됐어요"}
        </h1>
        <Button variant="outline" size="sm" onClick={() => setRefresh((n) => n + 1)}>
          <RefreshCwIcon />
          새로고침
        </Button>
      </div>
      {error !== "" && <p role="alert">{error}</p>}
      {ticket !== undefined && (
        <>
          <SelectionArea className="space-y-2 text-sm wrap-anywhere">
            <p>{ticket.order.product}</p>
            <p className="text-muted-foreground">
              {ticket.order.channel} · {ticket.order.style}
            </p>
            {pending && (
              <p>
                제작팀 검수가 끝나면 이 페이지에 파일과 캡션이 표시돼요. 나중에 다시 열거나
                새로고침해 주세요.
              </p>
            )}
            {ticket.changes.map((change) => (
              <p key={change.round}>
                v{change.round} 수정 요청 · {change.message}
              </p>
            ))}
          </SelectionArea>
          <details className="rounded-2xl bg-muted p-4 text-sm" open={pending}>
            <summary>전용 링크를 저장해 주세요</summary>
            <p className="my-2 text-muted-foreground">
              링크를 가진 사람은 누구나 결과를 보고 수정을 요청할 수 있어요. 주소를 길게 눌러 복사해
              두세요.
            </p>
            <SelectionArea className="break-all">{location.href}</SelectionArea>
          </details>
          {ticket.deliveries
            .map(({ files, caption }, i) => (
              <section key={i + 1} className="space-y-4 rounded-2xl border bg-card p-4">
                <h2 className="font-semibold">완성본 v{i + 1}</h2>
                <div className="flex flex-wrap gap-3">
                  {files.map((name) => (
                    <FilePreview key={name} access={access} name={name} round={i + 1} />
                  ))}
                </div>
                <h3 className="text-sm text-muted-foreground">게시글</h3>
                <SelectionArea className="text-sm wrap-anywhere whitespace-pre-wrap">
                  {caption}
                </SelectionArea>
              </section>
            ))
            .toReversed()}
          {!pending && (
            <>
              <label htmlFor="change" className="block space-y-2 text-sm">
                수정할 부분이 있나요?
                <Textarea
                  id="change"
                  maxLength={600}
                  value={message}
                  disabled={sending}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="예시 · 첫 장면에 제품 사용 화면을 더 길게 보여주세요."
                />
              </label>
              <Button
                variant="outline"
                disabled={sending || message.trim() === ""}
                onClick={() => void revise(ticket.deliveries.length)}
              >
                수정 요청
              </Button>
              <div className="border-t pt-4">
                <a
                  className={buttonVariants({ variant: "secondary" })}
                  href="mailto:hello@cutfac.com?subject=Cutfac%20weekly%20pilot"
                >
                  주간 콘텐츠 유료 제작 문의
                </a>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
