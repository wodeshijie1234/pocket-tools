from pathlib import Path
p=Path('android-ui/index.html');s=p.read_text();s=s.replace('''          <p id="fps-hint"></p>''','''          <p id="fps-hint"></p>
          <div class="edit-tools"><button id="crop-button" type="button">自由裁剪</button><button id="quality-button" type="button">预览画质</button></div>''');s=s.replace('''<div class="job-line"><strong></strong><button type="button">取消</button></div>''','''<div class="job-line"><strong></strong><div class="job-actions"><button type="button">取消</button><button class="job-remove" type="button" hidden>移除</button></div></div>''');s=s.replace('''        <div id="library-state"''','''        <div class="library-tools"><div class="library-filters"><button id="filter-all" class="selected" type="button" aria-pressed="true">全部</button><button id="filter-favorite" type="button" aria-pressed="false">收藏</button></div><button id="library-select" type="button">多选</button></div>
        <div id="selection-bar" hidden><button id="select-all" type="button">全选</button><span id="selection-count">已选 0 张</span><button id="batch-favorite" type="button">收藏</button><button id="batch-share" type="button">分享</button><button id="batch-remove" type="button">删除</button></div>
        <div id="library-state"''');s=s.replace('''      <article class="history-card">
        <button''','''      <article class="history-card">
        <span class="selected-mark" aria-hidden="true">✓</span>
        <button''');s=s.replace('''          <div class="item-actions">
            <button class="item-share"''','''          <div class="item-actions">
            <button class="item-favorite" type="button" aria-label="收藏" aria-pressed="false">☆</button>
            <button class="item-share"''');s=s.replace('''          <button id="viewer-remove"''','''          <button id="viewer-favorite" type="button" aria-pressed="false">收藏</button>
          <button id="viewer-remove"''');s=s.replace('''    <dialog id="share-dialog"''','''    <dialog id="crop-dialog" class="editor-dialog" aria-labelledby="crop-title">
      <div class="share-heading"><h2 id="crop-title">自由裁剪</h2><button id="crop-cancel" type="button">取消</button></div>
      <p class="dialog-hint">移动选框，拖动四角调整范围</p>
      <div class="crop-stage"><div id="crop-surface"><canvas id="crop-source"></canvas><div id="crop-box" tabindex="0" aria-label="裁剪选框"><span data-corner="nw"></span><span data-corner="ne"></span><span data-corner="sw"></span><span data-corner="se"></span></div></div></div>
      <div class="crop-meta"><button id="crop-reset" type="button">还原</button><output id="crop-dimensions"></output></div>
      <label class="zoom-label">缩放<input id="crop-zoom" type="range" min="1" max="4" step="0.01" value="1" /></label>
      <button id="crop-apply" class="accent-button dialog-primary" type="button">应用裁剪</button>
    </dialog>
    <dialog id="quality-dialog" class="editor-dialog" aria-labelledby="quality-title">
      <div class="share-heading"><h2 id="quality-title">画质预览</h2><button id="quality-close" type="button">关闭</button></div>
      <p id="quality-status" role="status">正在生成试片…</p>
      <div class="quality-image"><img id="quality-image" alt="短片段 GIF 画质预览" hidden /></div>
      <p class="dialog-hint">从片段起点预览最多 1.2 秒，完整动图以最终结果为准。</p>
      <button id="quality-back" class="accent-button dialog-primary" type="button">返回调整</button>
    </dialog>
    <dialog id="share-dialog"''');p.write_text(s)
p=Path('android-ui/src/library.js');s=p.read_text().replace("indexedDB.open('framegif-library', 2)","indexedDB.open('framegif-library', 3)");s=s.replace("request.transaction.objectStore('items').createIndex('jobId','jobId',{unique:true});","""const items=request.transaction.objectStore('items');
        if(event.oldVersion<2) items.createIndex('jobId','jobId',{unique:true});
        if(event.oldVersion<3) items.createIndex('favorite','favorite');""");s=s.replace('export async function listGifs(before, pageSize = 24)', 'export async function listGifs(before, pageSize = 24, favorites = false)');s=s.replace('''    const count = items.count();
    const cursor = items.openCursor(before ? IDBKeyRange.upperBound(before, true) : null, 'prev');''','''    const source = favorites ? items.index('favorite') : items;
    const count = favorites ? source.count(1) : source.count();
    const cursor = source.openCursor(favorites ? IDBKeyRange.only(1) : before ? IDBKeyRange.upperBound(before, true) : null, 'prev');''');s=s.replace('''      rows.push(cursor.result.value);
      if (rows.length''','''      if(!before || cursor.result.primaryKey<before) rows.push(cursor.result.value);
      if (rows.length''');s+='''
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
''';p.write_text(s)
