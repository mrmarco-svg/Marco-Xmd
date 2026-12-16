let currentVideo = null;
let currentJobId = null;

function toggleTheme(){const current=document.documentElement.getAttribute('data-theme');const next=current==='dark'?'light':'dark';document.documentElement.setAttribute('data-theme',next);localStorage.setItem('marco-theme',next)}
function toast(message,type=''){const node=document.getElementById('toast');node.textContent=message;node.className='toast show '+type;setTimeout(()=>node.className='toast '+type,2500)}

function recognizedLabel(platform){const labels={pornhub:'PornHub'};return labels[platform]||platform}
function showRecognized(platform,message=''){const node=document.getElementById('recognizedPlatform');node.innerHTML=platform?`Plateforme reconnue : <strong>${recognizedLabel(platform)}</strong>`:message;}

async function analyzeVideo(){
  const url=document.getElementById('videoUrl').value.trim();
  if(!url)return toast('Veuillez coller un lien','error');
  document.getElementById('loading').classList.add('show');document.getElementById('videoResult').classList.remove('show');document.getElementById('analyzeBtn').disabled=true;showRecognized(null,'');
  try{
    const response=await fetch('/api/video/info?url='+encodeURIComponent(url));
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||'Impossible d’analyser le média');
    if(data.platform!=='pornhub')throw new Error('Cette plateforme n’est pas activée dans Porn Downloader.');
    document.getElementById('videoThumb').style.display=data.thumbnail?'':'none';document.getElementById('videoThumb').src=data.thumbnail||'';document.getElementById('videoTitle').textContent=data.title||'Média';document.getElementById('videoDuration').textContent=data.duration||'—';document.getElementById('videoViews').textContent=data.views||'—';document.getElementById('videoAuthor').textContent=data.author||'—';
    currentVideo=data;showRecognized(data.platform);document.getElementById('videoResult').classList.add('show');toast('Média analysé !','success');
  }catch(error){showRecognized(null,error.message);toast(error.message,'error')}finally{document.getElementById('loading').classList.remove('show');document.getElementById('analyzeBtn').disabled=false}
}

async function downloadVideo(format){
  if(!currentVideo)return toast('Analysez d’abord le média','error');
  document.getElementById('previewBox').style.display='none';document.getElementById('progressBox').style.display='block';document.getElementById('progressFill').style.width='0%';document.getElementById('progressPercent').textContent='0%';document.getElementById('progressSpeed').textContent='';document.getElementById('progressEta').textContent='';document.querySelectorAll('.format-btn').forEach(button=>button.disabled=true);
  try{
    const response=await fetch('/api/video/download',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:document.getElementById('videoUrl').value.trim(),format})});
    const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||'Échec du téléchargement');currentJobId=data.jobId;
    const events=new EventSource('/api/video/progress/'+currentJobId);let done=false;
    const finish=()=>{done=true;events.close()};
    events.onmessage=(event)=>{const message=JSON.parse(event.data);if(message.type==='progress'){document.getElementById('progressFill').style.width=message.percent+'%';document.getElementById('progressPercent').textContent=message.percent.toFixed(1)+'%';if(message.speed)document.getElementById('progressSpeed').textContent=message.speed;if(message.eta)document.getElementById('progressEta').textContent='ETA '+message.eta}else if(message.type==='done'){finish();showPreview(message)}else if(message.type==='error'){finish();onDownloadFail(message.message)}};
    events.onerror=()=>{if(!done)events.close()};
    const poll=setInterval(async()=>{if(done)return clearInterval(poll);try{const status=await (await fetch('/api/video/status/'+currentJobId)).json();if(status.status==='done'){clearInterval(poll);finish();showPreview(status)}else if(['error','canceled'].includes(status.status)){clearInterval(poll);finish();onDownloadFail(status.error||'Téléchargement annulé.')}}catch(_){}} ,1500);setTimeout(()=>clearInterval(poll),180000);
  }catch(error){onDownloadFail(error.message)}
}

async function cancelDownload(){if(!currentJobId)return;const id=currentJobId;currentJobId=null;try{await fetch('/api/video/'+id,{method:'DELETE'})}catch(_){}document.getElementById('progressBox').style.display='none';document.querySelectorAll('.format-btn').forEach(button=>button.disabled=false);toast('Téléchargement annulé','success')}
function showPreview(message){document.getElementById('progressFill').style.width='100%';document.getElementById('progressPercent').textContent='100%';setTimeout(()=>{document.getElementById('progressBox').style.display='none';const video=document.getElementById('previewVideo'),audio=document.getElementById('previewAudio');document.getElementById('previewInfo').textContent=(message.fileName||'fichier')+(message.size?' • '+(message.size/1024/1024).toFixed(2)+' Mo':'');if(message.isVideo!==false){video.src=message.downloadUrl;video.style.display='block';audio.style.display='none';audio.removeAttribute('src')}else{audio.src=message.downloadUrl;audio.style.display='block';video.style.display='none';video.removeAttribute('src')}const save=document.getElementById('saveBtn');save.href=message.saveUrl||message.downloadUrl;save.download=message.fileName||'media';document.getElementById('previewBox').style.display='block';document.querySelectorAll('.format-btn').forEach(button=>button.disabled=false);toast('Téléchargement prêt !','success')},300)}
function onDownloadFail(message){document.getElementById('progressBox').style.display='none';document.querySelectorAll('.format-btn').forEach(button=>button.disabled=false);toast('Erreur : '+message,'error')}
window.addEventListener('beforeunload',()=>{if(currentJobId)fetch('/api/video/'+currentJobId,{method:'DELETE',keepalive:true}).catch(()=>{})});
