import { beforeEach, describe, expect, it, vi } from "vitest";
import { html, nothing } from "lit";
import type { AgentMessage } from "../../../shared/src/protocol.ts";
import { createConversation } from "../../../shared/src/reducer.ts";
import { formatAttachments } from "../../../shared/src/attachments.ts";

// Count every real markdown parse by wrapping marked's parser.
const parses = vi.hoisted(() => ({ n: 0 }));
vi.mock("marked", async (importOriginal) => {
	const real = await importOriginal<typeof import("marked")>();
	class CountingMarked extends real.Marked {
		// forwards whatever marked takes
		constructor(...args: any[]) {
			super(...args);
			const parse = this.parse.bind(this);
			this.parse = ((src: string, opts?: object) => {
				parses.n++;
				return parse(src, opts);
			}) as typeof this.parse;
		}
	}
	return { ...real, Marked: CountingMarked };
});

const { renderConversation, renderPreviewCard, washJump } = await import("./messages.ts");
const { renderMarkdown } = await import("../lib/markdown.ts");

function longConversation(turns: number): AgentMessage[] {
	const out: AgentMessage[] = [];
	for (let i = 0; i < turns; i++) {
		out.push({ role: "user", content: `question ${i}`, timestamp: i });
		out.push({
			role: "assistant",
			content: [
				{ type: "text", text: `answer **${i}**` },
				{ type: "toolCall", id: `t${i}`, name: "bash", arguments: { command: `echo ${i}` } },
			],
			timestamp: i,
		});
		out.push({ role: "toolResult", toolCallId: `t${i}`, content: [{ type: "text", text: `${i}` }], timestamp: i });
	}
	return out;
}

describe("renderConversation", () => {
	beforeEach(() => {
		parses.n = 0;
	});

	it("does not re-parse markdown for completed messages, even past the text cache size", () => {
		const conv = createConversation(longConversation(600));
		renderConversation(conv);
		expect(parses.n).toBe(600);
		// A streaming delta re-renders everything; only the partial is parsed again.
		conv.partial = { role: "assistant", content: [{ type: "text", text: "stre" }] };
		renderConversation(conv);
		(conv.partial.content as Array<{ text: string }>)[0].text += "aming";
		renderConversation(conv);
		expect(parses.n).toBe(602);
	});

	it("tolerates text and thinking blocks with missing fields", () => {
		const conv = createConversation([{ role: "assistant", content: [{ type: "text" }, { type: "thinking" }] as never, timestamp: 1 }]);
		expect(() => renderConversation(conv)).not.toThrow();
	});
});

describe("renderMarkdown cache", () => {
	it("is least-recently-used: a hit keeps an entry alive", () => {
		renderMarkdown("keep me");
		for (let i = 0; i < 499; i++) renderMarkdown(`filler ${i}`);
		renderMarkdown("keep me"); // refresh
		renderMarkdown("one more"); // evicts the oldest filler, not "keep me"
		parses.n = 0;
		renderMarkdown("keep me");
		expect(parses.n).toBe(0);
		renderMarkdown("filler 0");
		expect(parses.n).toBe(1);
	});
});

// Flatten a lit TemplateResult to text, spelling out bound values, so tests can
// assert on what the template contains without a DOM.
function flat(v: unknown): string {
	if (v == null || v === false) return "";
	if (Array.isArray(v)) return v.map(flat).join("");
	if (typeof v === "object" && v !== null && "strings" in v && "values" in v) {
		const t = v as { strings: readonly string[]; values: unknown[] };
		return t.strings.map((s, i) => s + (i < t.values.length ? flat(t.values[i]) : "")).join("");
	}
	if (typeof v === "object") return JSON.stringify(v);
	return String(v);
}

const REF = { type: "image", mimeType: "image/png", ref: "r1", width: 4, height: 3 } as const;
const showCall = (args: Record<string, unknown>) => ({ type: "toolCall", id: "c1", name: "show_image", arguments: args });
function convWith(calls: unknown[], result?: Record<string, unknown>, extra: AgentMessage[] = []) {
	const msgs: AgentMessage[] = [...extra, { role: "assistant", content: calls as never, timestamp: 1 }];
	if (result) msgs.push({ role: "toolResult", toolCallId: "c1", timestamp: 2, ...result } as AgentMessage);
	return createConversation(msgs);
}

describe("attachments in the conversation", () => {
	const notes = { name: "notes.md", size: 3174, path: "/data/uploads/s1/notes.md", inline: "SECRET\n" };
	it("a user message with an attachments block renders chips, hides the inlined contents and keeps the text", () => {
		const out = flat(renderConversation(createConversation([{ role: "user", content: formatAttachments("look", [notes]), timestamp: 1 }])));
		expect(out).toContain("look");
		expect(out).toContain("notes.md");
		expect(out).toContain("3.1 KB");
		expect(out).not.toContain("SECRET");
		expect(out).not.toContain("<pi-web");
	});

	it("a user message with an unterminated block renders as plain text", () => {
		const out = flat(renderConversation(createConversation([{ role: "user", content: "typed by hand\n\n<pi-web-attachments>\n- x (1 B) → /x", timestamp: 1 }])));
		expect(out).toContain("<pi-web-attachments>");
	});
});

describe("images in the conversation", () => {
	it("a show_image result renders as a figure, not a collapsed card", () => {
		const out = flat(
			renderConversation(
				convWith([showCall({ path: "shot.png", caption: "The login page" })], {
					content: [{ type: "text", text: "Displayed in the conversation: shot.png" }, REF],
					details: { path: "/w/shot.png" },
				}),
			),
		);
		expect(out).toContain("<pi-image");
		expect(out).toContain(".variant=figure");
		expect(out).toContain('"ref":"r1"');
		expect(out).toContain("The login page");
		expect(out).toContain("show_image · shot.png");
		expect(out).not.toContain('<details class="tool');
	});

	it("a show_image with see:false takes the image from details.image", () => {
		const out = flat(
			renderConversation(
				convWith([showCall({ path: "a.png", see: false })], {
					content: [{ type: "text", text: "Displayed in the conversation: a.png" }],
					details: { path: "/w/a.png", image: REF },
				}),
			),
		);
		expect(out).toContain(".variant=figure");
		expect(out).toContain('"ref":"r1"');
		expect(out).not.toContain('<details class="tool');
	});

	it("a running show_image shows the spinner; a failed one the normal error card", () => {
		const running = createConversation([{ role: "assistant", content: [showCall({ path: "a.png" })] as never, timestamp: 1 }]);
		running.tools.c1 = { running: true, isError: false } as never;
		const r = flat(renderConversation(running));
		expect(r).toContain('<span class="spin">');
		expect(r).not.toContain("<pi-image");

		const failed = flat(renderConversation(convWith([showCall({ path: "a.png" })], { isError: true, content: [{ type: "text", text: "not an image" }] })));
		expect(failed).toContain('<details class="tool error"');
		expect(failed).toContain("not an image");
		expect(failed).not.toContain("<pi-image");
	});

	it("other tools' images render as thumbnails under the text output", () => {
		const out = flat(
			renderConversation(
				convWith([{ type: "toolCall", id: "c1", name: "read", arguments: { path: "x.png" } }], {
					content: [{ type: "text", text: "Read image file" }, REF],
				}),
			),
		);
		expect(out).toContain('<pre class="out">Read image file</pre>');
		expect(out).toContain(".variant=thumb");
		expect(out.indexOf('<pre class="out">')).toBeLessThan(out.indexOf("<pi-image"));
		expect(out).toContain('<details class="tool ok"');
	});

	it("user images render through pi-image", () => {
		const out = flat(renderConversation(createConversation([{ role: "user", content: [{ type: "text", text: "look" }, REF], timestamp: 1 }] as never)));
		expect(out).toContain("<pi-image");
		expect(out).toContain(".variant=thumb");
		expect(out).not.toContain("<img");
	});

	it("inline data images still render", () => {
		const out = flat(renderConversation(createConversation([{ role: "user", content: [{ type: "image", mimeType: "image/png", data: "AAAA" }], timestamp: 1 }] as never)));
		expect(out).toContain("<pi-image");
		expect(out).toContain('"data":"AAAA"');
		expect(out).not.toContain('"ref"');
	});

	it("passes the loader to every image", () => {
		const loader = { load: async () => "blob:x", dispose() {} } as never;
		const out = flat(renderConversation(createConversation([{ role: "user", content: [REF], timestamp: 1 }] as never), loader));
		expect(out).toContain(".loader={");
	});
});

describe("preview in the conversation", () => {
	const previewCall = { type: "toolCall", id: "c1", name: "preview", arguments: {} };
	const details = { url: "https://spark-713a.tail9274fa.ts.net:10600", label: "fret", kind: "dev", port: 10600, root: "/x" };
	it("a finished preview renders a card with an Open preview link", () => {
		const out = flat(renderConversation(convWith([previewCall], { content: [{ type: "text", text: "ok" }], details })));
		expect(out).toContain("preview-card");
		expect(out).toContain("Open preview");
		expect(out).toContain("https://spark-713a.tail9274fa.ts.net:10600");
		expect(out).toContain('target="_blank"');
		expect(out).toContain('rel="noopener"');
		expect(out).toContain("fret");
		expect(out).not.toContain("<code>"); // the host is the link's, not shown: it made the card wider than a phone
	});
	it("an error result is the ordinary error card", () => {
		const out = flat(renderConversation(convWith([previewCall], { content: [{ type: "text", text: "no" }], isError: true, details })));
		expect(out).toContain('<details class="tool error">');
		expect(out).not.toContain("preview-card");
	});
	it("a stopped result is the ordinary tool card", () => {
		const out = flat(renderConversation(convWith([previewCall], { content: [{ type: "text", text: "stopped" }], details: { stopped: true } })));
		expect(out).toContain("<details");
		expect(out).not.toContain("preview-card");
	});
	it("renderPreviewCard shows the label and links the url without printing it", () => {
		const out = flat(renderPreviewCard({ url: "https://h:1/", label: "x", kind: "static" }));
		expect(out).toContain("href=https://h:1/");
		expect(out).toContain(">x<");
		expect(out).not.toContain("h:1/<");
	});
	it("a bash result that auto-opened the emulator renders its tool card, then the preview card", () => {
		const bashCall = { type: "toolCall", id: "c1", name: "bash", arguments: { command: "pebble install --emulator emery" } };
		const preview = { url: "https://h:10601", label: "emery emulator", kind: "emulator", port: 10601, root: "emulator:emery", platform: "emery" };
		const out = flat(renderConversation(convWith([bashCall], { content: [{ type: "text", text: "installed" }], details: { exitCode: 0, preview } })));
		expect(out).toContain('<details class="tool ok">');
		expect(out).toContain("preview-card");
		expect(out).toContain("href=https://h:10601");
		expect(out).toContain(">emery emulator<");
		expect(out.indexOf("</details>")).toBeLessThan(out.indexOf("preview-card"));
	});
	it("a bash result without details.preview renders no preview card", () => {
		const bashCall = { type: "toolCall", id: "c1", name: "bash", arguments: { command: "pebble build" } };
		const out = flat(renderConversation(convWith([bashCall], { content: [{ type: "text", text: "built" }], details: { exitCode: 0 } })));
		expect(out).toContain('<details class="tool ok">');
		expect(out).not.toContain("preview-card");
	});
	it("renderPreviewCard renders the emulator kind like the others", () => {
		const out = flat(renderPreviewCard({ url: "https://h:10601/", label: "emery emulator", kind: "emulator" }));
		expect(out).toContain("href=https://h:10601/");
		expect(out).toContain(">emery emulator<");
	});
});

describe("routed thinking level per reply", () => {
	const reply = (extra: Record<string, unknown>, content: unknown[]) =>
		flat(renderConversation(createConversation([{ role: "assistant", content, timestamp: 1, ...extra } as never])));

	it("puts the reply's level in the thinking line", () => {
		const out = reply({ thinkingLevel: "xhigh", stopReason: "stop" }, [{ type: "thinking", thinking: "two words" }, { type: "text", text: "done" }]);
		expect(out).toContain("thinking · xhigh · 2 words");
	});

	it("marks a final reply that used no thinking", () => {
		expect(reply({ thinkingLevel: "off", stopReason: "stop" }, [{ type: "text", text: "Hello!" }])).toContain("no thinking");
	});

	it("doesn't mark tool steps at off", () => {
		expect(reply({ thinkingLevel: "off", stopReason: "toolUse" }, [{ type: "text", text: "listing" }])).not.toContain("no thinking");
	});

	it("is unchanged when a reply has no recorded level", () => {
		const out = reply({ stopReason: "stop" }, [{ type: "thinking", thinking: "two words" }, { type: "text", text: "done" }]);
		expect(out).toContain("thinking · 2 words");
		expect(out).not.toContain("no thinking");
	});
});

describe("TL;DR line is hidden", () => {
	const reply = (content: unknown[], streaming = false) => {
		const conv = createConversation(streaming ? [] : ([{ role: "assistant", content, timestamp: 1 }] as never));
		if (streaming) conv.partial = { role: "assistant", content, timestamp: 1 } as never;
		return flat(renderConversation(conv));
	};

	it("strips the line from the last text block", () => {
		const out = reply([{ type: "text", text: "All done.\n\nTL;DR [x]: y" }]);
		expect(out).toContain("All done.");
		expect(out).not.toContain("TL;DR");
	});

	it("strips it while streaming too", () => {
		expect(reply([{ type: "text", text: "All done.\n\nTL;DR [x]: y" }], true)).not.toContain("TL;DR");
	});

	it("keeps a TL;DR line in an earlier block", () => {
		const out = reply([{ type: "text", text: "TL;DR [a]: early" }, { type: "toolCall", id: "t", name: "bash", arguments: {} }, { type: "text", text: "end" }]);
		expect(out).toContain("TL;DR");
	});

	it("strips the last text block even when a toolCall follows", () => {
		const out = reply([{ type: "text", text: "hi\n\nTL;DR [a]: b" }, { type: "toolCall", id: "t", name: "bash", arguments: {} }]);
		expect(out).not.toContain("TL;DR");
	});

	it("renders a reply without one as before", () => {
		const plain = reply([{ type: "text", text: "just text" }]);
		expect(plain).toContain("just text");
		expect(plain).toBe(flat(renderConversation(createConversation([{ role: "assistant", content: [{ type: "text", text: "just text" }], timestamp: 1 }] as never))));
	});
});

// Walk a lit template tree and return the bound value of every `data-ordinal=` slot, in order.
function ordinalSlots(v: unknown): unknown[] {
	if (Array.isArray(v)) return v.flatMap(ordinalSlots);
	if (typeof v === "object" && v !== null && "strings" in v && "values" in v) {
		const t = v as { strings: readonly string[]; values: unknown[] };
		return t.strings.flatMap((s, i) => [...(/data-ordinal=$/.test(s) ? [t.values[i]] : []), ...(i < t.values.length ? ordinalSlots(t.values[i]) : [])]);
	}
	return [];
}

describe("message ordinals", () => {
	const marks = (c: ReturnType<typeof createConversation>) =>
		[...flat(renderConversation(c)).matchAll(/class="(user|assistant)" data-ordinal=([^>\s]*)/g)].map((m) => `${m[1]}:${m[2]}`);

	it("numbers user and assistant messages in order, skipping tool results", () => {
		const conv = createConversation([
			{ role: "user", content: "a", timestamp: 1 },
			{ role: "assistant", content: [{ type: "toolCall", id: "t", name: "bash", arguments: {} }], timestamp: 2 },
			{ role: "toolResult", toolCallId: "t", content: [{ type: "text", text: "x" }], timestamp: 3 },
			{ role: "assistant", content: [{ type: "text", text: "b" }], timestamp: 4 },
			{ role: "user", content: "c", timestamp: 5 },
		] as never);
		expect(marks(conv)).toEqual(["user:0", "assistant:1", "assistant:2", "user:3"]);
	});

	it("gives the streaming partial no ordinal", () => {
		const conv = createConversation([{ role: "user", content: "a", timestamp: 1 }] as never);
		conv.partial = { role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 2 } as never;
		const slots = ordinalSlots(renderConversation(conv));
		expect(slots).toHaveLength(2);
		expect(slots[0]).toBe(0);
		// The binding itself must be lit's `nothing` (attribute removed), not undefined, "" or a number.
		expect(slots[1]).toBe(nothing);
	});

	it("the slot check rejects undefined, empty and numeric values", () => {
		for (const bad of [undefined, "", 0]) {
			const slots = ordinalSlots(html`<div class="assistant" data-ordinal=${bad}></div>`);
			expect(slots[0]).not.toBe(nothing);
		}
	});
});

describe("washJump", () => {
	const fakeEl = () => {
		const classes = new Set<string>();
		const listeners = new Map<string, (e: Event) => void>();
		const el = {
			classList: { add: (c: string) => void classes.add(c), remove: (c: string) => void classes.delete(c) },
			offsetWidth: 0,
			addEventListener: (t: string, f: (e: Event) => void) => void listeners.set(t, f),
			removeEventListener: (t: string) => void listeners.delete(t),
		};
		return { el: el as never, classes, listeners };
	};
	it("adds .jump and drops it when the fade ends", () => {
		const { el, classes, listeners } = fakeEl();
		washJump(el, false);
		expect(classes.has("jump")).toBe(true);
		listeners.get("animationend")?.({ animationName: "other" } as never);
		expect(classes.has("jump")).toBe(true); // another animation ending is not the fade
		listeners.get("animationend")?.({ animationName: "jump-fade" } as never);
		expect(classes.has("jump")).toBe(false);
		expect(listeners.size).toBe(0);
	});
	it("under reduced motion drops .jump after 300 ms", () => {
		const { el, classes } = fakeEl();
		const timers: Array<[() => void, number]> = [];
		washJump(el, true, (f, ms) => timers.push([f, ms]));
		expect(classes.has("jump")).toBe(true);
		expect(timers.map((t) => t[1])).toEqual([300]);
		timers[0][0]();
		expect(classes.has("jump")).toBe(false);
	});
});

describe("compact mode", () => {
	it("collapses multi-step thinking and tool calls across assistant messages into one work disclosure above the reply", () => {
		const conv = createConversation([
			{ role: "user", content: "fix it", timestamp: 1 },
			{ role: "assistant", content: [{ type: "thinking", thinking: "checking" }, { type: "toolCall", id: "t1", name: "read", arguments: { path: "a.ts" } }], timestamp: 2 },
			{ role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "code" }], timestamp: 3 },
			{ role: "assistant", content: [{ type: "toolCall", id: "t2", name: "edit", arguments: { path: "a.ts" } }], timestamp: 4 },
			{ role: "toolResult", toolCallId: "t2", content: [{ type: "text", text: "ok" }], timestamp: 5 },
			{ role: "assistant", content: [{ type: "thinking", thinking: "done" }, { type: "text", text: "All fixed." }], timestamp: 6 },
		] as never);
		const out = flat(renderConversation(conv, null, true));
		expect(out.match(/<details class="work/g)?.length).toBe(1);
		expect(out).toContain("worked · 2 tool calls");
		expect(out).toContain("All fixed.");
		expect(out.indexOf("worked · 2 tool calls")).toBeLessThan(out.indexOf("All fixed."));
		expect(out).toContain('<details class="tool ok">');
		expect(out).toContain('data-ordinal=3');
	});

	it("shows 'working…' while a tool is running and 'thinking…' while streaming thinking", () => {
		const running = createConversation([
			{ role: "user", content: "run", timestamp: 1 },
			{ role: "assistant", content: [{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls" } }], timestamp: 2 },
		] as never);
		running.streaming = true;
		running.tools.t1 = { name: "bash", args: { command: "ls" }, running: true };
		const rOut = flat(renderConversation(running, null, true));
		expect(rOut).toContain('<details class="work live');
		expect(rOut).toContain("working… · 1 tool call");

		const thinking = createConversation([
			{ role: "user", content: "think", timestamp: 1 },
			{ role: "assistant", content: [{ type: "toolCall", id: "t1", name: "read", arguments: { path: "a.ts" } }], timestamp: 2 },
			{ role: "toolResult", toolCallId: "t1", content: [{ type: "text", text: "ok" }], timestamp: 3 },
		] as never);
		thinking.streaming = true;
		thinking.partial = { role: "assistant", content: [{ type: "thinking", thinking: "analyzing" }] } as never;
		const tOut = flat(renderConversation(thinking, null, true));
		expect(tOut).toContain("thinking… · 1 tool call");

		const thinkOnly = createConversation([{ role: "user", content: "hi", timestamp: 1 }] as never);
		thinkOnly.streaming = true;
		thinkOnly.partial = { role: "assistant", content: [{ type: "thinking", thinking: "pondering" }] } as never;
		const toOut = flat(renderConversation(thinkOnly, null, true));
		expect(toOut).toContain('<details class="think live">');
		expect(toOut).toContain("thinking…");
	});

	it("surfaces tool error counts in the collapsed status and keeps show_image / preview cards visible outside", () => {
		const previewDetails = { url: "https://h:10600", label: "app", kind: "dev" };
		const conv = createConversation([
			{ role: "user", content: "build", timestamp: 1 },
			{
				role: "assistant",
				content: [
					{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "test" } },
					{ type: "toolCall", id: "t2", name: "preview", arguments: {} },
				],
				timestamp: 2,
			},
			{ role: "toolResult", toolCallId: "t1", isError: true, content: [{ type: "text", text: "fail" }], timestamp: 3 },
			{ role: "toolResult", toolCallId: "t2", content: [{ type: "text", text: "ok" }], details: previewDetails, timestamp: 4 },
		] as never);
		const out = flat(renderConversation(conv, null, true));
		expect(out).toContain("worked · 1 tool call");
		expect(out).toContain("1 error");
		expect(out).toContain("preview-card");
		// Preview card renders outside the collapsed work disclosure.
		expect(out.indexOf("preview-card")).toBeGreaterThan(out.lastIndexOf("</details>"));
	});
});
