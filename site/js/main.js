// scroll progress + active nav
const links=[...document.querySelectorAll('nav a')];
const secs=links.map(a=>document.querySelector(a.getAttribute('href')));
addEventListener('scroll',()=>{
  const h=document.documentElement;
  document.querySelector('.bar i').style.width=(h.scrollTop/(h.scrollHeight-h.clientHeight)*100)+'%';
  let cur=0;secs.forEach((s,i)=>{if(s&&s.getBoundingClientRect().top<120)cur=i});
  links.forEach((a,i)=>a.classList.toggle('active',i===cur));
});
// persistent checklist
document.querySelectorAll('.check input').forEach((c,i)=>{
  const k='palmdeck-chk-'+i;c.checked=localStorage.getItem(k)==='1';
  c.onchange=()=>localStorage.setItem(k,c.checked?'1':'0');
});
// quiz
document.querySelectorAll('.quiz').forEach(q=>{
  const ans=+q.dataset.a;
  q.querySelectorAll('button').forEach((b,i)=>b.onclick=()=>{
    q.querySelectorAll('button').forEach(x=>x.className='');
    b.className=i===ans?'ok':'no';
  });
});
// permission simulator
const rules=[
 {c:'Find my resume PDF',a:'files.search → files.send',l:'g',t:'🟢 Safe — runs automatically'},
 {c:'Delete old installers in Downloads',a:'files.delete (14 files)',l:'y',t:'🟡 Ask first — approval card sent to phone'},
 {c:'Read my saved browser passwords',a:'(no such action exists)',l:'r',t:'🔴 Never — blocked, not in action list'},
 {c:'Run: rm -rf / (free-form command)',a:'terminal.execute — NOT ALLOWED',l:'r',t:'🔴 Rejected — only named, validated actions exist'},
 {c:'Lock PC when download finishes',a:'watch.download → system.lock',l:'y',t:'🟡 Ask first on trigger, push notification'}];
const sim=document.getElementById('sim');
if(sim)rules.forEach(r=>{const b=document.createElement('button');b.textContent=r.c;
 b.onclick=()=>document.getElementById('simlog').innerHTML=
 `<b>You:</b> “${r.c}”<br><b>AI plan:</b> <code>${r.a}</code><br><b>Backend policy:</b> <span class="tag ${r.l}">${r.t}</span><br><small>The connector checks the permission AGAIN before acting (defence in depth).</small>`;
 sim.appendChild(b)});
