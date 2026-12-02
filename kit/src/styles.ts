import { css } from "lit";

// Reusable layout & surface patterns (forms, cards, rows, empty states, notices, key-value lists).
// Included inside `sharedStyles` and also exported standalone.
export const patternStyles = css`
	.form { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 14px 16px; align-items: center; }
	.form label { color: var(--text-secondary); }
	.form .hint, .form .error { grid-column: 1 / -1; margin-top: -10px; font-size: 0.85rem; }
	.form .hint { color: var(--text-muted); }
	.form .error { color: var(--accent); }
	.form input[aria-invalid="true"], .form select[aria-invalid="true"] { border-color: var(--accent); }
	.form input:not([type="checkbox"]):not([type="radio"]), .form select { width: 220px; max-width: 100%; justify-self: end; }
	.form .switch { justify-self: end; }
	.form label:has(input) { display: inline-flex; align-items: center; gap: 8px; color: var(--text-primary); }
	.form label:has(input[type="checkbox"]) { grid-column: 1 / -1; }
	.form textarea { width: 100%; grid-column: 1 / -1; }
	@media (max-width: 480px) { .form input:not([type="checkbox"]):not([type="radio"]), .form select { width: 160px; } }
	.card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 14px 16px; display: grid; gap: 8px; }
	.card h3 { margin: 0; font-size: 1rem; font-weight: 600; }
	.card p { margin: 0; color: var(--text-secondary); }
	.rows { display: grid; border-top: 1px solid var(--line); }
	.rows > .row { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-bottom: 1px solid var(--line); min-height: 44px; }
	.rows > .row .text { flex: 1; min-width: 0; display: grid; }
	.rows > .row .text span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.rows > .row .text small { color: var(--text-muted); }
	.rows > .row .actions { display: flex; gap: 2px; margin-right: -8px; }
	.empty { display: grid; justify-items: center; gap: 10px; padding: 28px 16px; text-align: center; color: var(--text-muted); border: 1px dashed var(--line); border-radius: var(--radius); }
	.empty strong { color: var(--text-secondary); font-weight: 600; }
	.empty svg { width: 28px; height: 28px; }
	.notice { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; background: var(--panel); border-left: 3px solid var(--primary); border-radius: var(--radius); }
	.notice.alert { border-left-color: var(--accent); }
	.notice svg { width: 18px; height: 18px; flex: none; margin-top: 2px; color: var(--text-muted); }
	.notice.alert svg { color: var(--accent); }
	.notice p { margin: 0; }
	.kv { display: grid; grid-template-columns: auto 1fr; gap: 6px 18px; margin: 0; }
	.kv dt { color: var(--text-muted); }
	.kv dd { margin: 0; font-variant-numeric: tabular-nums; }
`;

// Small vocabulary shared by every component (shadow DOM doesn't inherit page CSS).
export const sharedStyles = css`
	:host { box-sizing: border-box; }
	*, *::before, *::after { box-sizing: inherit; }
	a { color: var(--primary); text-decoration: none; }
	button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
	input:not([type="checkbox"]):not([type="radio"]):not([type="range"]), textarea, select {
		font: inherit;
		font-size: 16px; /* stops iOS zooming on focus */
		color: var(--text-primary);
		background: var(--bg);
		border: 1px solid var(--border-color);
		border-radius: var(--radius);
		padding: 7px 10px;
	}
	input:disabled, textarea:disabled, select:disabled { opacity: 0.45; cursor: default; }
	input[type="checkbox"], input[type="radio"] { accent-color: var(--primary); width: 18px; height: 18px; margin: 0; cursor: pointer; }
	input[type="range"] {
		-webkit-appearance: none; appearance: none;
		background: transparent; cursor: pointer; margin: 0; padding: 0; border: 0;
		accent-color: var(--primary); height: 24px;
	}
	input[type="range"]::-webkit-slider-runnable-track { height: 4px; border-radius: 999px; background: var(--surface); }
	input[type="range"]::-webkit-slider-thumb {
		-webkit-appearance: none; appearance: none;
		width: 18px; height: 18px; margin-top: -7px; border-radius: 50%;
		background: var(--primary); border: 2px solid var(--bg); box-shadow: 0 1px 3px var(--shadow-color);
	}
	input[type="range"]::-moz-range-track { height: 4px; border-radius: 999px; background: var(--surface); }
	input[type="range"]::-moz-range-thumb {
		width: 18px; height: 18px; border-radius: 50%;
		background: var(--primary); border: 2px solid var(--bg); box-shadow: 0 1px 3px var(--shadow-color);
	}
	details { border-top: 1px solid var(--line); padding: 10px 0; }
	details:last-of-type { border-bottom: 1px solid var(--line); }
	summary {
		display: flex; align-items: center; justify-content: space-between; gap: 8px;
		cursor: pointer; list-style: none; font-weight: 500; color: var(--text-primary);
		min-height: 36px; user-select: none;
	}
	summary::-webkit-details-marker { display: none; }
	summary::after {
		content: ""; width: 7px; height: 7px; flex: none; margin-right: 4px;
		border-right: 1.5px solid var(--text-muted); border-bottom: 1.5px solid var(--text-muted);
		transform: rotate(-45deg); transition: transform 0.2s ease-out;
	}
	details[open] > summary::after { transform: rotate(45deg); }
	details > :not(summary) { margin-top: 8px; }
	:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
	.u { position: relative; }
	.u.plain { color: var(--text-primary); }
	.u::after { content: ""; position: absolute; left: 0; bottom: -3px; height: 2px; width: 0; background: var(--primary); transition: width 0.2s ease-out; }
	.u:hover::after, .u:focus-visible::after, .u.on::after { width: 100%; }
	.btn {
		display: inline-flex; align-items: center; justify-content: center; gap: 6px;
		background: var(--primary); color: #000;
		border: 1px solid var(--primary); border-radius: var(--radius);
		padding: 6px 12px; font-weight: 500; font-size: 0.9rem; line-height: 1.2;
	}
	.btn:disabled { opacity: 0.45; cursor: default; }
	.btn.ghost { background: transparent; color: var(--text-primary); border-color: var(--border-color); }
	.btn.danger { background: var(--accent); color: #fff; border-color: var(--accent); }
	.btn[aria-busy="true"] { opacity: 0.7; cursor: progress; pointer-events: none; }
	.btn[aria-busy="true"]::before {
		content: ""; width: 7px; height: 7px; border-radius: 50%; flex: none;
		background: currentColor; animation: pulse 1.4s ease-in-out infinite;
	}
	.btn svg { width: 16px; height: 16px; flex: none; }
	.icon-btn { display: grid; place-items: center; width: 36px; height: 36px; flex: none; color: var(--text-muted); }
	.icon-btn:hover { color: var(--text-primary); }
	.icon-btn:disabled { opacity: 0.45; cursor: default; }
	.icon-btn:disabled:hover { color: var(--text-muted); }
	.icon-btn svg { width: 20px; height: 20px; }
	.badge { padding: 1px 8px; border: 1px solid var(--line); border-radius: 999px; font-size: 0.72rem; color: var(--text-secondary); font-variant-numeric: tabular-nums; }
	.label { font-family: var(--font-display); letter-spacing: 0.12em; text-transform: lowercase; color: var(--text-muted); font-size: 0.75rem; }
	.status { display: inline-flex; align-items: center; gap: 8px; }
	.row-end { display: flex; gap: 10px; justify-content: flex-end; margin-top: 8px; }
	.dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex: none; }
	.dot.live { background: var(--primary); }
	.dot.running { background: var(--accent); animation: pulse 1.4s ease-in-out infinite; }
	.dot.needs_you { background: var(--accent); }
	.dot.error { background: transparent; box-shadow: inset 0 0 0 2px var(--accent); }
	@keyframes pulse { 50% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--accent), transparent 70%); } }
	.seg { display: inline-flex; border: 1px solid var(--border-color); border-radius: var(--radius); overflow: hidden; width: max-content; }
	.seg button { padding: 5px 14px; font-size: 0.9rem; }
	.seg button.on { background: var(--text-primary); color: var(--bg); }
	.seg button:disabled { opacity: 0.45; cursor: default; }
	.switch { position: relative; width: 44px; height: 26px; flex: none; border-radius: 999px; background: var(--surface); transition: background-color 0.2s ease-out; }
	.switch::after { content: ""; position: absolute; top: 3px; left: 3px; width: 20px; height: 20px; border-radius: 50%; background: var(--bg); transition: transform 0.2s ease-out; }
	.switch[aria-checked="true"] { background: var(--primary); }
	.switch[aria-checked="true"]::after { transform: translateX(18px); }
	.switch:disabled { opacity: 0.45; cursor: default; }
	.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
	${patternStyles}
	@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
`;
