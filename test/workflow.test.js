const assert=require('assert'); const fs=require('fs'); const D=require('../frontend/dashboard.js');
let n=0; const ok=(c,m)=>{assert(c,m);n++;};
const now=Date.parse('2027-01-10T00:00:00Z');
const proj={name:'P',sla_days:7,vault_address:'0xabc',status:'active',submissions_open:true};
const rep=(status,extra)=>Object.assign({id:status,project_id:'p',projects:proj,
  status,created_at:'2027-01-09T00:00:00Z',assigned_to:'t1',researcher_id:'h1'},extra||{});

// Every status x every role: next + who + deadline always present.
for(const st of D.STATUS_ORDER) for(const role of ['researcher','program','admin']){
  const w=D.workflowFor(rep(st),role,{},now,'me');
  ok(w.next&&w.actor&&w.deadlineText,st+'/'+role+' workflow complete');
  ok(D.workflowLine(rep(st),role,{},now,'me').includes('Next:')&&
     D.workflowLine(rep(st),role,{},now,'me').includes('Who:')&&
     D.workflowLine(rep(st),role,{},now,'me').includes('Deadline:'),st+'/'+role+' line');
}
// Who acts, per status (viewer-relative canAct).
ok(D.workflowFor(rep('submitted'),'admin',{},now,'t1').canAct,'triager picks up submitted');
ok(!D.workflowFor(rep('submitted'),'researcher',{},now,'h1').canAct,'hunter waits on triager');
ok(!D.workflowFor(rep('submitted'),'program',{},now,'o1').canAct,'owner never approves');
ok(D.workflowFor(rep('submitted',{assigned_to:null}),'admin',{},now,'t9').actor.includes('unassigned'),'unassigned named');
ok(D.workflowFor(rep('triaging'),'admin',{},now,'t1').canAct,'assigned triager decides');
ok(!D.workflowFor(rep('triaging'),'admin',{},now,'t2').canAct,'other triager waits');
ok(D.workflowFor(rep('needs_info'),'researcher',{},now,'h1').canAct,'hunter replies');
ok(D.workflowFor(rep('approved'),'researcher',{},now,'h1').canAct,'hunter claims');
ok(D.workflowFor(rep('retesting'),'researcher',{},now,'h1').canAct,'hunter retests');
ok(D.workflowFor(rep('retesting'),'admin',{},now,'t1').canAct,'triager retests');
ok(!D.workflowFor(rep('claimed'),'researcher',{},now,'h1').canAct,'claimed done');
ok(D.workflowFor(rep('rejected'),'researcher',{},now,'h1').canAct,'hunter may appeal');
ok(!D.workflowFor(rep('rejected'),'admin',{},now,'t1').canAct,'rejected done for staff');
ok(D.workflowFor(rep('rejected'),'researcher',{},now,'h1').terminal===false,'appeal not terminal for hunter');
ok(D.workflowFor(rep('rejected'),'admin',{},now,'t1').terminal===true,'rejected terminal for staff');
// Deadlines: real SLA date, paused, claim-window rule, no invented dates.
const sub=D.workflowFor(rep('submitted'),'admin',{},now,'t1');
ok(sub.deadlineAt===Date.parse('2027-01-16T00:00:00Z'),'sla deadline exact');
ok(/Triage SLA 16 Jan 2027/.test(sub.deadlineText),'sla deadline labelled');
ok(/paused/.test(D.workflowFor(rep('needs_info'),'researcher',{},now,'h1').deadlineText),'needs-info paused');
ok(/vault deadline \+ 30d/.test(D.workflowFor(rep('approved'),'researcher',{},now,'h1').deadlineText),'claim window rule');
ok(D.workflowFor(rep('approved'),'researcher',{},now,'h1').deadlineAt===null,'no fake claim date');
ok(/No fixed appeal/.test(D.workflowFor(rep('duplicate'),'researcher',{},now,'h1').deadlineText),'appeal no fake deadline');
const ret=D.workflowFor(rep('retesting',{retest_requested_at:'2027-01-09T00:00:00Z'}),'researcher',{},now,'h1');
ok(ret.deadlineAt===Date.parse('2027-01-16T00:00:00Z'),'retest window exact');
// Open mediation overrides lifecycle for every role.
for(const role of ['researcher','program','admin']){
  const w=D.workflowFor(rep('approved'),role,{approved:{status:'open'}},now,'me');
  ok(w.actorKey==='second_reviewer'&&/No fixed mediation/.test(w.deadlineText),role+' mediation override');
}
ok(D.workflowFor(rep('approved'),'admin',{approved:{status:'open'}},now,'t2').canAct,'second reviewer acts');
// Stage stepper mapping.
ok(D.workflowStage('submitted')===1&&D.workflowStage('needs_info')===1,'triage stage');
ok(D.workflowStage('approved')===3&&D.workflowStage('retesting')===3,'payout stage');
ok(D.workflowStage('claimed')===4&&D.workflowStage('rejected')===4,'terminal stage');
ok(D.WORKFLOW_STEPS.length===4,'four steps');
// Role end-to-end steps, all four roles.
for(const role of ['researcher','program','admin','auditor'])
  ok(D.roleWorkflow(role).length>=4,role+' role workflow');
// Summary buckets + urgency (overdue first, no-deadline last).
const overdue=rep('triaging',{id:'od',created_at:'2027-01-01T00:00:00Z'});
const fresh=rep('triaging',{id:'fr'});
const appeal=rep('rejected',{id:'ap'});
const sum=D.workflowSummary([fresh,overdue,rep('claimed',{id:'cl'}),appeal],'admin',{},now,'t1');
ok(sum.you[0].report.id==='od','overdue first in your move');
ok(sum.done.length===2,'claimed+rejected done for triager');
const hsum=D.workflowSummary([rep('needs_info',{id:'ni'}),rep('submitted',{id:'sb'}),appeal],'researcher',{},now,'h1');
ok(hsum.you.length===2&&hsum.waiting.length===1,'hunter buckets');
ok(Object.keys(hsum.waitingBy).join().includes('Triager'),'waiting actor named');
ok(hsum.nearest&&hsum.nearest.deadlineAt!==null,'nearest deadline');
// Owner project setup workflow.
ok(D.projectWorkflow({status:'draft'},[],now).canAct,'no vault deploy next');
ok(/Deploy the vault/.test(D.projectWorkflow({status:'draft'},[],now).next),'deploy next');
ok(/set the project Active/.test(D.projectWorkflow({status:'draft',vault_address:'0x1'},[],now).next),'activate next');
ok(/paused/.test(D.projectWorkflow({status:'active',vault_address:'0x1',submissions_open:false},[],now).next),'paused next');
const live=D.projectWorkflow({id:'p',status:'active',vault_address:'0x1',submissions_open:true},[rep('submitted')],now);
ok(/Monitor/.test(live.next)&&/Nearest triage SLA/.test(live.deadlineText),'live monitor + sla');
ok(D.projectWorkflow({status:'closed',vault_address:'0x1'},[],now).actor==='No one','closed done');
ok(D.projectWorkflowLine({status:'draft'},[],now).includes('Who:'),'project line who');
// Wiring: panel mount, row line, detail stepper, dispute + auditor.
const html=fs.readFileSync('frontend/index.html','utf8'),
      app=fs.readFileSync('frontend/supabase-app.js','utf8'),
      feat=fs.readFileSync('frontend/features.js','utf8'),
      css=fs.readFileSync('frontend/styles.css','utf8');
ok(html.includes('id="sbWorkflow"'),'workflow mount');
ok(/Auditor workflow/.test(html)&&/Who: Project Owner/.test(html)&&/Auditors never mediate/.test(html),'auditor workflow');
ok(/renderWorkflow\(\)/.test(app)&&/workflowDetailBox/.test(app),'workflow render wiring');
ok(/row-workflow/.test(app)&&/projectWorkflowLine\(pr/.test(app),'row+project workflow lines');
ok(/second reviewer resolves/.test(feat)&&/no fixed mediation deadline/.test(feat),'dispute workflow line');
ok(css.includes('.workflow-buckets{display:grid;grid-template-columns:repeat(3,minmax(0,1fr))')&&css.includes('html body .workflow-buckets,html body .lb-empty-steps{grid-template-columns:1fr!important}'),'workflow buckets 3col desktop, stacked mobile');
ok(!/Next: " \+ TI\(\)\.nextAction/.test(app),'short next label deduped');
console.log('workflow: '+n+' PASS');
