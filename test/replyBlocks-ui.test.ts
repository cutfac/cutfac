import { describe, expect, test } from "bun:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { replyText } from "../web/src/lib/reply-emphasis.ts";
import { timeHref, timeSpans } from "../web/src/lib/reply-times.ts";
import { replyBlocks, replyMarkdown } from "../web/src/lib/replyBlocks.ts";

const renderMarkdown = (markdown: string) =>
  renderToStaticMarkup(
    createElement(Markdown, { remarkPlugins: [[remarkGfm, { singleTilde: false }]] }, markdown),
  );

const renderReply = (reply: string) => renderMarkdown(replyMarkdown(reply));

describe("what the board draws from an agent's reply", () => {
  test("a question at the end becomes a question with answers to pick", () => {
    const reply = [
      "I read your site.",
      "",
      "```question",
      "Which product should the videos promote?",
      "- The budgeting app",
      "- The web dashboard",
      "```",
    ].join("\n");

    expect(replyBlocks(reply)).toEqual({
      text: "I read your site.",
      question: {
        question: "Which product should the videos promote?",
        answers: ["The budgeting app", "The web dashboard"],
      },
    });
  });

  test("what the agent settled becomes a list", () => {
    const reply = "The template is ready.\n```settled\n- 30 seconds\n* Large captions\n```\n";

    expect(replyBlocks(reply)).toEqual({
      text: "The template is ready.",
      settled: ["30 seconds", "Large captions"],
    });
  });

  test("a reading ends with first videos to make, which the plain reply lists too", () => {
    const reply = "I read cutfac.com.\n```ideas\n- A 15-second intro\n- A before and after\n```";

    expect(replyBlocks(reply)).toEqual({
      text: "I read cutfac.com.",
      ideas: ["A 15-second intro", "A before and after"],
    });
    expect(replyMarkdown(reply)).toBe(
      "I read cutfac.com.\n\n- A 15-second intro\n- A before and after",
    );
  });

  test("only a block that ends the reply counts, and a code block is left alone", () => {
    const code = "Run this:\n```sh\nbrew install ffmpeg\n```";
    const notLast = "```question\nWhich one?\n- A\n```\nThen I go on.";

    expect(replyBlocks(code)).toEqual({ text: code });
    expect(replyBlocks(notLast)).toEqual({ text: notLast });
  });

  test("a code block after a board block doesn't close it", () => {
    const reply = "```question\nWhich one?\n- A\n```\nThen run:\n```sh\nls\n```";

    expect(replyBlocks(reply)).toEqual({ text: reply });
  });

  test("a block opens only at the start of a line", () => {
    const reply = "Write ```question\nWhich one?\n- A\n```";

    expect(replyBlocks(reply)).toEqual({ text: reply });
  });

  test("a block still streaming, or a question with no question, stays text", () => {
    const streaming = "Almost.\n```question\nWhich one?\n- A";
    const empty = "Pick one.\n```question\n- A\n- B\n```";

    expect(replyBlocks(streaming)).toEqual({ text: streaming });
    expect(replyBlocks(empty)).toEqual({ text: empty });
  });

  test("the last block wins when the agent wrote two", () => {
    const reply =
      "```settled\n- 15 seconds\n```\nOne more thing.\n```question\nMusic?\n- Yes\n- No\n```";

    expect(replyBlocks(reply).question).toEqual({ question: "Music?", answers: ["Yes", "No"] });
  });
});

describe("a reply in a chat that doesn't draw the board's blocks", () => {
  test("its question and answers read as text", () => {
    const reply = "I read your site.\n```question\nWhich product?\n- The app\n- The site\n```";

    expect(replyMarkdown(reply)).toBe(
      "I read your site.\n\nWhich product?\n\n- The app\n- The site",
    );
  });

  test("what was settled reads as a list, and a plain reply is left as it is", () => {
    expect(replyMarkdown("Ready.\n```settled\n- 30 seconds\n```")).toBe("Ready.\n\n- 30 seconds");
    expect(replyMarkdown("Just text.")).toBe("Just text.");
  });
});

describe("bold quoted punctuation that meets a particle in a chat reply", () => {
  const quoted = [
    ["**'두 창 모두 확인'**으로", "'", "두 창 모두 확인", "'으로"],
    ["**「봄밤」**을", "「", "봄밤", "」을"],
    ["이건**'예시'** 입니다", "이건'", "예시", "' 입니다"],
    ["이건**'확인'**이다", "이건'", "확인", "'이다"],
    ["**확인!**으로", "", "확인", "!으로"],
    ['**"(a)"**로', '"(', "a", ')"로'],
    ["**【“확인…”】**으로", "【“", "확인", "…”】으로"],
  ] as const;

  for (const [reply, before, bold, after] of quoted) {
    test(`${reply} renders bold without adding characters to the text`, () => {
      const expected = createElement("p", null, before, createElement("strong", null, bold), after);

      expect(renderReply(reply)).toBe(renderToStaticMarkup(expected));
    });
  }

  for (const [reply, href] of [
    ["**구간:**0:03–0:10", "#t=3,10"],
    ["구간**「도입」:**0:03", "#t=3"],
    ["**장면 1:**0:03", "#t=3"],
    ["**컷 2.**1:30", "#t=90"],
    ["**참고.**1:30부터", "#t=90"],
  ] as const) {
    test(`${reply} keeps the time link after a bold label`, () => {
      expect(timeSpans(replyMarkdown(reply)).map(timeHref)).toEqual([href]);
    });
  }

  test("in a blockquote, a list item, and a table cell", () => {
    const replies = [
      "> **'a'**으로",
      "- **'a'**으로",
      ["| Column |", "| --- |", "| **'a'**으로 |"].join("\n"),
    ];

    for (const reply of replies) {
      const html = renderReply(reply);

      expect(html).toContain("&#x27;<strong>a</strong>&#x27;으로");
      expect(html).not.toContain("**");
    }
  });

  test("in a nested list item indented two spaces", () => {
    const html = renderReply("- a\n  - **'b'**으로");

    expect(html).toContain("&#x27;<strong>b</strong>&#x27;으로");
    expect(html).not.toContain("**");
  });

  test("in CRLF lines", () => {
    const html = renderReply("**'a'**으로\r\n\r\n**'b'**를");

    expect(html).toContain("<strong>");
    expect(html).toContain("으로");
    expect(html).toContain("를");
    expect(html).not.toContain("**");
  });

  test("a pair that already parses is left alone", () => {
    expect(replyMarkdown("**굵게**는")).toBe("**굵게**는");
    expect(renderReply("**굵게**는")).toBe("<p><strong>굵게</strong>는</p>");
  });

  test("the reply text before a question block is fixed for the question branch", () => {
    const reply = "Bold **'확인'**으로.\n```question\nWhich one?\n- A\n```";
    const blocks = replyBlocks(reply);
    const html = renderMarkdown(blocks.text);

    expect(blocks.question?.question).toBe("Which one?");
    expect(html).toBe("<p>Bold &#x27;<strong>확인</strong>&#x27;으로.</p>");
    expect(html).not.toContain("**");
  });

  test("fixing a reply twice leaves the delimiters in the same place", () => {
    for (const [reply] of quoted) {
      const fixed = replyText(reply);

      expect(fixed).not.toBe(reply);
      expect(replyText(fixed)).toBe(fixed);
    }
  });

  test("a code span and a fenced block are left byte-for-byte", () => {
    const codeSpans = "`**「예시」**는` and ``**'두 창 모두 확인'**으로``";

    const fenced = [
      "Before.",
      "",
      "```ko",
      "**'두 창 모두 확인'**으로",
      "**「봄밤」**을",
      "```",
      "",
      "~~~",
      "**「봄밤」**을",
      "~~~",
      "",
      "After.",
    ].join("\n");

    expect(replyMarkdown(codeSpans)).toBe(codeSpans);
    expect(replyMarkdown(fenced)).toBe(fenced);
    expect(renderReply(codeSpans)).toContain("<code>**「예시」**는</code>");
    expect(renderReply(codeSpans)).not.toContain("<strong>");
    expect(renderReply(fenced)).not.toContain("<strong>");
  });
});

describe("markdown the bold fix must leave byte-for-byte", () => {
  const untouched = [
    ["an HTML entity", "**&amp;**x"],
    ["an entity at the end of a phrase", "**A &amp;**x"],
    ["a semicolon that would complete an entity", "&amp**;확인**으로"],
    ["a semicolon that would complete a numeric entity", "&#39**;확인!**으로"],
    ["a table cell boundary inside the pair", "| **a|**b |"],
    ["underscore emphasis", "**_a_**b"],
    ["strikethrough", "**~~a~~**b"],
    ["a heading marker", "**#a**b"],
    ["a heading marker opposite a movable exclamation mark", "**#a!**b"],
    ["math delimiters", "**$a$**b"],
    ["a symbol beside the closing delimiter", "**출발🚀**로"],
    ["an underscore among closing quotes", "**'a_!'**b"],
    ["a CRLF tilde fence", "~~~\r\n**'두 창'**으로\r\n~~~\r\n"],
    ["a longer closing tilde fence", "~~~\n**'두 창'**으로\n~~~~~\n"],
    ["a fence in a blockquote", "> ~~~\n> **'두 창'**으로\n> ~~~\n"],
    ["a CRLF backtick fence with a longer closing fence", "```\r\n**'두 창'**으로\r\n````\r\n"],
    ["an indented code line", "    **'두 창'**으로"],
    ["a fence in a list item", "- item\n    ~~~\n    **'두 창'**으로\n    ~~~\n"],
    ["code inside a list-indented fence", "- item\n    ```js\n  **'두 창'**으로\n    ```\n"],
    ["a tab-indented fence in a list item", "- item\n\t```js\n  **'두 창'**으로\n\t```\n"],
    ["a five-space fence in a list item", "- item\n     ```js\n  **'두 창'**으로\n     ```\n"],
    ["a blockquote list fence", "> - ```js\n  **'두 창'**으로\n> - ```\n"],
    ["a link destination", "[link](https://example.com/**'a'**으로)"],
    ["a link destination with a title", "[link](https://example.com/ \"title **'a'**으로\")"],
    [
      "a link destination with balanced parentheses",
      "[link](https://example.com/a_(b)/**'a'**으로)",
    ],
    ["an autolink", "<https://x.com/**'a'**으로>"],
    ["inline HTML", "<span title=\"**'a'**으로\">x</span>"],
    ["inline HTML with a quoted >", "<span title=\"a > **'a'**으로\">x</span>"],
    ["inline HTML with a quoted <", "<span title=\"a < b\">**'a'**으로</span>"],
    ["an HTML div block", "<div>\n**'a'**으로\n</div>"],
    ["an HTML pre block across blank lines", "<pre>\n\n**'a'**으로\n\n</pre>"],
    ["an HTML script block", "<script>\nconst a = \"**'a'**으로\";\n</script>"],
    ["an HTML comment", "<!-- a > **'a'**으로 -->"],
    ["a multi-line HTML comment", "<!-- a >\n\n**'a'**으로\n\n-->"],
    ["a reference definition", "[x]: /path/**'a'**으로"],
    ["a reference definition with a title", "[x]: /path \"title **'a'**으로\""],
    ["a reference definition title on the next line", "[x]: /path\n  \"title **'a'**으로\""],
    ["a bare URL", "https://example.com/**'a'**으로"],
    ["an uppercase URL", "HTTPS://example.com/**'a'**으로"],
    ["a mixed-case HTTP URL", "Http://example.com/**'a'**으로"],
    ["an uppercase WWW URL", "WWW.Example.com/**'a'**으로"],
    ["a code span ending in a backslash", "`**'a'**으로\\`"],
    ["an escaped backtick", "\\` **'두 창'**으로 \\`"],
    ["code spans across a blank line", "`unclosed **'두 창'**으로\n\n`**'둘째'**으로"],
    ["a fence-looking line inside a fence", "```\n```js\n**'a'**으로\n```\n"],
    ["an indented fence-looking line", "~~~\n    ~~~\n**'a'**으로"],
    ["a quoted fence-looking line", "~~~\n> ~~~\n**'a'**으로"],
    ["a listed fence-looking line", "~~~\n- ~~~\n**'a'**으로"],
    ["a fence outside a blockquote", "> ~~~\n> **'a'**으로\n~~~\n**'b'**을"],
    ["an indented opener", "    ```\n```\n**'a'**으로"],
    ["a backtick in a fence opener", "``` a`b\n```\n**'a'**으로\n```\n"],
    ["indented code inside a blockquote", ">     **'a'**으로"],
    ["indented code inside a nested blockquote", "> >     **'a'**으로"],
    ["indented code inside a list in a blockquote", "> - item\n>\n>       **'a'**으로"],
    ["a loose HTML start", "<prefix>\n\n```\nline\n</pre>\n**'a'**으로\n"],
    ["an indented HTML start", "    <pre>\n```\nline\n</pre>\n**'a'**으로"],
    ["a quoted HTML start", "> <pre>\n>\n\n```\nline\n</pre>\n**'a'**으로\n"],
    ["a tab-indented line anywhere", "**'a'**으로\n\n\tcode"],
    [
      "a reference definition title split by NBSP",
      "[x]: /url \"title\n\u00a0\n**'a'**으로\"\n\n[x]",
    ],
    [
      "a reference definition title split by an ideographic space",
      "[x]: /url \"title\n\u3000\n**'a'**으로\"\n\n[x]",
    ],
    ["a link destination title split by NBSP", "[l](https://x.com \"title\n\u00a0\n**'a'**으로\")"],
    [
      "a link destination title split by an ideographic space",
      "[l](https://x.com \"title\n\u3000\n**'a'**으로\")",
    ],
    ["a reference label in another paragraph", "[**'a'**으로]\n\n[**'a'**으로]: https://x.com"],
    [
      "a collapsed reference label in another paragraph",
      "[**'a'**으로][]\n\n[**'a'**으로]: https://x.com",
    ],
    [
      "a full reference label in another paragraph",
      "[text][**'a'**으로]\n\n[**'a'**으로]: https://x.com",
    ],
    [
      "an image reference label in another paragraph",
      "![**'a'**으로]\n\n[**'a'**으로]: https://x.com/a.png",
    ],
    ["a footnote label in another paragraph", "text[^**'a'**으로]\n\n[^**'a'**으로]: note"],
  ] as const;

  for (const [name, input] of untouched) {
    test(name, () => {
      expect(replyText(input)).toBe(input);
    });
  }
});

describe("bold the prose-only fix leaves alone", () => {
  const unfixed = [
    ["punctuation without a word", "**?!**으로"],
    ["a space inside the opening quote", "**' 확인'**으로"],
    ["a space inside the closing quote", "이건**'확인 '** 입니다"],
    ["a quoted phrase that already parses", "**'확인'** 입니다"],
    ["a code span inside the bold phrase", "**'두 창 `ffmpeg` 확인'**으로"],
    ["a leading code span inside the bold phrase", "**`ffmpeg` 잘 돌아가요.**라고"],
    ["an escaped star inside the bold phrase", "**'a\\*b'**으로"],
    ["single-star emphasis inside the bold phrase", "**'*정말* 좋아요'**라고"],
    ["a phrase across a line break", "**'두 창\n모두 확인'**으로"],
    ["a paragraph continuation with 4 spaces", "First line\n    **'두 창'**으로"],
    ["a bold pair beside a code block", "**'두 창'**으로\n\n```\ncode\n```"],
    ["a bold pair beside HTML", "**'두 창'**으로\n\n<div>html</div>"],
  ] as const;

  for (const [name, reply] of unfixed) {
    test(name, () => {
      expect(replyText(reply)).toBe(reply);
    });
  }

  test("triple and lone delimiters are left alone", () => {
    for (const reply of [
      "***'두 창'***으로",
      "***'두 창'**으로",
      "**'두 창'***으로",
      "**'두 창'으로",
      "**",
    ]) {
      expect(replyText(reply)).toBe(reply);
    }
  });

  test("a large reply is scanned in linear time", () => {
    const prose = `${"정리하면 **'두 창 모두 확인'**으로. ".repeat(200)}\n\n`;
    const dense = `${"](".repeat(2000)} ${"[".repeat(2000)} ${"` ".repeat(2000)} ${"*".repeat(4000)}\n\n`;

    const large =
      prose.repeat(Math.ceil((120 * 1024) / prose.length)) +
      dense.repeat(Math.ceil((120 * 1024) / dense.length)) +
      "&amp**;가**".repeat(32000);

    const started = performance.now();
    const result = replyText(large);
    const elapsed = performance.now() - started;

    expect(result).toStartWith("정리하면 '**두 창 모두 확인**'으로. ");
    expect(result.length).toBe(large.length);
    expect(elapsed).toBeLessThan(1000);
  });
});
