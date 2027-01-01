// Audit: every function/block sits on its own page
// (node test/function-placement.test.js)
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const P = require("../frontend/pages.js");
const html = fs.readFileSync(path.join(__dirname, "../frontend/index.html"), "utf8");
const js = fs.readdirSync(path.join(__dirname, "../frontend"))
  .filter(f => f.endsWith(".js"))
  .map(f => fs.readFileSync(path.join(__dirname, "../frontend", f), "utf8")).join("\n");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// IDs unique; every JS $()/getElementById ref exists; every button wired.
const privacyHtml = fs.readFileSync(path.join(__dirname, "../frontend/privacy.html"), "utf8");
const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
const allIds = ids.concat([...privacyHtml.matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
ok(new Set(ids).size === ids.length, "no duplicate ids");
const refs = new Set([...js.matchAll(/\$\("([^"]+)"\)/g)].map(m => m[1])
  .concat([...js.matchAll(/getElementById\("([^"]+)"\)/g)].map(m => m[1])));
ok([...refs].every(r => allIds.includes(r)), "all JS id refs exist in HTML");
const buttons = [...html.matchAll(/<button[^>]* id="([^"]+)"/g)].map(m => m[1]);
ok(buttons.every(b => refs.has(b) || js.includes('"' + b + '"')), "every button is wired in JS");

// Page ownership: explanation Home, feed Projects, FAQ How, auth Login.
ok(P.BLOCK_PAGES["home-summary"].join() === "home", "home explanation only on Home");
ok(P.BLOCK_PAGES["project-directory"].join() === "projects", "project feed only on Projects");
ok(P.BLOCK_PAGES["how-page"].join() === "how", "FAQ/how only on How it works");
ok(P.BLOCK_PAGES["real-app"].join() === "login,signup,verify,program,admin,researcher", "real app on login/signup + role pages, never Projects/Home");
ok(P.BLOCK_PAGES["auditor-panel"].join() === "auditor", "auditor panel only on Auditor");
ok(P.BLOCK_PAGES["profile-page"].join() === "profile,settings", "profile/settings only on their own page");
ok(!P.BLOCK_PAGES["wallet-card"] && !html.includes('id="wallet-card"'), "no wallet card at page bottom");

// Role sub-panels stay with their role.
ok(!P.SUB_PAGES.sbNewReport, "submit form not gated to Hunter page (moved to project detail)");
ok(P.SUB_PAGES.sbProgramProjects.join() === "program", "my projects is Project-Owner-only");
ok(P.SUB_PAGES.sbProgramAdmins.join() === "program", "triager approval is Project-Owner-only");
ok(P.SUB_PAGES.sbStaffTools.join() === "admin", "triage tools are Triager-only");
ok(P.SUB_PAGES.sbDispute.join() === "researcher", "dispute is Hunter-only");

// Sign-in lives in header + login page only — never inside Projects/Home.
ok(html.includes('id="sbDashSignIn" href="#/login"'), "header sign-in present");
const projectsBlock = html.slice(html.indexOf('id="project-directory"'), html.indexOf('id="real-app"'));
ok(!/sbSignIn|sbSignUp|sbResend|Pick your role/.test(projectsBlock), "no sign-in controls inside Projects");
const homeBlock = html.slice(html.indexOf('id="home-summary"'), html.indexOf('id="how-page"'));
ok(!/id="sb(SignIn|SignUp|Resend|Email|Password)"/.test(homeBlock), "no sign-in form on Home");
ok((html.match(/id="sbResend"/g) || []).length === 1, "exactly one resend button (login page)");
ok(html.indexOf('id="sbResend"') > html.indexOf('id="sbVerifyForm"') &&
   html.indexOf('id="sbResend"') < html.indexOf('id="sbApp"'), "resend inside verify page form");

// Pre-login nav: Home/Projects/How visible, role+auditor hidden in HTML.
for (const page of ["home", "projects", "how"])
  ok(new RegExp(`data-nav-page="${page}">`).test(html), page + " nav visible pre-login");
for (const page of ["program", "admin", "researcher", "auditor"])
  ok(new RegExp(`data-nav-page="${page}" hidden>`).test(html), page + " nav hidden pre-login");

// QC audit fixes: picker scope, queue filter, onchain owner, how content.
const appJs = fs.readFileSync(path.join(__dirname, "../frontend/app.js"), "utf8");
ok(!appJs.includes('querySelectorAll(".login-role")'), "demo picker never touches real role picker");
ok(appJs.includes('.login-role[data-login]'), "demo picker scoped to data-login");
ok(P.SUB_PAGES.sbOnchain.join() === "admin,researcher", "on-chain approve/claim panel not on Project Owner");
ok(P.BLOCK_PAGES["workflow"].join() === "how" && P.BLOCK_PAGES["proof-section"].join() === "how",
   "workflow/proof explanation on How it works, readable pre-login");
ok(!html.includes('id="sbHeaderSignOut"'), "no duplicate header sign out button");
ok(html.indexOf('id="walletTopbar"') < html.indexOf('id="sbNotifBell"') &&
   html.indexOf('id="walletConnect">Connect wallet') < html.indexOf('class="page-nav"'),
   "Connect wallet in top bar before bell/avatar");
ok(html.includes("Sign in with wallet") && html.includes("Save wallet address"),
   "wallet buttons labelled by actual function");


// Auditor is its own wallet-only page, never on Hunter (Yopi 2027-01-01).
ok(P.BLOCK_PAGES["simulator"].join() === "how", "simulator (View as Auditor) on How it works, not Hunter");
ok(P.resolvePage("auditor") === "auditor", "auditor page needs no account login");
const pagesJs = fs.readFileSync(path.join(__dirname, "../frontend/pages.js"), "utf8");
ok(pagesJs.includes('page === "auditor"'), "auditor nav only on Auditor page itself");
ok(!/navPage === "auditor"\s*\? !\(auth\.demo \|\| \(auth\.known/.test(pagesJs), "auditor nav not shown to every signed-in role");
ok(!html.includes('href="#/auditor">check a receipt'), "no auditor entry from login page");
ok(html.includes('href="#/auditor">Open the Auditor page'), "auditor entry from How it works");
const css = fs.readFileSync(path.join(__dirname, "../frontend/styles.css"), "utf8");
ok(css.includes(':not([data-route="how"]) #simulator'), "pre-paint gate: simulator only on How");

// Submit lives on the project detail page, not Hunter (Yopi 2027-01-01).
ok(html.indexOf('id="sbNewReport"') > html.indexOf('id="project-directory"') &&
   html.indexOf('id="sbNewReport"') < html.indexOf('id="real-app"'),
   "submit form parked inside Projects, outside Hunter app");
ok(html.includes('id="sbHunterSubmitHint"'), "Hunter page points to Projects to submit");
const sbJs = fs.readFileSync(path.join(__dirname, "../frontend/supabase-app.js"), "utf8");
ok(sbJs.includes("sel.disabled=true"), "project preset locked in detail submit form");
ok(sbJs.includes("parkHome.appendChild(parkForm)"), "form parked before detail wipe");
ok(!sbJs.includes('location.hash="#/researcher"; say("Project selected'), "detail submit no longer bounces to Hunter");

// Sign in / Create account separate pages+forms; forgot under password.
const signInBlock = html.slice(html.indexOf('id="sbSignInForm"'), html.indexOf('id="sbSignUpForm"'));
const signUpBlock = html.slice(html.indexOf('id="sbSignUpForm"'), html.indexOf('id="sbApp"'));
ok(signInBlock.includes('id="sbEmail"') && signInBlock.includes('id="sbPassword"') &&
   !signInBlock.includes("sbUpName") && !signInBlock.includes("data-requested-role"),
   "sign-in form: email+password only, no name/role picker");
ok(signInBlock.indexOf('id="sbPassword"') < signInBlock.indexOf('id="sbForgot"') &&
   signInBlock.indexOf('id="sbForgot"') < signInBlock.indexOf('id="sbSignIn"'),
   "forgot password directly under password, above sign-in button");
ok(signInBlock.includes('<p class="hint"><a href="#/login" id="sbForgot">Forgot password?</a></p>') &&
   !/<button[^>]*id="sbForgot"/.test(signInBlock),
   "forgot password is a text link like New here, not a button");
ok(sbJs.includes("event.preventDefault()") && sbJs.includes('forgotBtn.getAttribute("aria-disabled")'),
   "forgot link resets password in place without navigating or double-sending");
ok(signInBlock.includes('id="sbSignIn">Login with email</button>'),
   "email login button label is Login with email");
ok(signInBlock.includes('href="#/signup">Create account'), "sign-in links to create account page");
ok(signInBlock.indexOf('New here?') < signInBlock.indexOf('id="sbGoogle"'),
   "New here / Create account sits above Google");
ok(signUpBlock.includes('id="sbUpName"') && signUpBlock.includes('id="sbUpEmail"') &&
   signUpBlock.includes('id="sbUpPassword"') && signUpBlock.includes('id="sbSignUp">Create account'),
   "create account form: name+email+password+button");
ok(signUpBlock.includes("data-requested-role") && signUpBlock.includes('href="#/login">Sign in'),
   "role picker on signup, links back to sign in");
ok(!signUpBlock.includes('id="sbForgot"') && !signUpBlock.includes('id="sbGoogle"'),
   "no forgot/social inside create account form");
const authBlock = html.slice(html.indexOf('id="sbAuthForm"'), html.indexOf('id="sbApp"'));
ok(!authBlock.includes("#/auditor") && !authBlock.includes("Auditor?"),
   "no Auditor entry inside sign-in/create/verify forms");
ok(html.includes('Open the Auditor page'), "Auditor still reachable from Home/How, not sign-in");
ok(P.PAGES.signup && P.resolvePage("signup") === "signup", "signup own route");
ok(css.includes(':not([data-route="signup"])'), "pre-paint gate knows signup route");
const verifyBlock = html.slice(html.indexOf('id="sbVerifyForm"'), html.indexOf('id="sbApp"'));
ok(verifyBlock.includes('id="sbVerifyEmail"') && verifyBlock.includes('href="#/login">Sign in'),
   "verify page: email + sign-in link");
ok(verifyBlock.indexOf('id="sbVerifyEmail"') < verifyBlock.indexOf('id="sbResend"') &&
   verifyBlock.indexOf('Already verified?') < verifyBlock.indexOf('id="sbResend"'),
   "resend button at the bottom of verify page");
ok(!signInBlock.includes('id="sbResend"') && signInBlock.includes('href="#/verify">Verify your email'),
   "sign-in links to verify page instead of hosting resend");
ok(signUpBlock.includes('id="sbSignUpStatus"') && signInBlock.includes('id="sbSignInStatus"'),
   "inline auth status under both primary buttons (click never looks silent)");
ok(sbJs.includes('sayAuth(mode, up ? "Creating account…"') &&
   sbJs.includes("Create account failed: ") && sbJs.includes("scrollIntoView"),
   "create click gives immediate visible feedback, thrown errors shown");
ok(sbJs.includes('location.hash = "#/verify"') && sbJs.includes("No confirmation email has been sent yet"),
   "blocked create lands on Verify with honest paused state, no fake sent email");
ok(sbJs.includes('error.code === "user_already_exists"') &&
   sbJs.includes("data.user.identities.length === 0") &&
   sbJs.includes("That email already has an account"),
   "registered email detected via error + empty identities, routed to sign in");
ok(html.includes('id="sbVerifyIntro">Check spam if it is missing') &&
   !html.includes('id="sbVerifyIntro">We sent'),
   "verify page default copy never claims an email was sent");
ok(sbJs.includes('paintVerify("sent")') && sbJs.includes('paintVerify("neutral")') &&
   sbJs.includes('gate.state === "unknown" ? "unknown" : "paused"'),
   "verify intro/note reset per entry path, unknown vs paused distinguished");
ok(sbJs.includes("if (authBusy) return;") && sbJs.includes("Forgot password failed: ") &&
   sbJs.includes("Resend failed: "),
   "double-click guarded before gate await; forgot/resend throws shown");
ok(P.PAGES.verify && P.resolvePage("verify") === "verify", "verify own route");
ok(P.BLOCK_PAGES["leaderboard-page"].join() === "leaderboard", "leaderboard own page");
ok(html.indexOf('id="sbLeaderboard"') > html.indexOf('id="leaderboard-page"') &&
   html.indexOf('id="sbLeaderboard"') < html.indexOf('id="how-page"'), "leaderboard block outside Home");
ok(html.includes('data-nav-page="leaderboard">Leaderboard</a>'), "leaderboard nav public");


// Notification bell logo in the top bar, signed-in only (Yopi 2027-01-01).
const topbarBlock = html.slice(html.indexOf('class="topbar"'), html.indexOf('class="page-nav"'));
ok(topbarBlock.includes('id="sbNotifBell" hidden') && topbarBlock.includes('class="notif-bell"') &&
   topbarBlock.includes('id="sbNotifCount" hidden'),
   "notification bell + unread count in top bar, hidden before login");
ok(sbJs.includes('notifBell.hidden = !loggedIn') && sbJs.includes('paintNotifBell(unread)') &&
   sbJs.includes('paintNotifBell(0)'),
   "bell appears after login, count syncs, logout/error resets it");
ok(sbJs.includes('notifBellBtn.onclick') &&
   sbJs.includes('location.hash = "#/notifications"'),
   "bell opens the notifications own page");
ok(P.PAGES.notifications && P.BLOCK_PAGES["notifications-page"].join() === "notifications",
   "notifications own route + block");
ok(!html.includes('id="sbNotifications"') &&
   html.indexOf('id="sbNotifList"') > html.indexOf('id="notifications-page"') &&
   html.indexOf('id="notifications-page"') > html.indexOf('id="sbApp"'),
   "no notifications panel inside role app; list lives on notifications page");
P.setAuth(null);
ok(P.resolvePage("notifications") === "login", "notifications login-only signed out");
P.setAuth("program");
ok(P.resolvePage("notifications") === "notifications", "notifications opens signed in (Owner)");
P.setAuth(null);
ok(sbJs.includes('count: "exact", head: true') && css.includes('.notif-bell') &&
   css.includes('#sbDashRole{display:none}'),
   "exact unread count; bell styled and mobile top bar does not overflow");


// Avatar profile menu in top bar; Sign out lives inside it.
ok(topbarBlock.includes('id="sbProfileMenuWrap" hidden') &&
   topbarBlock.includes('id="sbAvatarBtn"') &&
   topbarBlock.includes('id="sbAvatarInitials"') &&
   topbarBlock.includes('id="sbProfileMenu" role="menu" hidden'),
   "avatar profile menu in top bar, hidden before login");
ok(topbarBlock.includes('id="sbProfileMenuPage"') &&
   topbarBlock.includes('id="sbProfileMenuEdit"') &&
   topbarBlock.includes('id="sbProfileMenuSignOut">Sign out'),
   "profile menu has page, edit profile and Sign out");
ok(sbJs.includes('paintProfileMenu()') && sbJs.includes('wrap.hidden = !me') &&
   sbJs.includes('menuOutBtn.onclick') && sbJs.includes('closeProfileMenu(); doSignOut();'),
   "avatar paints after login, clears on logout, menu Sign out signs out");
ok(sbJs.includes('document.addEventListener("click", closeProfileMenu)') &&
   sbJs.includes('event.key === "Escape"') &&
   sbJs.includes('aria-expanded'),
   "profile menu closes outside/Esc with aria state");
ok(css.includes('.profile-avatar') && css.includes('.profile-menu{position:absolute'),
   "avatar + dropdown menu styled in top bar");

// UX/copy audit 2027-01-01: one Sign out (avatar menu), social meta,
// assignment-scoped matrix, points-only reputation, no-withdraw warning.
ok(!html.includes('id="sbSignOut"') && !sbJs.includes('$("sbSignOut")'),
   "no duplicate in-app Sign out; avatar menu only");
ok((html.match(/>Sign out</g) || []).length === 1, "exactly one Sign out control");
ok(html.includes('property="og:title"') && html.includes('property="og:description"') &&
   html.includes('property="og:url" content="https://yopisaputra1.github.io/sealedscope/"') &&
   html.includes('name="twitter:card"') && html.includes('name="twitter:title"'),
   "OG/Twitter meta present");
ok(html.includes("Only reports in projects assigned to them") &&
   !html.includes("<td>All reports, for triage</td>"),
   "matrix Triager assignment-scoped");
ok(html.includes("reputation is points-only") &&
   html.includes("never ask or claim amounts"),
   "matrix reputation points-only");
ok(html.includes("Before you fund:</b> new vaults can be paused") &&
   html.includes("Legacy vaults have no pause/refund"),
   "Owner warned about pause/refund windows + legacy lock before funding");
// Owner page must look different: tools panel first, unfolded Triagers.
ok(P.SUB_PAGES.sbOwnerTools.join() === "program", "owner tools panel is Project-Owner-only");
ok(P.ORDER.program.sbOwnerTools === 0 && P.ORDER.program.sbDashboard > P.ORDER.program.sbProgramProjects,
   "owner tools first, generic dashboard below owner panels");
ok(html.includes('id="sbOwnerTools"') && html.indexOf('id="sbOwnerTools"') < html.indexOf('id="sbDashboard"'),
   "owner tools panel above dashboard in DOM");
ok(/<details class="fold" id="sbProgramAdmins" open hidden>/.test(html), "triager approval unfolded by default");
ok(html.includes("Approve / revoke Triagers") && html.includes("Deploy &amp; fund vault"), "owner tool labels explicit");

// Dashboard copy is role-specific: Submission history is Hunter-only;
// Owner sees incoming reports, Triager their queue (Yopi 2027-01-01).
ok(!html.includes('id="sbDashHistory"') && !sbJs.includes("sbDashHistory"),
   "dashboard history duplicate of reports list removed");
ok(sbJs.includes('title: "My dashboard"') &&
   sbJs.includes('title: "Incoming reports"') &&
   sbJs.includes('title: "Triage queue"'),
   "dashboard titles per role: Hunter, Owner incoming, Triager queue");
ok(sbJs.includes("DASH_COPY[me.role]"), "dashboard copy picked by signed-in role");
ok(html.includes('id="sbQueueFilterLabel" hidden') &&
   sbJs.includes('$("sbQueueFilterLabel")'),
   "triage queue label hidden with its filter for non-Triagers");
ok(!P.BLOCK_PAGES["real-app"].includes("auditor"),
   "Auditor never sees the account dashboard");


// Signed-in nav (Yopi 2027-01-01): public nav gone; Hunter keeps
// Projects+Leaderboard; profile own page via avatar menu.
ok(pagesJs.includes('auth.role === "researcher"') &&
   pagesJs.includes('navPage === "projects" || navPage === "leaderboard"'),
   "signed-in nav: Hunter Projects+Leaderboard, Owner/Triager role only");
P.setAuth(null);
ok(P.resolvePage("profile") === "login", "profile login-only signed out");
ok(P.resolvePage("login") === "login", "login page signed out");
P.setAuth("program");
ok(P.resolvePage("profile") === "profile", "profile opens signed in (Owner)");
ok(P.resolvePage("login") === "program", "login redirects Owner to role page");
P.setAuth("researcher");
ok(P.resolvePage("login") === "researcher", "login redirects Hunter to role page");
P.setAuth(null);
ok(html.indexOf('id="profile-page"') > html.indexOf('id="notifications-page"') &&
   html.indexOf('id="sbProfile"') > html.indexOf('id="profile-page"'),
   "profile panel lives on profile page, not role app");
ok(!html.includes("My profile — edit"), "no My profile panel heading on role page");
ok(topbarBlock.includes('id="sbProfileMenuProfile">My profile') &&
   sbJs.includes('location.hash = "#/profile"') &&
   sbJs.includes("openProfilePage(true)"),
   "avatar menu My/Edit profile opens #/profile");
ok(sbJs.includes('$("walletTopbar")') && sbJs.includes('location.hash === "#/auditor"'),
   "top-bar wallet shown only signed in");
const walletJs = fs.readFileSync(path.join(__dirname, "../frontend/wallet.js"), "utf8");
ok(walletJs.includes("addrEl.hidden = !connected") &&
   html.includes('id="walletDisconnect" hidden>Disconnect'),
   "connected wallet shows short address + Disconnect in top bar");

// Platform components: status pills, structured inbox rows, feed filters.
ok(sbJs.includes("function statusPill") && sbJs.includes("pill pill-") &&
   sbJs.includes("function reportRow"), "status pill + structured report rows");
ok(html.includes('id="sbProjectFilters"') && html.includes('data-project-filter="watching"') &&
   !html.includes('data-project-filter="vault"') && !html.includes('data-project-filter="active"') &&
   html.includes('id="sbFilterVault"') && html.includes('id="sbProjectSort"') && sbJs.includes("projectFilter"),
   "project feed: watching chip + vault facet once + sort");
ok(!sbJs.includes("tier-chips") && sbJs.includes("rank-badge") &&
   sbJs.includes("empty-state"), "tier chips, leaderboard ranks, empty states");
ok(css.includes(".pill-good") && css.includes(".row-main") &&
   css.includes("--shell-max:1360px") &&
   css.includes("html body .wrap{width:min(var(--shell-max),100%);"),
   "platform components on 1360 shell");

console.log(`function-placement.test.js: ${n}/${n} PASS`);
