from pathlib import Path
p=Path('android/app/src/main/java/com/framegif/studio')
f=p/'YuvPixels.java';s=f.read_text();old='''        int rw = rotation % 180 == 0 ? width : height;''';s=s.replace(old,'''        render(planes,rows,steps,left,top,width,height,rotation,outWidth,outHeight,crop,full,standard,out,CropWindow.FULL);
    }

    static void render(ByteBuffer[] planes, int[] rows, int[] steps,
            int left, int top, int width, int height, int rotation,
            int outWidth, int outHeight, boolean crop, boolean full, int standard, int[] out,CropWindow window) {
        int rw = rotation % 180 == 0 ? width : height;''');s=s.replace('''        double scale = crop ? Math.max(outWidth/(double)rw,outHeight/(double)rh)
                            : Math.min(outWidth/(double)rw,outHeight/(double)rh);
        double dx = (outWidth-rw*scale)/2, dy = (outHeight-rh*scale)/2;''','''        double cw=rw*window.width,ch=rh*window.height;
        double scale = crop ? Math.max(outWidth/cw,outHeight/ch) : Math.min(outWidth/cw,outHeight/ch);
        double dx = (outWidth-cw*scale)/2, dy = (outHeight-ch*scale)/2;''');s=s.replace('double oy=(y+.5-dy)/scale-.5;', 'double oy=(y+.5-dy)/scale-.5+rh*window.y;');s=s.replace('if (oy<-.5 || oy>=rh-.5)', 'if (oy<rh*window.y-.5 || oy>=rh*(window.y+window.height)-.5)');s=s.replace('double ox=(x+.5-dx)/scale-.5;','double ox=(x+.5-dx)/scale-.5+rw*window.x;');s=s.replace('if (ox<-.5 || ox>=rw-.5)','if (ox<rw*window.x-.5 || ox>=rw*(window.x+window.width)-.5)');f.write_text(s)
f=p/'VideoFrames.java';s=f.read_text().replace('''        MediaExtractor extractor=new MediaExtractor();''','''        read(context,uri,start,duration,count,width,height,crop,CropWindow.FULL,sink);
    }

    static void read(Context context,Uri uri,int start,int duration,int count,
            int width,int height,boolean crop,CropWindow window,Sink sink) throws Exception {
        MediaExtractor extractor=new MediaExtractor();''');s=s.replace('rect.width()>=1280 ? 1 : 4)),pixels);','rect.width()>=1280 ? 1 : 4)),pixels,window);');f.write_text(s)
f=p/'VideoToGif.java';s=f.read_text();s=s.replace('''            int width=side==0 ? vw : side,height=side==0 ? vh : side;''','''            JSONObject box=opts.optJSONObject("cropBox");
            CropWindow window=box==null ? CropWindow.FULL : new CropWindow(box.optDouble("x"),box.optDouble("y"),box.optDouble("width",1),box.optDouble("height",1));
            int width=side==0 ? Math.max(1,(int)Math.round(vw*window.width)) : side;
            int height=side==0 ? Math.max(1,(int)Math.round(vh*window.height)) : side;''');s=s.replace('vw,vh,crop,count,limit,progress','vw,vh,crop,window,count,limit,progress').replace('vw,vh,crop,(index,pixels)','vw,vh,crop,window,(index,pixels)').replace('vw,vh,crop,group::accept','vw,vh,crop,window,group::accept');s=s.replace('int vw,int vh,boolean crop,int count,long limit','int vw,int vh,boolean crop,CropWindow window,int count,long limit');s=s.replace('samples,w,h,vw,vh,crop);','samples,w,h,vw,vh,crop,window);');s=s.replace('int count,int w,int h,int vw,int vh,boolean crop,VideoFrames.Sink sink','int count,int w,int h,int vw,int vh,boolean crop,CropWindow window,VideoFrames.Sink sink');s=s.replace('count,w,h,crop,(index,pixels)','count,w,h,crop,window,(index,pixels)');s=s.replace('i,count,w,h,vw,vh,crop));','i,count,w,h,vw,vh,crop,window));');s=s.replace('int w,int h,int vw,int vh,boolean crop) throws IOException','int w,int h,int vw,int vh,boolean crop,CropWindow window) throws IOException');s=s.replace('''double ratio=crop ? Math.max((double)w/vw,(double)h/vh) : Math.min((double)w/vw,(double)h/vh);''','''double ratio=crop ? Math.max(w/(vw*window.width),h/(vh*window.height)) : Math.min(w/(vw*window.width),h/(vh*window.height));
        ratio=Math.min(1,ratio);''');s=s.replace('''            if(image.getWidth()==w && image.getHeight()==h)''','''            if(window==CropWindow.FULL && image.getWidth()==w && image.getHeight()==h)''');start=s.index('            float fit=crop ?');end=s.index('            surface.getPixels',start);s=s[:start]+'''            float cw=(float)(image.getWidth()*window.width),ch=(float)(image.getHeight()*window.height);
            float fit=crop ? Math.max(w/cw,h/ch) : Math.min(w/cw,h/ch);
            float x=(w-cw*fit)/2,y=(h-ch*fit)/2;
            canvas.drawColor(0xfff5f6f2);
            canvas.save();
            canvas.clipRect(x,y,w-x,h-y);
            canvas.translate(x-(float)(image.getWidth()*window.x)*fit,y-(float)(image.getHeight()*window.y)*fit);
            canvas.scale(fit,fit);
            canvas.drawBitmap(image,0,0,new Paint(Paint.FILTER_BITMAP_FLAG));
            canvas.restore();
'''+s[end:];f.write_text(s)
