from pathlib import Path
p=Path('android-ui/src/history.js');s=p.read_text().replace("import {listGifs, readGif, removeGif}","import {listGifs, readGif, removeGifs, setFavorites}");s=s.replace('initHistory({shareGif, showToast, icons, onRemove})','initHistory({shareGif, shareMany, showToast, icons, onRemove})');s=s.replace('  let deleting = false;','''  let deleting = false, selecting = false, favorites = false, batchBusy = false;
  const selected = new Map();
  function updateSelection() {
    $('#selection-bar').hidden = !selecting;
    $('#library-select').textContent = selecting ? '完成' : '多选';
    $('#selection-count').textContent = '已选 ' + selected.size + ' 张';
    grid.classList.toggle('selecting',selecting);
    for(const card of grid.querySelectorAll('article')) {
      const checked=selected.has(Number(card.dataset.id));
      card.classList.toggle('is-selected',checked);
      card.querySelector('.history-open').setAttribute('aria-pressed',String(checked));
    }
    for(const id of ['batch-favorite','batch-share','batch-remove']) $('#'+id).disabled=!selected.size || batchBusy;
  }
  function toggleSelection(item) { selected.has(item.id) ? selected.delete(item.id) : selected.set(item.id,item); updateSelection(); }
  async function favorite(items, value) {
    try {
      await setFavorites(items.map(item=>item.id),value);
      items.forEach(item=>{item.favorite=value ? 1 : 0;});
      if(viewed) updateViewerFavorite();
      await refresh(false,true);
    } catch { showToast('收藏未完成，请重试。',true); }
  }
  function updateViewerFavorite() {
    const value=Boolean(viewed?.item.favorite);
    $('#viewer-favorite').textContent=value ? '已收藏' : '收藏';
    $('#viewer-favorite').setAttribute('aria-pressed',String(value));
  }''');s=s.replace('''    pending = item;
    $('#remove-name').textContent = item.filename;''','''    pending = Array.isArray(item) ? item : [item];
    $('#remove-title').textContent = pending.length>1 ? '删除选中的 '+pending.length+' 张动图？' : '删除这张动图？';
    $('#remove-name').textContent = pending.length>1 ? '共 '+pending.length+' 张' : pending[0].filename;''');s=s.replace('''      viewer.showModal();''','''      updateViewerFavorite();
      viewer.showModal();''');s=s.replace('''    card.dataset.day = day;''','''    card.dataset.day = day;
    card.dataset.id = item.id;''');s=s.replace('''button.onclick = () => withFile(item, true);''','''button.onclick = () => selecting ? toggleSelection(item) : withFile(item, true);
    const star=card.querySelector('.item-favorite');
    star.textContent=item.favorite ? '★' : '☆';
    star.setAttribute('aria-pressed',String(Boolean(item.favorite)));
    star.setAttribute('aria-label',item.favorite ? '取消收藏' : '收藏');
    star.onclick=()=>favorite([item],!item.favorite);''');s=s.replace('''keep ? Math.max(loaded,24) : 24);''','''keep ? Math.max(loaded,24) : 24, favorites);''');s=s.replace('''      if (!count) message('还没有动图', '生成的 GIF 会自动出现在这里。', '去制作', () => setTab('maker'));''','''      if (!count) message(favorites ? '还没有收藏' : '还没有动图', favorites ? '轻点动图旁的星标，就能在这里找到。' : '生成的 GIF 会自动出现在这里。', favorites ? '查看全部' : '去制作', () => favorites ? $('#filter-all').click() : setTab('maker'));
      updateSelection();''');s=s.replace('''  nav.onclick =''','''  $('#library-select').onclick=()=>{ selecting=!selecting; if(!selecting) selected.clear(); updateSelection(); };
  for(const [id,value] of [['filter-all',false],['filter-favorite',true]]) $('#'+id).onclick=()=>{
    favorites=value;selected.clear();
    for(const [name,checked] of [['filter-all',!value],['filter-favorite',value]]) { $('#'+name).classList.toggle('selected',checked); $('#'+name).setAttribute('aria-pressed',String(checked)); }
    refresh();
  };
  $('#select-all').onclick=async()=>{
    if(batchBusy) return;
    batchBusy=true;updateSelection();
    const filter=favorites;
    try {
      const {rows}=await listGifs(null,Infinity,filter);
      if(filter!==favorites || !selecting) return;
      if(selected.size===rows.length) selected.clear(); else rows.forEach(item=>selected.set(item.id,item));
    } catch { showToast('选择未完成，请重试。',true); }
    finally { batchBusy=false;updateSelection(); }
  };
  $('#batch-favorite').onclick=async()=>{
    if(batchBusy) return;batchBusy=true;updateSelection();
    try { const items=[...selected.values()];await favorite(items,!items.every(item=>item.favorite)); }
    finally { batchBusy=false;updateSelection(); }
  };
  $('#batch-share').onclick=()=>{if(selected.size) shareMany([...selected.values()]);};
  $('#batch-remove').onclick=()=>{if(selected.size) askRemove([...selected.values()]);};
  $('#viewer-favorite').onclick=()=>viewed && favorite([viewed.item],!viewed.item.favorite);
  nav.onclick =''');s=s.replace('''    const item = pending;''','''    const items = pending;''');s=s.replace('''      await removeGif(item.id);
      onRemove(item);''','''      await removeGifs(items.map(item=>item.id));
      items.forEach(item=>{selected.delete(item.id);onRemove(item);});''');s=s.replace("showToast('已删除这张动图');","showToast('已删除 ' + items.length + ' 张动图');");s=s.replace("    if ($('#share-dialog').open)","    if ($('#crop-dialog').open) $('#crop-dialog').close();\n    else if ($('#quality-dialog').open) $('#quality-dialog').close();\n    else if ($('#share-dialog').open)");s=s.replace("    else if (destination !== 'maker')", "    else if (selecting && destination==='library') { selecting=false;selected.clear();updateSelection(); }\n    else if (destination !== 'maker')");p.write_text(s)
