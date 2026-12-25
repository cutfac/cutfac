import { Schema } from "effect";
import { ArrowRightIcon, ArrowUpRightIcon, CheckIcon, ChevronLeftIcon } from "lucide-react";
import { useState } from "react";
import { createRoot } from "react-dom/client";

import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

import { Access, ProductUrl, type Order } from "../../../src/core/trialSchema.ts";
import { formats, type Format } from "./plan.ts";
import { Results } from "./results.tsx";

import "../styles.css";

function Brief() {
  const [url, setUrl] = useState("");
  const [audience, setAudience] = useState("");
  const [notes, setNotes] = useState("");
  const [channel, setChannel] = useState<Order["channel"]>("Instagram");
  const [pick, setPick] = useState(false);
  const [style, setStyle] = useState<Format["title"]>("전후 비교");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const [key] = useState(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(24)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join(""),
  );

  const product = url.includes("://") ? url.trim() : "https://" + url.trim();

  async function advance() {
    if (busy) return;
    setError("");

    if (!Schema.is(ProductUrl)(product)) {
      setError("로그인 정보나 물음표 뒤의 옵션이 없는 공개 HTTPS 주소를 입력해 주세요.");

      return;
    }

    if (!pick) {
      setPick(true);
      window.scrollTo(0, 0);

      return;
    }

    setBusy(true);

    try {
      const body: Order = {
        product,
        audience: audience.trim(),
        notes: notes.trim(),
        style,
        channel,
      };

      const response = await fetch("/request", {
        method: "POST",
        headers: { "content-type": "application/json", "x-request-key": key },
        body: JSON.stringify(body),
      });

      if (response.status !== 204 && response.status !== 409) throw new Error();
      history.replaceState(null, "", "/#" + key);
      location.reload();
    } catch {
      setError("접수 여부를 확인하지 못했어요. 같은 화면에서 다시 시도해 주세요.");
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        void advance();
      }}
    >
      {pick ? (
        <>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setPick(false)}>
            <ChevronLeftIcon />
            제품 정보 수정
          </Button>
          <div>
            <h1 className="text-2xl font-semibold">어떤 구성으로 만들까요?</h1>
            <p className="mt-2 text-sm wrap-anywhere text-muted-foreground">
              {product} · {channel}
            </p>
          </div>
          <fieldset disabled={busy} className="space-y-3">
            <legend className="sr-only">제작 스타일</legend>
            {formats.map((item) => (
              <div
                key={item.id}
                className="rounded-2xl border bg-card p-4 hover:bg-muted has-checked:border-selection"
              >
                <label aria-label={item.title} className="flex items-start gap-3">
                  <input
                    className="mt-1 accent-brand"
                    type="radio"
                    name="style"
                    checked={style === item.title}
                    onChange={() => setStyle(item.title)}
                  />
                  <span>
                    <strong>{item.title}</strong>
                    <span className="mt-1 block text-sm leading-relaxed">{item.reason}</span>
                  </span>
                </label>
                <a
                  className={buttonVariants({
                    variant: "ghost",
                    size: "sm",
                    className: "mt-2 ml-4",
                  })}
                  href={`https://www.youtube.com/watch?v=${item.id}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {item.source} 사례 보기
                  <ArrowUpRightIcon />
                </a>
              </div>
            ))}
          </fieldset>
          <label htmlFor="notes" className="block space-y-2 text-sm">
            제작 요청 사항 (선택)
            <Textarea
              id="notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              maxLength={600}
              disabled={busy}
              placeholder="강조할 기능, 원하는 언어, 피할 표현 등을 적어 주세요."
            />
          </label>
          <p className="text-sm leading-relaxed text-muted-foreground">
            요청 내용은 제작팀에 저장돼요. 비밀번호나 비공개 자료는 넣지 마세요. 직접 고른 사례의
            구성만 참고해 새 콘텐츠를 만들어요. 접수 후 전용 링크에서 결과를 받을 수 있어요.
          </p>
        </>
      ) : (
        <>
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">어떤 제품을 알리고 싶나요?</h1>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
              제품 링크를 넣고 마음에 드는 쇼츠 구성을 고르세요. 컷팩 제작팀이 AI를 활용해 게시용
              콘텐츠와 캡션을 만들어 드려요.
            </p>
          </div>
          <label htmlFor="site" className="block space-y-2 text-sm">
            제품 웹사이트
            <Input
              id="site"
              inputMode="url"
              value={url}
              autoCapitalize="none"
              required
              maxLength={500}
              placeholder="yourproduct.com"
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label htmlFor="audience" className="block space-y-2 text-sm">
            주 고객 (선택)
            <Input
              id="audience"
              value={audience}
              maxLength={120}
              placeholder="예시 · 체스를 처음 배우는 직장인"
              onChange={(e) => setAudience(e.target.value)}
            />
          </label>
          <fieldset className="flex flex-wrap gap-2">
            <legend className="mb-2 text-sm">게시할 채널</legend>
            {(["Instagram", "TikTok", "YouTube Shorts"] as const).map((name) => (
              <Button
                type="button"
                key={name}
                variant={channel === name ? "secondary" : "outline"}
                aria-pressed={channel === name}
                onClick={() => setChannel(name)}
              >
                {channel === name && <CheckIcon />}
                {name}
              </Button>
            ))}
          </fieldset>
        </>
      )}
      {error !== "" && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button size="lg" type="submit" className="w-full" disabled={busy || url.trim() === ""}>
        {busy ? "접수 중…" : pick ? "제작 요청 보내기" : "쇼츠 사례 고르기"}
        <ArrowRightIcon />
      </Button>
    </form>
  );
}

window.addEventListener("hashchange", () => location.reload());

const access = location.hash.slice(1);

createRoot(document.getElementById("root")!).render(
  <main className="mx-auto max-w-xl px-5 py-7 sm:px-8 sm:py-14">
    <header className="mb-9 flex items-center gap-2 font-semibold">
      <img src="/favicon.svg" width={28} height={28} alt="" />
      Cutfac
      {access !== "" && (
        <a
          className={buttonVariants({ variant: "ghost", className: "ml-auto" })}
          href="/"
          target="_blank"
          rel="noreferrer"
        >
          새 요청
        </a>
      )}
    </header>
    {access === "" ? (
      <Brief />
    ) : Schema.is(Access)(access) ? (
      <Results access={access} />
    ) : (
      <p>전용 링크를 다시 확인해 주세요.</p>
    )}
  </main>,
);
