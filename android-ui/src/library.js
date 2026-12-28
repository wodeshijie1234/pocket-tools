// Store compressed GIFs separately from the small thumbnails used by the grid.
// Both records are written and removed in the same transaction.
let connection;
function database() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open('framegif-library', 3);
      request.onupgradeneeded = event => {
        if (event.oldVersion === 0) {
          request.result.createObjectStore('items', {keyPath: 'id', autoIncrement: true});
          request.result.createObjectStore('files');
        }
        const items=request.transaction.objectStore('items');
        if(event.oldVersion<2) items.createIndex('jobId','jobId',{unique:true});
        if(event.oldVersion<3) items.createIndex('favorite','favorite');
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = null; };
        db.onclose = () => { connection = null; };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => { connection = null; throw error; });
  }
  return connection;
}

async function transaction(mode, action) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['items', 'files'], mode);
    tx.onabort = () => reject(tx.error || new Error('无法访问历史记录'));
    const request = action(tx.objectStore('items'), tx.objectStore('files'));
    tx.oncomplete = () => resolve(request.result);
  });
}

export async function archive(blob, image, details) {
  const previous = await transaction('readonly', items => items.index('jobId').getKey(details.jobId));
  if (previous != null) return previous;
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 360 / Math.max(details.width, details.height));
  canvas.width = Math.max(1, Math.round(details.width * scale));
  canvas.height = Math.max(1, Math.round(details.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const thumb = canvas.toDataURL('image/jpeg', .83);
  return transaction('readwrite', (items, files) => {
    const entry = items.add({...details, thumb, size: blob.size});
    entry.onsuccess = () => files.add(blob, entry.result);
    return entry;
  });
}

export function readGif(id) {
  return transaction('readonly', (_, files) => files.get(id));
}

export function removeGif(id) {
  return transaction('readwrite', (items, files) => {
    files.delete(id);
    return items.delete(id);
  });
}

export async function listGifs(before, pageSize = 24, favorites = false) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('items');
    const items = tx.objectStore('items');
    const source = favorites ? items.index('favorite') : items;
    const count = favorites ? source.count(1) : source.count();
    const cursor = source.openCursor(favorites ? IDBKeyRange.only(1) : before ? IDBKeyRange.upperBound(before, true) : null, 'prev');
    const rows = [];
    cursor.onsuccess = () => {
      if (!cursor.result) return;
      if(!before || cursor.result.primaryKey<before) rows.push(cursor.result.value);
      if (rows.length < pageSize) cursor.result.continue();
    };
    tx.oncomplete = () => resolve({rows, count: count.result});
    tx.onabort = () => reject(tx.error);
  });
}

export function setFavorites(ids, favorite) {
  return transaction('readwrite', items => {
    for(const id of ids) {
      const request=items.get(id);
      request.onsuccess=()=>{if(request.result) items.put({...request.result,favorite:favorite ? 1 : 0});};
    }
    return {};
  });
}
export function removeGifs(ids) {
  return transaction('readwrite',(items,files)=>{
    for(const id of ids) { items.delete(id); files.delete(id); }
    return {};
  });
}

export async function librarySummary() {
  const db=await database();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('items'),request=tx.objectStore('items').openCursor();
    let count=0,bytes=0,latest=null;
    request.onsuccess=()=>{
      const cursor=request.result;
      if(!cursor)return;
      const item=cursor.value;count++;bytes+=Number(item.size)||0;
      if(!latest || item.created>latest.created)latest={created:item.created,filename:item.filename};
      cursor.continue();
    };
    tx.oncomplete=()=>resolve({count,bytes,latest});
    tx.onabort=()=>reject(tx.error);
  });
}
