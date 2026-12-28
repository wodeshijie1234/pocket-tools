const KEY='pocket.tool-usage.v1';
export const toolIds=['gif','stickerai','douyin','docstudio','aihot','days','score','qrflow','vault'];
export function recentTools() {
  try {
    const rows=JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(rows) ? rows.filter((row,index)=>toolIds.includes(row?.id) && Number.isFinite(row.ts) && rows.findIndex(other=>other?.id===row.id)===index).slice(0,5) : [];
  } catch { return []; }
}
export function recordTool(id) {
  if(!toolIds.includes(id))return;
  try {localStorage.setItem(KEY,JSON.stringify([{id,ts:Date.now()},...recentTools().filter(row=>row.id!==id)].slice(0,5)));}
  catch {return;}
}
export function clearRecentTools() {localStorage.removeItem(KEY);}
