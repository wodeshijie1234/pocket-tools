package com.framegif.studio;

interface IVdService {
    int createDisplay(int width, int height, int dpi);
    byte[] screenshotJpeg(int quality);
    String exec(String cmd);
    void releaseDisplay();
    void destroy();
}
