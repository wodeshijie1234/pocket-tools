"""Exercise production sharing helpers with a JVM in-memory Android API test double.
This does not replace device tests of MediaProvider or a receiving application.
"""
from pathlib import Path
import os, subprocess, tempfile
root=Path(__file__).resolve().parents[1]
sources={
'android/net/Uri.java': '''package android.net; public record Uri(String value) {
 public static Uri parse(String v){return new Uri(v);} public String getScheme(){return value.split(":")[0];}
 public String getAuthority(){return value.split("/")[2];} public String toString(){return value;}
}''',
'android/content/ContentValues.java': '''package android.content; public class ContentValues extends java.util.HashMap<String,Object> {
 public void put(String k,String v){super.put(k,v);} public void put(String k,Integer v){super.put(k,v);}
}''',
'android/content/SharedPreferences.java': '''package android.content; public class SharedPreferences {
 private final java.util.Map<String,String> data=new java.util.HashMap<>();
 public String getString(String k,String fallback){return data.getOrDefault(k,fallback);}
 public Editor edit(){return new Editor();} public class Editor {public Editor putString(String k,String v){data.put(k,v);return this;}
 public Editor remove(String k){data.remove(k);return this;} public void apply(){}}
}''',
'android/database/Cursor.java': '''package android.database; public interface Cursor extends AutoCloseable {
 boolean moveToFirst(); boolean moveToNext(); long getLong(int column); void close();
}''',
'android/content/Context.java': '''package android.content; public class Context {
 public static final int MODE_PRIVATE=0; public ContentResolver resolver=new ContentResolver();
 public SharedPreferences prefs=new SharedPreferences(); public ContentResolver getContentResolver(){return resolver;}
 public SharedPreferences getSharedPreferences(String n,int m){return prefs;}
}''',
'android/content/ContentUris.java': '''package android.content; public class ContentUris {
 public static android.net.Uri withAppendedId(android.net.Uri u,long id){return android.net.Uri.parse(u+"/"+id);}
}''',
'android/os/Environment.java': '''package android.os; public class Environment {public static final String DIRECTORY_PICTURES="Pictures";}''',
'android/provider/MediaStore.java': '''package android.provider; public class MediaStore {
 public static final String VOLUME_EXTERNAL_PRIMARY="external_primary";
 public static class Images {public static class Media {
 public static final String _ID="_id",SIZE="_size",DISPLAY_NAME="_display_name",RELATIVE_PATH="relative_path",IS_PENDING="is_pending",MIME_TYPE="mime_type";
 public static android.net.Uri getContentUri(String v){return android.net.Uri.parse("content://media/"+v+"/images/media");}
 }}}''',
'androidx/annotation/RequiresApi.java': '''package androidx.annotation; public @interface RequiresApi {int value();}''',
'android/content/ContentResolver.java': '''package android.content;
import android.net.Uri; import android.database.Cursor; import java.io.*; import java.util.*;
public class ContentResolver {
 public static class Row {public ContentValues values; public byte[] data=new byte[0]; public Row(ContentValues v){values=new ContentValues();values.putAll(v);}}
 public Map<Uri,Row> rows=new LinkedHashMap<>(); public int inserted,deleted; public String fail="";
 public Uri insert(Uri u,ContentValues v){if(fail.equals("insert"))return null;Uri n=Uri.parse(u+"/"+(++inserted));rows.put(n,new Row(v));return n;}
 public OutputStream openOutputStream(Uri u,String mode)throws IOException {
  if(fail.equals("write"))throw new IOException("write failed");
  return new ByteArrayOutputStream(){public void close(){rows.get(u).data=toByteArray();if(fail.equals("corrupt"))rows.get(u).data[0]^=1;}};
 }
 public InputStream openInputStream(Uri u)throws IOException {Row r=rows.get(u);if(r==null)throw new FileNotFoundException();return new ByteArrayInputStream(r.data);}
 public String getType(Uri u){return (String)rows.get(u).values.get("mime_type");}
 public int update(Uri u,ContentValues v,String s,String[] a){if(fail.equals("update"))return 0;rows.get(u).values.putAll(v);return 1;}
 public int delete(Uri u,String s,String[] a){if(rows.remove(u)!=null){deleted++;return 1;}return 0;}
 public Cursor query(Uri u,String[] columns,String s,String[] args,String order){
  List<Long> found=new ArrayList<>();
  if(columns[0].equals("_size")){Row r=rows.get(u);if(r!=null)found.add((long)r.data.length);}
  else for(var entry:rows.entrySet()) {
   Row r=entry.getValue();if(Objects.equals(r.values.get("_display_name"),args[0])&&Objects.equals(r.values.get("relative_path"),args[1])&&Objects.equals(r.values.get("is_pending"),0))
    found.add(Long.parseLong(entry.getKey().toString().replaceAll(".*/","")));
  }
  return new Cursor(){int i=-1;public boolean moveToFirst(){i=0;return !found.isEmpty();}public boolean moveToNext(){return ++i<found.size();}
  public long getLong(int c){return found.get(i);}public void close(){}};
 }
}''',
'android/content/ClipDescription.java': '''package android.content; public record ClipDescription(String label,String[] mimeTypes) {}''',
'android/content/ClipData.java': '''package android.content; public class ClipData {
 public record Item(android.net.Uri uri){} public ClipDescription description;public java.util.List<Item> items=new java.util.ArrayList<>();
 public ClipData(ClipDescription d,Item i){description=d;items.add(i);}public void addItem(Item i){items.add(i);}
}''',
'android/content/Intent.java': '''package android.content; public class Intent {
 public static final String ACTION_SEND="send",ACTION_SEND_MULTIPLE="send_multiple",EXTRA_STREAM="stream"; public static final int FLAG_GRANT_READ_URI_PERMISSION=1;
 public String action,type; public int flags; public Object extra; public ClipData clip;
 public Intent(String a){action=a;}public void setType(String t){type=t;}public void putExtra(String k,android.net.Uri v){extra=v;}
 public void putParcelableArrayListExtra(String k,java.util.ArrayList<android.net.Uri> v){extra=v;}
 public void setClipData(ClipData c){clip=c;}public void addFlags(int f){flags|=f;}
}''',
'com/framegif/studio/GifShareChecks.java': '''package com.framegif.studio;
import android.content.*;import android.net.Uri;import java.io.*;import java.nio.file.*;import java.util.*;
public class GifShareChecks {
 static void check(boolean c,String message){if(!c)throw new AssertionError(message);}
 static void fails(Context c,File f)throws Exception {try{GifShareMediaStore.publish(c,f);throw new AssertionError("Expected failure");}catch(IOException expected){}}
 public static void main(String[] args)throws Exception {
  File file=new File(args[0]);byte[] original=Files.readAllBytes(file.toPath());Context c=new Context();
  Uri first=GifShareMediaStore.publish(c,file);
  check(Arrays.equals(original,c.resolver.rows.get(first).data),"Bytes changed");
  check(c.resolver.rows.get(first).values.get("is_pending").equals(0),"Not published");
  check(c.resolver.getType(first).equals("image/gif"),"Wrong MIME");
  check(c.resolver.rows.get(first).values.get("_display_name").toString().endsWith(".gif"),"Wrong extension");
  check(c.resolver.rows.get(first).values.get("relative_path").equals("Pictures/口袋妖怪/"),"Wrong album");
  check(GifShareMediaStore.publish(c,file).equals(first)&&c.resolver.inserted==1,"Repeated share duplicated");
  c.prefs=new SharedPreferences();check(GifShareMediaStore.publish(c,file).equals(first)&&c.resolver.inserted==1,"Recovery duplicated");
  c.resolver.delete(first,null,null);Uri second=GifShareMediaStore.publish(c,file);check(!second.equals(first),"Deleted item reused");
  c.resolver.rows.get(second).data[0]^=1;Uri third=GifShareMediaStore.publish(c,file);
  check(!third.equals(second)&&Arrays.equals(original,c.resolver.rows.get(third).data),"Corrupted item reused");
  for(String fault:List.of("insert","write","update","corrupt")) {
   Context broken=new Context();broken.resolver.fail=fault;fails(broken,file);check(broken.resolver.rows.isEmpty(),"Failed write leaked row: "+fault);
   check(broken.prefs.getString("unused",null)==null,"Failure updated index");
  }
  ArrayList<Uri> batch=new ArrayList<>(List.of(third));
  for(boolean asFile:new boolean[]{false,true})for(int count:new int[]{1,3}) {
   while(batch.size()<count)batch.add(Uri.parse("content://media/external_primary/images/media/"+(90+batch.size())));
   if(count==1)batch=new ArrayList<>(List.of(third));
   Intent i=GifShareIntent.create(batch,asFile);String mime=asFile?"application/octet-stream":"image/gif";
   check(i.type.equals(mime)&&i.clip.description.mimeTypes()[0].equals(mime),"Inconsistent MIME");
   check(i.clip.items.size()==count&&(i.flags&1)!=0,"Missing URI grant");
   check(i.action.equals(count==1?Intent.ACTION_SEND:Intent.ACTION_SEND_MULTIPLE),"Wrong action");
   check(count==1?i.extra.equals(third):i.extra.equals(batch),"Wrong streams");
  }
  try {GifShareIntent.create(new ArrayList<>(),false);throw new AssertionError("Empty batch accepted");}catch(IllegalArgumentException expected){}
  System.out.println("Production GIF media helper: bytes, MIME, album, deduplication, deleted/corrupt recovery and 4 failure cleanups passed");
  System.out.println("Production share Intent helper: single/multiple, explicit MIME, stream payload and all ClipData grants passed");
  System.out.println("Executed against in-memory Android API test doubles. Device and QQ delivery are not simulated.");
 }
}'''
}
java_home=Path(os.environ.get('JAVA_HOME',Path(os.environ['TEMP'])/'gif-apk-tools/jdk/zulu21.50.19-ca-jdk21.0.11-win_x64'))
with tempfile.TemporaryDirectory(prefix='framegif-share-checks-') as tmp:
 d=Path(tmp)
 for name,content in sources.items():
  p=d/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(content,encoding='utf-8')
 prod=root/'android/app/src/main/java/com/framegif/studio'
 for name in ['GifShareIntent.java','GifShareMediaStore.java']:(d/'com/framegif/studio'/name).write_bytes((prod/name).read_bytes())
 subprocess.run([str(java_home/'bin/javac.exe'),'-encoding','UTF-8','-d',str(d/'classes'),*[str(p) for p in d.rglob('*.java')]],check=True)
 subprocess.run([str(java_home/'bin/java.exe'),'-cp',str(d/'classes'),'com.framegif.studio.GifShareChecks',str(root/'branding/quality-v18.gif')],check=True)
