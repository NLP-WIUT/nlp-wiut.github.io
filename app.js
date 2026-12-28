"use strict";
const API = window.JUDGE_API;
const app = document.getElementById("app");
const VERDICTS = {
  AC: "Accepted", WA: "Wrong answer", TLE: "Time limit", MLE: "Memory limit",
  RE: "Runtime error", OLE: "Too much output", IE: "Judge error", SKIP: "Not run",
};
let user = null;
let view = 0; // increases on every navigation, so late replies and timers can tell they are stale

// ---------- helpers ----------

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode: keep going without it */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* same */ } },
};
let token = store.get("token");

function notice(text) {
  const el = document.getElementById("notice");
  el.textContent = text || "";
  el.hidden = !text;
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(API + "/api" + path, {
      method: options.method || (options.body ? "POST" : "GET"),
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    notice("The judge server cannot be reached. Check your connection, or try again in a few minutes.");
    throw new Error("The judge server cannot be reached.");
  }
  notice("");
  if (options.raw && res.ok) return res.blob();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && token) { signOutLocally(); route(); }
    throw new Error(typeof data.detail === "string" ? data.detail : "Something went wrong. Check the form and try again.");
  }
  return data;
}

function signOutLocally() {
  token = null; user = null;
  store.del("token");
}

const when = (t) => new Date(t * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

function score(v) {
  if (v === null || v === undefined) return h("span", { className: "score s-none" }, "–");
  return h("span", { className: "score " + (v === 100 ? "s-full" : v > 0 ? "s-part" : "s-zero") }, `${v} / 100`);
}

function status(s) {
  if (s.status === "done") return score(s.score);
  if (s.status === "error") return h("span", { className: "v bad" }, "Judge error");
  return h("span", { className: "v wait" }, s.status === "running" ? "Judging…" : "In queue");
}

function show(title, ...nodes) {
  document.title = title + " · NLP Judge";
  app.replaceChildren(...nodes);
}

function header() {
  document.getElementById("top").replaceChildren(h("nav", { ariaLabel: "Main" },
    h("a", { className: "name", href: "#/" }, "NLP Judge · 6COSC032C"),
    user && h("a", { href: "#/" }, "Problems"),
    h("a", { href: "#/editor" }, "Code editor"),
    !user && h("a", { href: "#/" }, "Sign in"),
    user?.is_admin && h("a", { href: "#/teacher" }, "Manage course"),
    user && h("span", {}, user.name),
    user && h("button", {
      onclick: async () => { await api("/logout", { method: "POST" }).catch(() => {}); signOutLocally(); location.hash = "#/"; route(); },
    }, "Sign out")));
}

function table(heads, rows) {
  return h("div", { className: "scroll" }, h("table", { className: "list" },
    h("thead", {}, h("tr", {}, heads.map((x) => h("th", {}, x)))),
    h("tbody", {}, rows.map((r) => h("tr", {}, r.map((c) => h("td", {}, c)))))));
}

// ---------- Python in the browser ----------

const RUN_LIMIT = 20; // seconds; Python in a browser is several times slower than on the judge

const python = {
  worker: null, loaded: false, finish: null,
  start() {
    this.worker = new Worker("runner.js", { type: "module" });
    this.loaded = false;
    this.ready = new Promise((resolve, reject) => {
      this.worker.onmessage = ({ data }) => {
        if (data.type === "ready") { this.loaded = true; resolve(); }
        else if (data.type === "broken") reject(new Error("Python could not be loaded: " + data.message));
        else this.finish?.(data);
      };
      this.worker.onerror = () => reject(new Error("Python could not be loaded. Check your connection, or use a newer browser."));
    });
    this.ready.catch(() => { this.reset(); });
  },
  reset() { this.worker?.terminate(); this.worker = null; this.loaded = false; },
  // Ends the running program, if any.
  stop(reason = "stopped") { const f = this.finish; if (f) { this.reset(); f({ type: reason }); } },
  async run(code, input) {
    if (!this.worker) this.start();
    await this.ready;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.stop("timeout"), RUN_LIMIT * 1000);
      this.finish = (r) => {
        clearTimeout(timer);
        this.finish = null;
        if (r.type === "crashed") this.reset();
        resolve(r);
      };
      this.worker.postMessage({ code, input });
    });
  },
};

// Same rules as the judge's checker: compare tokens, and numbers within the tolerance if there is one.
function sameOutput(expected, got, tolerance) {
  const split = (t) => t.split(/\s+/).filter(Boolean);
  const e = split(expected), g = split(got);
  const num = (t) => (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t) ? Number(t) : NaN);
  return e.length === g.length && e.every((x, i) => x === g[i]
    || (tolerance && Math.abs(num(x) - num(g[i])) <= tolerance * Math.max(1, Math.abs(num(x)))));
}

function makeEditor(box, draftKey, initial) {
  const editor = CodeMirror(box, {
    mode: "python", lineNumbers: true, indentUnit: 4, matchBrackets: true, autoCloseBrackets: true,
    value: store.get(draftKey) ?? initial,
    // Tab indents; Shift-Tab un-indents. Esc then Tab leaves the editor for keyboard users.
    extraKeys: {
      Tab: (cm) => cm.somethingSelected() ? cm.indentSelection("add") : cm.replaceSelection("    ", "end"),
      "Shift-Tab": "indentLess",
      "Ctrl-/": "toggleComment", "Cmd-/": "toggleComment",
      Esc: (cm) => cm.getInputField().blur(),
    },
  });
  editor.getInputField().setAttribute("aria-label", "Program code");
  editor.on("change", () => store.set(draftKey, editor.getValue()));
  return editor;
}

// Run buttons, an input box and the output. The caller places the buttons and attaches the editor.
function runPanel(samples, tolerance, openEnded) {
  let editor;
  const input = h("textarea", { rows: 5, spellcheck: false, value: samples[0]?.input ?? "" });
  const output = h("div", { ariaLive: "polite" });
  const run = h("button", { title: "Ctrl+Enter" }, "Run");
  const check = samples.length > 0 && h("button", {}, "Run samples");
  const stop = h("button", { hidden: true, onclick: () => python.stop() }, "Stop");

  const report = (r) => {
    if (r.type === "timeout") return h("p", {}, h("span", { className: "v bad" }, "Stopped"), ` after ${RUN_LIMIT} seconds. Look for an endless loop, or try a smaller input.`);
    if (r.type === "stopped") return h("p", {}, h("span", { className: "v" }, "Stopped"));
    if (r.type === "crashed") return h("p", {}, h("span", { className: "v bad" }, "Python crashed"), " It probably ran out of memory.");
    return h("div", {},
      h("p", {}, h("span", { className: "v " + (r.failed ? "bad" : "good") }, r.failed ? "Error" : "Finished"), h("span", { className: "muted" }, ` ${r.seconds.toFixed(2)} s in your browser`)),
      r.stdout ? h("pre", {}, r.stdout.length > 20000 ? r.stdout.slice(0, 20000) + "\n… (shortened)" : r.stdout) : !r.stderr && h("p", { className: "muted" }, "The program printed nothing."),
      r.stderr && h("pre", { className: "stderr" }, r.stderr));
  };

  async function busy(work) {
    if (!stop.hidden) return;
    run.disabled = true; if (check) check.disabled = true;
    stop.hidden = false;
    output.replaceChildren(h("p", { className: "muted" }, python.loaded ? "Running…" : "Starting Python. The first time takes a few seconds…"));
    try { await work(); } catch (err) { output.replaceChildren(h("p", { className: "error" }, err.message)); }
    run.disabled = false; if (check) check.disabled = false;
    stop.hidden = true;
  }

  run.addEventListener("click", () => busy(async () => output.replaceChildren(report(await python.run(editor.getValue(), input.value)))));
  if (check) check.addEventListener("click", () => busy(async () => {
    const parts = [];
    for (const [i, s] of samples.entries()) {
      const r = await python.run(editor.getValue(), s.input);
      const passed = r.type === "done" && !r.failed && sameOutput(s.output, r.stdout, tolerance);
      parts.push(h("section", { className: "sub" }, h("header", {}, `Sample ${i + 1}`, (passed || !openEnded || r.type !== "done" || r.failed) && h("span", { className: "v " + (passed ? "good" : "bad") }, passed ? "Correct" : "Not correct")),
        !passed && [report(r), h("div", { className: "muted" }, "Expected output"), h("pre", {}, s.output)]));
      output.replaceChildren(...parts);
      if (r.type !== "done") break;
    }
  }));
  return {
    buttons: [run, check, stop].filter(Boolean),
    body: h("div", {}, h("label", { className: "input" }, "Input for Run", input), output),
    attach(cm) { editor = cm; cm.addKeyMap({ "Ctrl-Enter": () => run.click(), "Cmd-Enter": () => run.click() }); },
  };
}

function loadFile(getEditor) {
  const file = h("input", {
    type: "file", accept: ".py", hidden: true,
    onchange: async () => { if (file.files[0]) getEditor().setValue(await file.files[0].text()); file.value = ""; },
  });
  return [h("button", { onclick: () => file.click() }, "Load a .py file"), file];
}

// ---------- pages ----------

function editorPage() {
  const box = h("div", { className: "tall" });
  const panel = runPanel([], null);
  let editor;
  show("Code editor", h("h1", {}, "Code editor"),
    h("p", { className: "muted" }, "Python 3 with the standard library, running inside your browser. Nothing is sent to the server, and your code is saved on this device."),
    h("div", { className: "problem" },
      h("section", { className: "card" }, box, h("div", { className: "row" }, panel.buttons, loadFile(() => editor),
        h("button", {
          onclick: () => {
            const url = URL.createObjectURL(new Blob([editor.getValue()], { type: "text/x-python" }));
            h("a", { href: url, download: "main.py" }).click();
            setTimeout(() => URL.revokeObjectURL(url), 5000);
          },
        }, "Download"))),
      h("section", { className: "card" }, h("h2", {}, "Input and output"), panel.body)));
  editor = makeEditor(box, "draft:editor", 'import re\nfrom collections import Counter\n\ntext = "The cat saw the dog. The dog saw the cat."\ntokens = re.findall(r"[a-z]+", text.lower())\nprint(Counter(tokens).most_common(3))\n');
  panel.attach(editor);
}

function loginPage(registering = false) {
  const error = h("p", { className: "error", role: "alert" });
  const field = (label, name, props = {}, hint) => h("label", {}, label, hint && h("small", {}, " " + hint), h("input", { name, required: true, ...props }));
  const button = h("button", { className: "main" }, registering ? "Create account" : "Sign in");
  const form = h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = "";
      button.disabled = true;
      try {
        const r = await api(registering ? "/register" : "/login", { body: Object.fromEntries(new FormData(form)) });
        token = r.token; user = r.user;
        store.set("token", token);
        route();
      } catch (err) { error.textContent = err.message; button.disabled = false; }
    },
  },
    field("Student ID", "student_id", { autocomplete: "username", maxLength: 32 }),
    registering && field("Full name", "name", { autocomplete: "name", maxLength: 80 }),
    field("Password", "password", { type: "password", autocomplete: registering ? "new-password" : "current-password", minLength: registering ? 8 : 1 }, registering && "at least 8 characters"),
    registering && field("Course code", "join_code", { autocomplete: "off" }, "from your teacher"),
    error, button);
  show(registering ? "Create account" : "Sign in", h("div", { className: "card login" },
    h("h1", {}, registering ? "Create your account" : "Sign in"),
    h("p", { className: "muted" }, "Submit your Python solutions and get a score for each subtask."),
    form,
    h("p", {}, registering ? "Already registered? " : "First time here? ",
      h("button", { type: "button", onclick: () => loginPage(!registering) }, registering ? "Sign in" : "Create an account"))));
}

async function homePage(id) {
  const sets = await api("/sets");
  if (id !== view) return;
  const about = (s) => {
    if (user.is_admin && !s.visible) return "Hidden from students";
    if (s.closed) return "Closed " + when(s.closes) + ". Submissions are no longer accepted.";
    const parts = [];
    if (user.is_admin && s.opens && s.opens * 1000 > Date.now()) parts.push("Opens " + when(s.opens));
    if (s.closes) parts.push("Closes " + when(s.closes));
    return parts.join(" · ");
  };
  show("Problems", h("h1", {}, "Problems"),
    h("p", { className: "muted" }, "Your score for a problem adds up the best result you reached on each subtask. Wrong submissions cost nothing. Problems marked * are optional bonus challenges."),
    sets.length ? h("ul", { className: "sets" }, sets.map((s) => h("li", { className: "card set" },
      h("div", {}, h("h2", {}, s.title), h("span", { className: "muted" }, about(s))),
      h("ul", { className: "tasks" }, s.tasks.map((t) => h("li", {},
        h("a", { href: `#/p/${s.id}/${t.id}` }, `${t.id}${t.level === "bonus" ? "*" : ""}. ${t.title}`),
        h("span", { className: "muted" }, t.level), score(t.score)))))))
      : h("p", { className: "card" }, "No problems are open yet. They appear here when your teacher publishes them."));
}

function resultView(sub) {
  if (sub.status === "queued" || sub.status === "running") return h("p", {}, status(sub));
  if (sub.status === "error" || !sub.result) return h("p", {}, "The judge had an internal problem with this submission. It is not your program's fault; tell your teacher.");
  const failedSample = sub.result.subtasks.flatMap((s) => s.tests).find((t) => (t.stderr || t.stdout) && t.verdict !== "SCORE");
  return h("div", {},
    h("p", {}, "Score for this submission: ", score(sub.score)),
    failedSample && h("div", {},
      h("strong", {}, `Your program on ${failedSample.name.replace("_0", " ").replace("_", " ")}: ${VERDICTS[failedSample.verdict]}`),
      failedSample.stdout && [h("div", { className: "muted" }, "Output"), h("pre", {}, failedSample.stdout)],
      failedSample.stderr && [h("div", { className: "muted" }, "Error"), h("pre", {}, failedSample.stderr)]),
    sub.result.subtasks.map((s) => h("section", { className: "sub" },
      h("header", {}, h("span", {}, s.points ? `Subtask ${s.id}: ${s.description}${s.average !== undefined ? ` (yours: ${s.average.toFixed(2)}%)` : ""}` : "Samples"),
        s.points ? h("span", { className: "score " + (s.passed ? "s-full" : "s-zero") }, `${s.earned} / ${s.points}`) : null),
      h("div", { className: "tests" }, s.tests.map((t, i) => h("span", {
        className: "v " + (t.verdict === "AC" ? "good" : t.verdict === "SKIP" || t.verdict === "SCORE" ? "" : "bad"),
        title: t.verdict === "SKIP" ? "Not run, because an earlier test of this subtask failed" : `${t.memory_mb} MB`,
      }, `${i + 1}. ${t.verdict === "SCORE" ? t.quality.toFixed(1) + "%" : VERDICTS[t.verdict]}${t.time !== undefined ? ` · ${t.time.toFixed(2)} s` : ""}`))))));
}

async function problemPage(id, setId, task) {
  const base = `/problems/${encodeURIComponent(setId)}/${encodeURIComponent(task)}`;
  const [p, first] = await Promise.all([api(base), api(base + "/submissions")]);
  if (id !== view) return;
  const draftKey = `draft:${user.student_id}:${setId}/${task}`;
  const statement = h("article", { className: "card statement" });
  statement.innerHTML = DOMPurify.sanitize(marked.parse(p.statement));
  for (const pre of statement.querySelectorAll("pre")) {
    const box = h("div", { className: "sample" });
    pre.replaceWith(box);
    const button = h("button", {
      onclick: async () => {
        try { await navigator.clipboard.writeText(pre.textContent); button.textContent = "Copied"; } catch { button.textContent = "Copy failed"; }
        setTimeout(() => { button.textContent = "Copy"; }, 1500);
      },
    }, "Copy");
    box.append(pre, button);
  }

  const editorBox = h("div");
  const error = h("p", { className: "error", role: "alert" });
  const result = h("div", { ariaLive: "polite" });
  const history = h("div");
  const locked = p.closed && !user.is_admin;
  const send = h("button", { className: "main", disabled: locked }, "Submit");
  const panel = runPanel(p.samples ?? [], p.tolerance, Boolean(p.metric));

  function drawHistory(subs) {
    history.replaceChildren(subs.length ? table(["#", "Sent", "Result"], subs.map((s) => [
      h("a", { href: "#/s/" + s.id }, String(s.id)), when(s.created), status(s)])) : h("p", { className: "muted" }, "Nothing submitted yet."));
  }

  async function follow(subId) {
    for (let failures = 0; id === view;) {
      try {
        const sub = await api("/submissions/" + subId);
        failures = 0;
        if (id !== view) return;
        result.replaceChildren(resultView(sub));
        if (sub.status === "done" || sub.status === "error") { drawHistory(await api(base + "/submissions")); return; }
      } catch (err) {
        if (++failures > 5) { error.textContent = err.message; return; }
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
  }

  send.addEventListener("click", async () => {
    error.textContent = "";
    send.disabled = true;
    try {
      const { id: subId } = await api(base + "/submit", { body: { code: editor.getValue() } });
      follow(subId);
    } catch (err) { error.textContent = err.message; }
    send.disabled = false;
  });

  show(p.title,
    h("div", { className: "row" }, h("a", { href: "#/" }, "Problems"), h("span", { className: "muted" }, p.set),
      p.siblings.map((x) => {
        const label = "Problem " + x + (p.bonus?.includes(x) ? "*" : "");
        return x === task ? h("strong", {}, label) : h("a", { href: `#/p/${setId}/${x}` }, label);
      }),
      p.closes && h("span", { className: "muted" }, (p.closed ? "Closed " : "Closes ") + when(p.closes))),
    h("div", { className: "problem" }, statement, h("section", { className: "card work" },
      h("h2", {}, "Your solution"),
      h("p", { className: "muted" }, "Python 3, standard library only. Run tests your program here in the browser; Submit sends it to the judge for a score."),
      editorBox,
      h("div", { className: "row" }, panel.buttons, send, loadFile(() => editor),
        locked && h("span", { className: "muted" }, "The deadline has passed.")),
      panel.body, error, result, h("h2", {}, "My submissions"), history)));
  const editor = makeEditor(editorBox, draftKey, "import sys\n\ndata = sys.stdin.read()\n");
  panel.attach(editor);
  drawHistory(first);
  const pending = first.find((s) => s.status === "queued" || s.status === "running");
  if (pending) follow(pending.id);
}

async function submissionPage(id, subId) {
  const sub = await api("/submissions/" + encodeURIComponent(subId));
  if (id !== view) return;
  const error = h("p", { className: "error", role: "alert" });
  show("Submission " + sub.id,
    h("h1", {}, "Submission " + sub.id),
    h("p", {}, h("a", { href: `#/p/${sub.set_id}/${sub.task}` }, `${sub.task}. ${sub.title}`),
      h("span", { className: "muted" }, ` · ${sub.name} (${sub.student_id}) · ${when(sub.created)}`)),
    h("div", { className: "problem" }, h("div", { className: "card" }, resultView(sub),
      user.is_admin && h("button", {
        onclick: async () => { try { await api(`/admin/submissions/${sub.id}/rejudge`, { method: "POST" }); route(); } catch (err) { error.textContent = err.message; } },
      }, "Judge again"), error),
    h("div", { className: "card" }, h("h2", {}, "Program"), h("pre", { style: "max-height:none" }, sub.code))));
  if (sub.status === "queued" || sub.status === "running") setTimeout(() => { if (id === view) route(); }, 1500);
}

async function teacherPage(id) {
  const [sets, book, subs] = await Promise.all([api("/sets"), api("/admin/gradebook"), api("/admin/submissions")]);
  if (id !== view) return;
  // datetime-local works in the teacher's own time zone.
  const toLocal = (t) => { if (!t) return ""; const d = new Date(t * 1000); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const fromLocal = (v) => (v ? new Date(v).getTime() / 1000 : null);
  const setRow = (s) => {
    const visible = h("input", { type: "checkbox", checked: s.visible, ariaLabel: "Published: " + s.title });
    const opens = h("input", { type: "datetime-local", value: toLocal(s.opens), ariaLabel: "Opens: " + s.title });
    const closes = h("input", { type: "datetime-local", value: toLocal(s.closes), ariaLabel: "Closes: " + s.title });
    const note = h("span", { className: "muted", role: "status" });
    const save = h("button", {
      onclick: async () => {
        note.textContent = "";
        try {
          await api("/admin/sets/" + s.id, { method: "PUT", body: { visible: visible.checked, opens: fromLocal(opens.value), closes: fromLocal(closes.value) } });
          note.textContent = " Saved";
        } catch (err) { note.textContent = " " + err.message; }
      },
    }, "Save");
    return [s.title, visible, opens, closes, h("span", {}, save, note)];
  };
  const reset = (r) => h("button", {
    onclick: async (e) => {
      if (!confirm(`Reset the password of ${r.name} (${r.student_id})? The old one stops working.`)) return;
      try {
        const { password } = await api(`/admin/users/${encodeURIComponent(r.student_id)}/reset-password`, { method: "POST" });
        e.target.replaceWith(h("code", {}, password));
      } catch (err) { alert(err.message); }
    },
  }, "Reset password");
  show("Manage course", h("h1", {}, "Manage course"),
    h("section", { className: "card" }, h("h2", {}, "Problem sets"),
      h("p", { className: "muted" }, "Students see a set only when it is published and its opening time has passed. Leave a time empty for no limit."),
      table(["Set", "Published", "Opens", "Closes", ""], sets.map(setRow))),
    h("section", { className: "card" }, h("div", { className: "row" }, h("h2", { style: "margin:0" }, "Gradebook"),
      h("button", {
        onclick: async () => {
          const url = URL.createObjectURL(await api("/admin/gradebook.csv", { raw: true }));
          h("a", { href: url, download: "gradebook.csv" }).click();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
        },
      }, "Download CSV")),
      book.rows.length ? table(["Student ID", "Name", ...book.columns, ""], book.rows.map((r) => [
        r.student_id, r.name, ...r.scores.map((v) => v ?? "–"), reset(r)])) : h("p", { className: "muted" }, "No students have registered yet.")),
    h("section", { className: "card" }, h("h2", {}, "Latest submissions"),
      subs.length ? table(["#", "Sent", "Student", "Problem", "Result"], subs.map((s) => [
        h("a", { href: "#/s/" + s.id }, String(s.id)), when(s.created), `${s.name} (${s.student_id})`, `${s.set_id}/${s.task}`, status(s)]))
        : h("p", { className: "muted" }, "Nothing submitted yet.")));
}

// ---------- routing ----------

async function route() {
  const id = ++view;
  python.stop();
  if (token && !user) {
    try { user = await api("/me"); } catch (err) {
      if (token) { header(); show("Offline", h("div", { className: "card" }, h("p", {}, err.message), h("button", { onclick: route }, "Try again"))); return; }
      return; // the token was rejected and api() already restarted routing
    }
    if (id !== view) return;
  }
  header();
  const [page, a, b] = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  if (page === "editor") { editorPage(); window.scrollTo(0, 0); return; }
  if (!user) { loginPage(); return; }
  try {
    if (page === "p" && a && b) await problemPage(id, a, b);
    else if (page === "s" && a) await submissionPage(id, a);
    else if (page === "teacher" && user.is_admin) await teacherPage(id);
    else await homePage(id);
    if (id === view) { window.scrollTo(0, 0); }
  } catch (err) {
    if (id === view && user) show("Problem", h("div", { className: "card" }, h("p", {}, err.message), h("button", { onclick: route }, "Try again")));
  }
}

window.addEventListener("hashchange", route);
route();
if (!token) api("/health").catch(() => {});
