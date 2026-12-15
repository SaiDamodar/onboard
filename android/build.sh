#!/bin/bash
# No Gradle: aapt2 + javac + d8 + apksigner straight from the SDK (same recipe as voice-tab).
# Output: build/nerul.apk. Web assets come from ../web (rebuild data first: python3 ../build_data.py).
set -e
cd "$(dirname "$0")"
BT=~/Android/Sdk/build-tools/36.0.0; JAR=~/Android/Sdk/platforms/android-34/android.jar  # monochrome icon layer needs 33+
rm -rf build; mkdir -p build/classes build/dex build/assets
WEB=$(cd "${WEB:-../web}" && pwd)   # another copy of the web app, if you have one
# every web file the app ships: the list the app is made of
FILES="index.html config.js data.js map.js net.js router.js lines.js roads.js roadnav.js learn.js stage.js triplog.js trip.js feel.js pop.js livefeed.js wake.js exit.js explore.js glass.js glass.css version.txt"
MISSING=""; for f in $FILES; do [ -f "$WEB/$f" ] || MISSING="$MISSING $f"; done
[ -z "$MISSING" ] || { echo "build.sh: missing in $WEB:$MISSING" >&2; exit 1; }
for f in $FILES; do cp "$WEB/$f" build/assets/; done
$BT/aapt2 compile --dir res -o build/res.zip
$BT/aapt2 link -I $JAR --manifest AndroidManifest.xml -A build/assets -o build/base.apk build/res.zip --java build/gen
javac --release 17 -nowarn -cp $JAR -d build/classes $(find src build/gen -name '*.java')
$BT/d8 --release --min-api 26 --lib $JAR --output build/dex $(find build/classes -name '*.class')
cp build/base.apk build/unsigned.apk && python3 -c "import zipfile; zipfile.ZipFile('build/unsigned.apk','a').write('build/dex/classes.dex','classes.dex')"
$BT/zipalign -f 4 build/unsigned.apk build/aligned.apk
# signing key: KEYSTORE / KS_PASS env, else a local debug key is made on first build
KS=${KEYSTORE:-~/.android/nerul.keystore}; PASS=${KS_PASS:-$(cat ~/.android/nerul.pass 2>/dev/null || echo android)}
[ -f $KS ] || keytool -genkeypair -keystore $KS -storepass $PASS -keypass $PASS -alias nerul -keyalg RSA -keysize 2048 -validity 10000 -dname CN=onboard >/dev/null 2>&1
$BT/apksigner sign --ks $KS --ks-pass pass:$PASS --out build/nerul.apk build/aligned.apk
ls -la build/nerul.apk
