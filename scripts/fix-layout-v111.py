from pathlib import Path
p=Path('android-ui/index.html');s=p.read_text();line='          <div class="edit-tools"><button id="crop-button" type="button">自由裁剪</button><button id="quality-button" type="button">预览画质</button></div>';s=s.replace(line+'\n','');s=s.replace('            <span id="batch-note" hidden></span>','            <span id="batch-note" hidden></span>\n  '+line);p.write_text(s)
p=Path('android-ui/src/features.css');s=p.read_text().replace('.edit-tools {display:flex;gap:10px;margin:12px 0}', '.edit-tools {position:absolute;right:10px;bottom:10px;z-index:1;display:flex;gap:6px}').replace('flex:1;min-height:40px;border:1px','padding:0 12px;min-height:36px;backdrop-filter:blur(12px);border:1px').replace('background:#ffffff06;font-size:13px','background:#101c2ebf;font-size:12px');p.write_text(s)
p=Path('android/app/src/main/java/com/framegif/studio/GifService.java');s=p.read_text().replace('''                    try(android.media.MediaMetadataRetriever reader=new android.media.MediaMetadataRetriever()) {
                        reader.setDataSource''','''                    android.media.MediaMetadataRetriever reader=new android.media.MediaMetadataRetriever();
                    try {
                        reader.setDataSource''').replace('''                    } catch(Exception ignored) {}
                    long estimate''','''                    } catch(Exception ignored) {}
                    finally { try { reader.release(); } catch(Exception ignored) {} }
                    long estimate''');p.write_text(s)
