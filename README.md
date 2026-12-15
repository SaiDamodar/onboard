<p align="center">
  <img src="assets/logo.svg" width="96" alt="">
</p>

<h1 align="center">Onboard</h1>

<p align="center">
  <b>Never chase a train again.</b><br>
  Mumbai locals and metro, door to door. Offline. No ads, no account.
</p>

<p align="center">
  <a href="https://github.com/SaiDamodar/onboard/releases/latest"><b>Download the latest APK →</b></a>
</p>

<p align="center">
  <img src="assets/1-pick.png" width="200" alt="Where to?">
  <img src="assets/2-next-train.png" width="200" alt="The next train you can catch">
  <img src="assets/3-map.png" width="200" alt="The way to the station">
  <img src="assets/4-plan.png" width="200" alt="Every part of the trip in minutes">
</p>

## What it does

- **Two places, that's all.** Where to, where from. It works out the best stations between them. Change anything later in Settings.
- **One big number.** Minutes to the next train you can actually catch, and when to leave.
- **Tap the arrival time** for every part of the trip: road, platform, wait, train, road. What you've done is ticked off from GPS.
- **Tap the card** for the way: to the station, the train, to your door.
- **Seat-aware.** If the train starts at your station, it gets you there 10 minutes early for a seat.
- **Learns you.** Your own road and walking times replace the guesses after a few trips.
- **Wakes you** before your station. On, off and how early are in Settings.
- **Any station to any station** on the map, with changes and metro.
- **Rapido button** (off until you switch it on) with pickup and drop filled in.

## Install

1. Download `onboard-<version>.apk` from [Releases](https://github.com/SaiDamodar/onboard/releases/latest).
2. Open it. Android asks once to allow installs from your browser or file manager.
3. Allow location and notifications for live times and the wake-up alarm.

Android 8 or newer. Each release has the APK's SHA-256 next to it. The app does not update itself: come back here for new versions.

## Privacy

Places, trips and learned times stay on your phone. The app goes online only when you search a place (what you type goes to
[Photon](https://photon.komoot.io), an OpenStreetMap search), or if you add your own live-delay link in Settings.

## Build

`android/build.sh` (Android SDK platform 34, build-tools 36, JDK 17+; no Gradle) gives `android/build/nerul.apk`.
Try it in a browser: `python3 tools/demo/serve.py`, then http://localhost:8137

`web/` is the app, `android/` a small WebView shell, `glass-src/` the glass, `build_*.py` and `tools/` make the timetable and map files.

## Credits

- Timetable: Central and Western Railway, via [rush-hour](https://github.com/SphericalKat/rush-hour) (MIT). Metro: [India Metro GTFS](https://github.com/reclaimchennai/India_GTFS) (ODbL).
- Map and roads: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL).
- Glass: [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass) (MIT), React (MIT), UI SDK (Apache-2.0). Licences in `glass-src/`.

Times come from the published timetable. Check the station board for cancellations. Not affiliated with Indian Railways, any metro operator or Rapido.
