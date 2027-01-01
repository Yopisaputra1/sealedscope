const caps = [0, 100, 500, 2000, 10000]; // same caps as the real vault — one set of numbers everywhere
const fmtNum = n => Number(n).toLocaleString("en-US");
const capsFmt = caps.map(fmtNum).join(" / ");
const $ = id => document.getElementById(id);
const stepLabels = [
  "Project Owner funds the vault, amount hidden",
  "Hunter sends sealed report",
  "Triager approves, cannot see ask",
  "Hunter gets paid once",
];
let step = 0;
let askSnapshot = null;   // locked at Submit, like the sealed on-chain ask
let severitySnapshot = null;
let tierSnapshot = null;  // locked at Approve, like the sealed on-chain tier
let fundSnapshot = null;  // locked at Fund, Owner-only number
let grantSnapshot = false; // Auditor disclosed before approval; permanent after
let rejected = false;     // Triager reject() — separate from approve tier 0
let role = "researcher";
const SIM = window.SealedScopeSimulator;

// Demo login + local report chat. No wallet, no password, nothing leaves the browser.
const roleNames = {
  program: "Project Owner",
  triager: "Triager",
  researcher: "Hunter",
};
let currentRole = "researcher"; // who is "logged in" in the demo
const CHAT_KEY = "sealedscope-demo-chat";
const seedChat = [
  { role: "researcher", text: "Hi, I submitted a sealed report. My ask stays encrypted — happy to add proof details here." },
  { role: "triager", text: "Thanks, reviewing now. I can see the report hash and status, not your ask amount." },
];
let chatMessages = seedChat.slice();
try {
  const saved = JSON.parse(localStorage.getItem(CHAT_KEY) || "null");
  if (Array.isArray(saved) && saved.length) chatMessages = saved;
} catch (e) { /* storage unavailable: keep in-memory state */ }

function saveChat() {
  try { localStorage.setItem(CHAT_KEY, JSON.stringify(chatMessages)); } catch (e) {}
}

function renderChat() {
  const thread = $("chatThread");
  thread.textContent = "";
  chatMessages.forEach(m => {
    const div = document.createElement("div");
    div.className = "msg " + m.role + (m.role === currentRole ? " mine" : "");
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = roleNames[m.role] || m.role;
    div.appendChild(who);
    div.appendChild(document.createTextNode(m.text));
    thread.appendChild(div);
  });
  thread.scrollTop = thread.scrollHeight;
  $("chatAs").textContent = roleNames[currentRole];
}

function renderDashboard() {
  const askNow = askSnapshot ?? +$("ask").value;
  const status = ["Not started", "Funded", "Submitted", "Approved", "Claimed"][step];
  const panels = {
    program: `<h3>Project Owner dashboard</h3>
      You fund the vault. Cap policy was fixed at deploy — there is no setter.
      <ul><li>Report status: <b>${status}</b></li>
      <li>Cap policy: public (${capsFmt})</li>
      <li>Hunter ask: <b>••• hidden</b> — never shown to you</li>
      <li>Next: fund the vault (step 1), then watch status only</li></ul>`,
    triager: `<h3>Triager dashboard</h3>
      You review the report and pick the tier — blind.
      <ul><li>Report status: <b>${status}</b></li>
      <li>Report text &amp; chat: readable in the thread; on-chain severity stays sealed from you</li>
      <li>Hunter ask: <b>••• hidden</b> — you cannot see it, before or after approving</li>
      <li>Next: approve a tier (step 3) without seeing the ask</li></ul>`,
    researcher: `<h3>Hunter dashboard</h3>
      You submit the sealed report and claim once.
      <ul><li>Report status: <b>${status}</b></li>
      <li>Your ask: <b>${fmtNum(askNow)}</b> — only you see this number</li>
      <li>Payout = min(ask, cap), revealed to you at claim</li>
      <li>Next: submit (step 2), then claim (step 4)</li></ul>`,
  };
  $("dashboard").innerHTML = panels[currentRole];
  document.querySelectorAll(".login-role[data-login]").forEach(x => {
    const on = x.dataset.login === currentRole;
    x.classList.toggle("on", on);
    x.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

function render() {
  $("askVal").textContent = fmtNum($("ask").value);
  $("fundVal").textContent = fmtNum($("fund").value);
  // Each control belongs to exactly one role; other roles never see it.
  $("fundControl").hidden = role !== "program";
  $("askControl").hidden = role !== "researcher";
  $("tierControl").hidden = role !== "triager";
  $("fund").disabled = step >= 1;
  // Auditor is disclosed by the Project Owner before approval; the ACL
  // grant is permanent once approval happens, so the toggle locks then.
  $("auditorGrant").disabled = step >= 3 || rejected;
  $("ask").disabled = step >= 2 || rejected;
  $("severity").disabled = step >= 2 || rejected;
  $("tier").disabled = step >= 3 || rejected;
  const btns = [$("b1"), $("b2"), $("b3"), $("b4")];
  btns.forEach((b, i) => {
    const mine = SIM.canAct(role, step, rejected) && i === step;
    b.disabled = !mine;
    b.className = i < step || (rejected && i === 2) ? "done" : mine ? "next" : "";
    if (mine) b.setAttribute("aria-current", "step");
    else b.removeAttribute("aria-current");
    b.querySelector("small").textContent =
      rejected && i === 2 ? "✕ Rejected by Triager" :
      i < step ? "✓ Done" :
      i === step ? (mine ? "Your move — " + stepLabels[i]
                          : "Waiting for " + SIM.ROLE_NAMES[SIM.ACTORS[i]] + " — switch View as") :
      stepLabels[i];
  });
  $("bReject").hidden = !SIM.canReject(role, step, rejected);
  const status = rejected ? "Rejected"
    : ["Not started", "Funded", "Submitted", "Approved", "Claimed"][step];
  $("stStatus").textContent = status;
  const vis = SIM.visibility(role, step, grantSnapshot, rejected);
  const hidden = '<span class="blur" aria-hidden="true">•••</span> sealed from you';
  const sevNames = ["", "Low", "Medium", "High", "Critical"];
  $("stFund").innerHTML = step < 1 ? "—" : vis.fund ? fmtNum(fundSnapshot) : hidden;
  $("stAsk").innerHTML = step < 2 ? "—" : vis.ask ? fmtNum(askSnapshot) : hidden;
  $("stSeverity").innerHTML = step < 2 ? "—" : vis.severity ? sevNames[severitySnapshot] : hidden;
  $("stCap").innerHTML = step < 3 || rejected ? "—" : vis.cap ? fmtNum(caps[tierSnapshot]) : hidden;
  const amt = step >= 3 && !rejected
    ? SIM.amounts(askSnapshot, tierSnapshot, fundSnapshot) : null;
  $("stEntitlement").innerHTML = !amt ? "—" : vis.entitlement ? fmtNum(amt.entitlement) : hidden;
  $("payoutBox").hidden = !(amt && vis.receipt);
  if (amt && vis.receipt) {
    $("payoutVal").textContent = fmtNum(amt.receipt) + " received";
    $("payoutHint").textContent = role === "auditor"
      ? "Auditor receipt (granted): actual transferred amount. Ask, severity and tier stay sealed."
      : "Receipt = min(ask, cap, vault funding). Only you" +
        (grantSnapshot ? " and the disclosed Auditor" : "") + " can read it.";
  }
  document.querySelectorAll("#timeline li").forEach(li => {
    const t = +li.dataset.t;
    li.className = t <= step ? "done" : t === step + 1 && !rejected ? "now" : "";
    if (t === 3) li.textContent = rejected ? "Rejected" : "Approved";
    if (t === 4) li.textContent = "Claimed";
  });
  $("simNext").textContent = rejected
    ? "Report rejected by the Triager. No claim exists — start again to replay."
    : step >= 4 ? "Done. Switch View as to check what each role can and cannot read."
    : SIM.canAct(role, step, rejected)
      ? "Your move as " + SIM.ROLE_NAMES[role] + "."
      : "Next actor: " + SIM.ROLE_NAMES[SIM.ACTORS[step]] +
        ". As " + SIM.ROLE_NAMES[role] + " you cannot do this step — switch View as.";
  const jobs = {
    program: `<h3>Project Owner — your job</h3><ul>
      <li><b>Can:</b> fund the vault (step 1), disclose an Auditor before approval.</li>
      <li><b>Cannot:</b> submit, approve, reject or claim.</li>
      <li><b>Sees:</b> own funding, public cap policy (${capsFmt}), status.</li>
      <li><b>Never sees:</b> ask, severity, approved tier, entitlement, receipt.</li></ul>`,
    researcher: `<h3>Hunter — your job</h3><ul>
      <li><b>Can:</b> set sealed severity + ask, submit (step 2), claim once (step 4).</li>
      <li><b>Cannot:</b> fund the vault or approve your own report.</li>
      <li><b>Sees:</b> own ask/severity, entitlement after approval, receipt after claim.</li>
      <li><b>Never sees:</b> approved tier/cap or the vault funding amount.</li></ul>`,
    triager: `<h3>Triager — your job</h3><ul>
      <li><b>Can:</b> approve a tier blind or reject with a reason (step 3).</li>
      <li><b>Cannot:</b> fund, submit or claim.</li>
      <li><b>Sees:</b> report text/chat, status, and the tier/cap you chose.</li>
      <li><b>Never sees:</b> ask, severity, funding, entitlement or receipt.</li></ul>`,
    auditor: `<h3>Auditor — your job</h3><ul>
      <li><b>Can:</b> read entitlement/receipt only, and only if the Project Owner disclosed you before approval.</li>
      <li><b>Cannot:</b> fund, submit, approve, reject or claim — no lifecycle action at all.</li>
      <li><b>Sees:</b> public metadata and status${grantSnapshot && step >= 3 && !rejected ? ", plus the granted entitlement/receipt" : ""}.</li>
      <li><b>Never sees:</b> ask, severity, tier/cap or funding.</li></ul>`,
  };
  $("roleJob").innerHTML = jobs[role];
  const views = {
    program: `As <b>Project Owner</b> you see your funding and status. The ask, tier and payout stay sealed from you — you cannot lowball what you cannot read.`,
    researcher: step >= 4 && !rejected
      ? `As <b>Hunter</b> you read your receipt. The approved tier and funding stay sealed from you.`
      : `As <b>Hunter</b> only you know your severity and ask. They stay sealed from Triager, Owner and public.`,
    triager: `As <b>Triager</b> you judge impact and proof and pick the tier. You <b>cannot</b> see the ask — so you cannot shade the tier against it.`,
    auditor: grantSnapshot
      ? `As <b>Auditor</b> (disclosed by the Project Owner) you may decrypt entitlement/receipt only. Ask, severity and tier stay sealed.`
      : `As <b>Auditor</b> without disclosure you see public metadata only — no entitlement, no receipt.`,
  };
  $("sees").innerHTML = views[role];
  // Sealed-ask visual: Hunter sees own ask vs caps; every other role
  // gets a sealed placeholder with no ask number or ask-sized bar.
  if (window.SealedScopeUx) window.SealedScopeUx.renderSealedVisual(
    $("sealedVisual"), role,
    role === "researcher" ? (askSnapshot ?? +$("ask").value) : null, caps);
  renderDashboard();
  renderChat();
}
document.querySelectorAll(".role").forEach(b => {
  b.onclick = () => {
    role = b.dataset.role;
    if (roleNames[role]) currentRole = role;
    document.querySelectorAll(".role").forEach(x => {
      x.classList.toggle("on", x === b);
      x.setAttribute("aria-pressed", x === b ? "true" : "false");
    });
    render();
  };
});
document.querySelectorAll(".login-role[data-login]").forEach(b => {
  b.onclick = () => {
    currentRole = b.dataset.login;
    role = currentRole; // keep the simulator "view as" in sync
    document.querySelectorAll(".role").forEach(x => {
      const on = x.dataset.role === role;
      x.classList.toggle("on", on);
      x.setAttribute("aria-pressed", on ? "true" : "false");
    });
    render();
  };
});

function sendChat() {
  const text = $("chatInput").value.trim();
  if (!text) return;
  chatMessages.push({ role: currentRole, text });
  saveChat();
  $("chatInput").value = "";
  renderChat();
}
$("chatSend").onclick = sendChat;
$("chatInput").addEventListener("keydown", e => {
  if (e.key === "Enter") { e.preventDefault(); sendChat(); }
});
$("chatClear").onclick = () => {
  chatMessages = seedChat.slice();
  saveChat();
  renderChat();
};

$("ask").oninput = render;
$("fund").oninput = render;
$("severity").onchange = render;
$("tier").onchange = render;
$("auditorGrant").onchange = () => {
  if (role !== "program" || step >= 3 || rejected) { $("auditorGrant").checked = grantSnapshot; return; }
  grantSnapshot = $("auditorGrant").checked;
  render();
};
[$("b1"), $("b2"), $("b3"), $("b4")].forEach((b, i) => {
  b.onclick = () => {
    // Actor guard, not just order: the wrong role can never advance a step.
    if (i !== step || !SIM.canAct(role, step, rejected)) return;
    if (i === 0) fundSnapshot = +$("fund").value;
    if (i === 1) { askSnapshot = +$("ask").value; severitySnapshot = +$("severity").value; }
    if (i === 2) tierSnapshot = +$("tier").value;
    step++;
    render();
  };
});
$("bReject").onclick = () => {
  if (!SIM.canReject(role, step, rejected)) return;
  rejected = true;
  render();
};
function resetSimulator() {
  step = 0;
  askSnapshot = null; severitySnapshot = null; tierSnapshot = null;
  fundSnapshot = null; grantSnapshot = false; rejected = false;
  $("fund").value = 500; $("ask").value = 400;
  $("severity").value = 2; $("tier").value = 2;
  $("auditorGrant").checked = false;
  render();
}
$("reset").onclick = resetSimulator;
// Logout must not leave a played simulator (ask/payout) in the DOM.
window.SealedScopeSimulatorReset = resetSimulator;
render();

// Live, read-only proof from BSC testnet.
const RPC = "https://bsc-testnet-dataseed.bnbchain.org";
const VAULT = "0xe95eb427c9c3106177d86ab22858d791617e2c06";
const pad = n => BigInt(n).toString(16).padStart(64, "0");
const word = (h, i) => h.slice(2 + i * 64, 2 + (i + 1) * 64);
const asInt = (h, i) => BigInt("0x" + word(h, i));

async function call(data) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const r = await fetch(RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "eth_call",
        params: [{ to: VAULT, data }, "latest"],
      }),
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error("RPC HTTP " + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error.message || "RPC error");
    if (!j.result || j.result === "0x") throw new Error("empty RPC result");
    return j.result;
  } finally {
    clearTimeout(timer);
  }
}

async function loadProof() {
  $("retryProof").hidden = true;
  $("status").textContent = "Loading…";
  ["next", "reportStatus", "caps"].forEach(id => { $(id).textContent = "loading…"; });
  try {
    const [next, report, ...capWords] = await Promise.all([
      call("0x6e79bbf6"),                 // nextReportId()
      call("0x4e7f9b19" + pad(0)),        // getReport(0)
      ...caps.map((_, i) => call("0xb4a38335" + pad(i))), // capByTier(i)
    ]);
    $("next").textContent = asInt(next, 0).toString();
    const s = Number(asInt(report, 7));
    $("reportStatus").textContent =
      ["None", "Submitted", "Approved", "Claimed", "Rejected"][s] || String(s);
    $("caps").textContent = capWords
      .map(h => fmtNum(Number(asInt(h, 0)) / 1e6))
      .join(" / ");
    $("status").textContent = "Live, read-only.";
  } catch (e) {
    $("next").textContent = "unavailable";
    $("reportStatus").textContent = "unavailable";
    // Constructor caps are fixed on-chain; label them as such, not as a live read.
    $("caps").textContent = capsFmt + " (fixed at deploy; live read failed)";
    $("status").textContent =
      "Could not read the chain right now (" +
      (e.name === "AbortError" ? "timed out" : e.message) +
      "). The simulator unlocks after sign-in.";
    $("retryProof").hidden = false;
  }
}
$("retryProof").onclick = loadProof;
// Proof section lives on How it works: only spend RPC calls there.
if (/^#\/(how|auditor)/.test(location.hash || "")) loadProof();
window.addEventListener("hashchange", () => {
  if (/^#\/how/.test(location.hash || "") && $("status").textContent === "Loading…") loadProof();
});

// Cleanup pass helpers (presentation only): scope template for Owners,
// "/" focuses the visible search box (triage keyboard shortcut).
(function () {
  var tpl = document.getElementById("sbScopeTemplate");
  if (tpl) tpl.onclick = function () {
    var scope = document.getElementById("sbProjScope");
    var out = document.getElementById("sbProjOutScope");
    if (scope && !scope.value.trim()) scope.value =
      "In scope: [contracts / URLs / functions]. Test only these, on testnet/dummy data. " +
      "Proof must be reproducible. Never touch real funds or other users' data.";
    if (out && !out.value.trim()) out.value =
      "Third-party services, social engineering, DoS, already-known issues.";
    if (scope) scope.focus();
  };
  document.addEventListener("keydown", function (e) {
    if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
    var t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    var box = ["sbReportSearch", "sbProjectSearch", "sbLeaderboardSearch"]
      .map(function (id) { return document.getElementById(id); })
      .filter(function (el) { return el && el.offsetParent !== null; })[0];
    if (box) { e.preventDefault(); box.focus(); }
  });
})();
