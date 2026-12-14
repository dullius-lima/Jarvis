#!/usr/bin/env bash
set -e
export JAVA_HOME=$(dirname $(dirname $(readlink -f $(which javac))))
export ANDROID_HOME=/home/ubuntu/android-sdk
export PATH=$PATH:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools
echo "sdk.dir=/home/ubuntu/android-sdk" > android/local.properties

trap 'rm -rf android/app/src/main/java/com/matheus/jarvis/* && cp -f devices/phone/java/com/matheus/jarvis/* android/app/src/main/java/com/matheus/jarvis/ && cp -f devices/phone/AndroidManifest.xml android/app/src/main/AndroidManifest.xml' EXIT

rm -rf android/app/src/main/java/com/matheus/jarvis/* android/app/src/main/assets/public android/app/build
cp -f devices/tv/java/com/matheus/jarvis/* android/app/src/main/java/com/matheus/jarvis/
cp -f devices/tv/AndroidManifest.xml android/app/src/main/AndroidManifest.xml
mkdir -p android/app/src/main/res/xml
cp -rf devices/tv/res/xml/* android/app/src/main/res/xml/ 2>/dev/null || true
mkdir -p android/app/src/main/res/raw
cp -rf devices/tv/res/raw/* android/app/src/main/res/raw/ 2>/dev/null || true

(cd android && chmod +x gradlew && ./gradlew assembleDebug -PtvBuild=true -PtargetAbi=armeabi-v7a,arm64-v8a)

mkdir -p /home/ubuntu/jarvis_releases dist/public/download
cp -f android/app/build/outputs/apk/debug/app-debug.apk /home/ubuntu/jarvis_releases/jarvis-tv.apk
cp -f android/app/build/outputs/apk/debug/app-debug.apk dist/public/download/jarvis-tv.apk
chmod 644 /home/ubuntu/jarvis_releases/jarvis-tv.apk dist/public/download/jarvis-tv.apk
unzip -l /home/ubuntu/jarvis_releases/jarvis-tv.apk | grep -E "lib/.*\.so" | head -n 5
unzip -l /home/ubuntu/jarvis_releases/jarvis-tv.apk | sort -k1 -nr | head -n 8
ls -lh /home/ubuntu/jarvis_releases/jarvis-tv.apk
echo "=== APK TV UNIVERSAL (32+64 BIT) PRONTO ==="
