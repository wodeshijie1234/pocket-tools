import { stripToolMarkup } from './chat-markdown.js';

const MB = 1024*1024;
// 单个附件上限 200 MB；文件只在手机本地读取（图片本地压缩、文档本地转存），不会上传到任何应用服务器
const fileLimit = 200*MB;
const maxItems = 6;
const maxText = 160000;
const binaryTypes = {
  pdf:'application/pdf',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};
const textTypes = 'txt md markdown csv tsv json jsonl xml html css js cjs mjs jsx ts tsx py java kt go swift rb rs php c cpp h sh sql yaml yml ini toml log srt vtt'.split(' ');
const acceptDocuments = ['text/*','application/json',...Object.values(binaryTypes),...textTypes.map(ext=>'.'+ext)].join(',');
let connection;
function database() {
  if (!connection) connection = new Promise((resolve,reject)=>{
    const req = indexedDB.open('pocket-chat-files',1);
    req.onupgradeneeded = () => req.result.createObjectStore('files',{keyPath:'id'});
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {db.close();connection=null;};
      db.onclose = () => {connection=null;};
      resolve(db);
    };
  }).catch(err=>{connection=null;throw err;});
  return connection;
}
async function transaction(mode, action) {
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('files',mode);
    tx.onabort=()=>reject(tx.error || new Error('无法访问附件'));
    const req=action(tx.objectStore('files'));
    tx.oncomplete=()=>resolve(req?.result);
  });
}
function readFile(id) {return transaction('readonly',store=>store.get(id));}
export async function attachmentSummary() {
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('files'),request=tx.objectStore('files').openCursor();
    let count=0,bytes=0;
    request.onsuccess=()=>{
      const cursor=request.result;
      if(!cursor)return;
      count++;bytes+=Number(cursor.value.size)||0;cursor.continue();
    };
    tx.oncomplete=()=>resolve({count,bytes});
    tx.onabort=()=>reject(tx.error);
  });
}
async function removeFiles(files) {
  if (files?.length) await transaction('readwrite',store=>{for(const f of files) store.delete(f.id);});
}
async function storeFiles(files) {
  if (!files.length) return;
  try { await transaction('readwrite',store=>{for(const f of files)store.put(f);}); }
  catch {throw new Error('附件保存失败，请检查设备存储空间');}
}
function asDataUrl(file) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}
async function prepareImage(file) {
  const url=URL.createObjectURL(file);
  try {
    const img=new Image();
    img.src=url;
    await img.decode();
    const scale=Math.min(1,1920/Math.max(img.naturalWidth,img.naturalHeight));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.88));
    if (!blob) throw new Error();
    return {kind:'image',data:await asDataUrl(blob),size:blob.size};
  } catch {throw new Error('图片无法读取，请换用 JPG、PNG 或 WebP');}
  finally {URL.revokeObjectURL(url);}
}
function canAttach(file) {
  const ext=file.name.toLowerCase().split('.').pop();
  return !!file.size && (Object.hasOwn(binaryTypes,ext) || textTypes.includes(ext) || /^(png|jpg|jpeg|webp|gif|bmp|avif|heic)$/.test(ext)
    || /^(image|text)\//.test(file.type) || file.type==='application/json');
}
async function prepare(file) {
  if (!file.size) throw new Error('不能添加空文件');
  const name=file.name || '未命名附件';
  const ext=name.toLowerCase().split('.').pop();
  const entry={name,id:crypto.randomUUID()};
  if (file.type.startsWith('image/') || /^(png|jpg|jpeg|webp|gif|bmp|avif|heic)$/.test(ext)) {
    if (file.size>fileLimit) throw new Error('单张原图不能超过 200 MB');
    return {...entry,...await prepareImage(file)};
  }
  if (file.size>fileLimit) throw new Error('单个文件不能超过 200 MB');
  if (Object.hasOwn(binaryTypes,ext)) {
    const data=await asDataUrl(file.slice(0,file.size,binaryTypes[ext]));
    return {...entry,kind:'document',data,size:file.size};
  }
  if (!textTypes.includes(ext) && !file.type.startsWith('text/') && file.type!=='application/json') {
    throw new Error('不支持此格式，请选择图片、文本、PDF 或 Office 文档');
  }
  if (file.size>maxText) throw new Error('文本文件过长，请拆分至 160 KB 以内');
  const bytes=await file.arrayBuffer();
  let data;
  try { data=new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch {data=new TextDecoder('gb18030',{fatal:true}).decode(bytes);}
  if (!data.trim() || data.includes('\0')) throw new Error('未读到可用的文本内容');
  return {...entry,kind:'text',data,size:file.size};
}
async function appendFiles(files, items, onError) {
  for (const file of Array.from(files)) {
    if (items.length>=maxItems) {onError('每条消息最多添加 6 个附件');break;}
    try {
      const entry=await prepare(file);
      if (entry.size+items.reduce((n,f)=>n+f.size,0)>fileLimit) throw new Error('处理后的附件合计不能超过 200 MB');
      items.push(entry);
    } catch(err) {onError(err.message || '无法添加文件');}
  }
}
function metadata({id,name,size,kind}) {return {id,name,size,kind};}
function fileLabel(item) {
  const type=item.kind==='image'?'图片':item.name.split('.').pop().toUpperCase().slice(0,10);
  return type+' · '+(item.size>=MB?(item.size/MB).toFixed(1)+' MB':Math.ceil(item.size/1024)+' KB');
}

function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  let cjk = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x2e7f) cjk++;
  }
  const other = s.length - cjk;
  return Math.ceil(cjk * 0.75 + other * 0.28) + 4;
}

function messageTokens(m) {
  if (!m) return 0;
  let n = estimateTokens(m.content || '');
  if (Array.isArray(m.files)) {
    for (const f of m.files) {
      if (f?.kind === 'image') n += 800;
      else if (f?.kind === 'text') n += 24 + (typeof f.data === 'string' ? estimateTokens(f.data) : Math.ceil((f.size || 0) / 2));
      else n += Math.min(4000, Math.ceil((f?.size || 0) / 3));
    }
  }
  return n;
}

// Restrict replay to the current site and conversation. Do not send internal IDs or paths.
async function buildMessages(thread, user, files, systemPrompt, end=thread.messages.length, contextLimitTokens=128000, meta=null) {
  const messages=[];
  if (systemPrompt?.trim()) messages.push({role:'system',content:systemPrompt.trim()});
  let remaining=fileLimit-files.reduce((n,f)=>n+f.size,0);
  const startBase = thread.contextStart || 0;
  let history;
  if (!contextLimitTokens || contextLimitTokens < 0) {
    history = thread.messages.slice(startBase, end);
  } else {
    // Keep as many recent messages as fit within the selected token context window (reserving 15% for output + current prompt)
    const reserve = estimateTokens(systemPrompt) + messageTokens({...user, files}) + Math.min(8192, Math.floor(contextLimitTokens * 0.15));
    let budget = contextLimitTokens - reserve;
    if (budget < 0) throw new Error('本条消息或附件超过所选上下文，请缩短内容或调整上下文大小。');
    let sliceStart = end;
    let excerpt;
    // Never extend a trimmed history with an over-budget question or an orphan answer.
    for (let i = end - 1; i > startBase; i--) {
      const question = thread.messages[i-1], answer = thread.messages[i];
      if (answer.role !== 'assistant' || question.role !== 'user') continue;
      if (answer.stopped || answer.streaming) { i--; continue; }
      const cost = messageTokens(question) + messageTokens(answer);
      if (cost > budget) {
        // Only shorten the replayed answer. The original remains available for full document export.
        const available = budget - messageTokens(question);
        if (sliceStart === end && available >= 64 && answer.content?.trim()) {
          const chars = Array.from(answer.content);
          const sample = n => chars.slice(0, n).join('') + '\n…（中间内容已省略）…\n' + chars.slice(-n).join('');
          let low = 0, high = Math.floor(chars.length / 2);
          while (low < high) {
            const mid = Math.ceil((low + high) / 2);
            if (estimateTokens(sample(mid)) <= available) low = mid;
            else high = mid - 1;
          }
          if (low) excerpt = [question, {...answer, content: sample(low), files: []}];
        }
        break;
      }
      budget -= cost;
      sliceStart = --i;
    }
    history = excerpt || thread.messages.slice(sliceStart, end);
    if (meta) {
      const total = Math.max(0, end - startBase);
      const dropped = Math.max(0, total - history.length);
      if (dropped > 0 || excerpt) meta.compression = { total, kept: history.length, dropped, excerpted: Boolean(excerpt) };
    }
  }
  // A follow-up like “继续” needs the unanswered question. Only an explicit retry
  // resends a failed turn's attachments, which may have caused the rejection.
  const recent=[];
  let unanswered=[];
  function withQuestion(message) {
    if (!unanswered.length) return message;
    const prefix=unanswered.join('\n\n');
    unanswered=[];
    if (message.content===prefix) return message;
    return {...message,content:prefix+'\n\n'+message.content};
  }
  for (let i=1;i<history.length;i++) {
    const previous=history[i-1], answer=history[i];
    if (previous.role!=='user' || answer.role!=='assistant' || answer.stopped || answer.streaming) continue;
    if (answer.error) {
      if (previous.defaultPrompt) continue;
      if (answer.content?.trim()) recent.push({...withQuestion(previous),files:[]},answer);
      else if (previous.content && unanswered.at(-1)!==previous.content) {
        unanswered.push(previous.content);
        if (unanswered.length>6) unanswered.shift();
      }
    } else if (answer.content) {
      recent.push(withQuestion(previous),answer);
    }
  }
  const keep=new Set();
  for (const m of [...recent].reverse()) for (const f of m.files||[]) {
    if (f.size<=remaining) {keep.add(f.id);remaining-=f.size;}
  }
  const current=withQuestion(user);
  for (const msg of [...recent,current]) {
    if (msg.role!=='user' && msg.role!=='assistant') continue;
    // 历史里模型泄漏的 <｜tool_calls｜>/<tool_calls>/<invoke> 标记不要回传给模型，避免它继续模仿输出代码
    let text=stripToolMarkup(msg.content || '');
    const parts=[];
    for (const ref of msg.files||[]) {
      const f=msg===current?files.find(f=>f.id===ref.id):keep.has(ref.id)?await readFile(ref.id):null;
      if (!f) {text+='\n[未附带此前的文件 '+ref.name+']';continue;}
      if (f.kind==='image') parts.push({type:'image_url',image_url:{url:f.data}});
      else if (f.kind==='document') parts.push({type:'file',file:{filename:f.name,file_data:f.data}});
      else text+='\n\n[附件 '+f.name+']\n'+f.data+'\n[附件结束]';
    }
    // 交付物修改模式：区域截图裁片随当前这条用户消息回传（只当前消息带，历史不重复）
    if (msg===current && Array.isArray(msg.images) && msg.images.length) {
      for (const du of msg.images) if (typeof du === 'string' && du.startsWith('data:image')) parts.push({type:'image_url',image_url:{url:du}});
    }
    // 当前消息 @ 引用了其他话题：把整理好的话题上下文附在文本后面给模型参考（不拼进气泡展示）
    if (msg===current && msg.mentionCtx) {
      text += '\n\n【用户 @ 引用了以下其他话题，供你参考上下文（结合其中信息回答，不必复述本段）】\n' + msg.mentionCtx;
    }
    if (text || parts.length) messages.push({role:msg.role,content:parts.length?[{type:'text',text},...parts]:text});
  }
  return messages;
}

export {canAttach, acceptDocuments, appendFiles, buildMessages, fileLabel, metadata, readFile, removeFiles, storeFiles};
