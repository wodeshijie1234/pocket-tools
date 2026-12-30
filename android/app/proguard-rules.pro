# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# Shizuku UserService: loaded by class name from the Shizuku (shell) process; AIDL stub must survive minify.
-keep class com.framegif.studio.VdUserService { public <init>(...); }
-keep interface com.framegif.studio.IVdService { *; }
-keep class com.framegif.studio.IVdService$Stub { *; }
-keep class com.framegif.studio.IVdService$Stub$Proxy { *; }
-keep class com.framegif.studio.VdAgent { *; }

# Keep ML Kit on-device OCR reflection & JNI classes when R8 minifyEnabled=true
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.libraries.vision.** { *; }
-keep class com.google.android.gms.internal.mlkit_** { *; }
-keep class com.framegif.studio.OcrPlugin { *; }
-dontwarn com.google.mlkit.**
-dontwarn com.google.android.libraries.vision.**

# Keep Sherpa-ONNX JNI classes & native methods when R8 minifyEnabled=true
-keep class com.k2fsa.sherpa.onnx.** { *; }
-dontwarn com.k2fsa.sherpa.onnx.**
