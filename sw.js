// Time Management: lets the site be installed as an app and open without internet.
// The page and its files come from the network first (so updates arrive at once); the saved copy is used only offline.
const V='tm-v1';
const SHELL=['./','./index.html','./manifest.json','./icons/icon-192.png','./icons/icon-512.png','./icons/icon-maskable-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
// 'tm-files' holds the notes' attachments already opened on this device; the page looks after it
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V&&k!=='tm-files').map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
const keepCopy=(req,res)=>{if(res&&(res.ok||res.type==='opaque')){const cp=res.clone();caches.open(V).then(c=>c.put(req,cp))}return res};
self.addEventListener('fetch',e=>{
  const r=e.request;if(r.method!=='GET')return;
  const u=new URL(r.url);
  if(u.origin===self.location.origin){
    if(u.pathname.includes('/add/'))return; // links sent by Claude: always fresh
    if(u.pathname.includes('/img/space/')){e.respondWith(caches.match(r).then(m=>m||fetch(r).then(res=>keepCopy(r,res))));return} // pictures of space never change
    e.respondWith(fetch(r).then(res=>keepCopy(r,res)).catch(()=>caches.match(r,{ignoreSearch:true}).then(m=>m||caches.match('./index.html'))));
    return;
  }
  // fonts, and the versioned Firebase library: the saved copy first
  if(u.hostname==='fonts.googleapis.com'||u.hostname==='fonts.gstatic.com'||(u.hostname==='www.gstatic.com'&&u.pathname.startsWith('/firebasejs/'))){
    e.respondWith(caches.match(r).then(m=>m||fetch(r).then(res=>keepCopy(r,res))));
  }
});

// Notifications while the app is closed: the notification service sends them, this shows them.
// When the site is open on the screen it rings by itself, so nothing is shown twice.
self.addEventListener('push',e=>{
  let m={};
  try{m=e.data?e.data.json():{}}catch(x){m={body:e.data?e.data.text():''}}
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{
    if(m.tag!=='test'&&cs.some(c=>c.visibilityState==='visible'))return;
    return self.registration.showNotification(m.title||'Time Management',{
      body:m.body||'',tag:m.tag||'tm',renotify:true,requireInteraction:true,
      icon:'icons/icon-192.png',badge:'icons/icon-192.png',lang:'ar',dir:'auto',
      vibrate:[300,150,300,150,300],data:{url:'./'}
    });
  }));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(cs=>{
    const c=cs.find(x=>'focus' in x);
    return c?c.focus():self.clients.openWindow('./');
  }));
});
