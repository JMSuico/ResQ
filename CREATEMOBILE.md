# ResQTrack Mobile WebView App Guide (`CREATEMOBILE.md`)

Step-by-step guide to creating, configuring, running, and building a **React Native WebView** mobile app (Expo + `react-native-webview`) that wraps the ResQTrack web portals (`:1998` Civilian, `:1997` Responders, or `:1996` Admin).

---

## 1. Which Folder to Open

1. Open **PowerShell** (or **VS Code Terminal**) at the **parent Desktop folder** so the mobile app sits cleanly alongside the web/backend repository (not inside `Project system ENGINE`):
   ```powershell
   cd "$env:USERPROFILE\Desktop"
   ```
   *(Works on any Windows PC — e.g., `C:\Users\provu\Desktop` on your laptop or `C:\Users\Mervin\Desktop` on the Acer Predator.)*
2. After Step 2 creates `ResQTrackMobile`, open this folder in VS Code / Antigravity / terminal:
   ```text
   %USERPROFILE%\Desktop\ResQTrackMobile
   ```

---

## 2. Create the React Native (Expo) Project & Install WebView

> **Important:** Do **NOT** create a `ResQTrackMobile` folder manually beforehand (`create-expo-app` creates it for you). If you are already inside an empty `ResQTrackMobile` folder, `cd ..` first so you don't end up with `ResQTrackMobile\ResQTrackMobile`.

Run these commands directly inside your **Desktop** (or **PROJECT SYSTEM**) folder:

```powershell
# 1. Create a TypeScript Expo project (creates ResQTrackMobile\)
npx create-expo-app@latest ResQTrackMobile --template blank-typescript

# 2. Enter the created project folder (verify package.json is in this directory)
cd ".\ResQTrackMobile"

# 3. Install WebView + Camera & GPS permission packages
npx expo install react-native-webview expo-camera expo-location
```

---

## 3. Find Your PC's LAN IP & Open Docker / Firewall Ports

Your phone cannot reach `localhost` on your PC. Find your Docker PC's **Wi-Fi IPv4 address** (for example `192.168.254.131`):

```powershell
ipconfig
```

Look for **IPv4 Address** under **Wireless LAN adapter Wi-Fi** (ignore Cloudflare WARP `172.16.x.x`, VirtualBox `192.168.56.x`, or WSL `172.x.x.x` adapters). Use that Wi-Fi IP with your target ResQTrack portal port:
- Civilian Portal: `http://192.168.254.131:1998`
- Responders Portal (RHU / FIRE / PNP): `http://192.168.254.131:1997`
- Admin Command Portal: `http://192.168.254.131:1996/admin/login`

On the **Docker host PC**:

1. Disconnect **Cloudflare WARP** (or exclude your `192.168.x.x` Wi-Fi subnet) so LAN devices are not routed out.
2. Start ResQTrack Docker containers from the repository root (`INCIDENT AI SYSTEM DETECTION`):
   ```powershell
   cd "$env:USERPROFILE\Desktop\INCIDENT AI SYSTEM DETECTION"
   docker compose up -d
   ```
3. Allow inbound TCP ports `1996-1999` in Windows Defender Firewall (run PowerShell as Administrator once) and ensure Wi-Fi is set to **Private**:
   ```powershell
   New-NetFirewallRule -DisplayName "ResQTrack LAN Ports" -Direction Inbound -Protocol TCP -LocalPort 1996-1999 -Action Allow
   ```

---

## 4. Configure Camera & GPS Permissions (`app.json`)

Open `%USERPROFILE%\Desktop\ResQTrackMobile\app.json` and add `plugins` and `android` permissions inside `"expo"`:

```json
{
  "expo": {
    "name": "ResQTrack",
    "slug": "resqtrack-mobile",
    "plugins": [
      [
        "expo-camera",
        {
          "cameraPermission": "Allow ResQTrack to use the camera for ID and facial verification."
        }
      ],
      [
        "expo-location",
        {
          "locationWhenInUsePermission": "Allow ResQTrack to share your GPS location for emergency dispatch."
        }
      ]
    ],
    "android": {
      "package": "ph.gov.katipunan.resqtrack",
      "permissions": [
        "CAMERA",
        "ACCESS_FINE_LOCATION",
        "ACCESS_COARSE_LOCATION"
      ],
      "usesCleartextTraffic": true
    }
  }
}
```

> **Production Note:** Set `"usesCleartextTraffic": true` only for local `http://` LAN testing. Use `https://` in production and remove `usesCleartextTraffic`.

---

## 5. Replace `App.tsx` With the WebView Shell

Open `%USERPROFILE%\Desktop\ResQTrackMobile\App.tsx` and replace its contents with (uses `View` + `StatusBar` instead of removed `SafeAreaView` in Expo SDK 58 / React Native 0.88):

```tsx
import { useEffect } from 'react';
import { Platform, StatusBar, StyleSheet, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { Camera } from 'expo-camera';
import * as Location from 'expo-location';

// Replace with your Docker PC Wi-Fi IP (LAN browse), http://localhost:1998 (USB + adb reverse), or HTTPS tunnel URL
const PORTAL_URL = 'http://192.168.254.131:1998';

export default function App() {
  useEffect(() => {
    void Camera.requestCameraPermissionsAsync();
    void Location.requestForegroundPermissionsAsync();
  }, []);

  return (
    <View style={styles.container}>
      <StatusBar barStyle="dark-content" />
      <WebView
        source={{ uri: PORTAL_URL }}
        javaScriptEnabled
        domStorageEnabled
        geolocationEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grant"
        allowFileAccess
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F7F1EA',
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight ?? 0 : 0
  }
});
```

---

## 6. Run & Build Commands

Run all commands inside `$env:USERPROFILE\Desktop\ResQTrackMobile`:

### A. Test Live on Phone (Expo Go) or Android Emulator
```powershell
cd "$env:USERPROFILE\Desktop\ResQTrackMobile"
npx expo start
```
Scan the QR code with **Expo Go** on Android/iOS (phone must be on the same Wi-Fi as your Docker PC). Do **not** open the `Web: http://localhost:8081` link — `react-native-webview` only runs inside Android/iOS native builds or Expo Go.

### B. Build Installable Android APK via EAS Cloud Build (No Local JDK Setup Needed)
```powershell
cd "$env:USERPROFILE\Desktop\ResQTrackMobile"
npm install -g eas-cli
eas login
eas build:configure
eas build -p android --profile preview
```
Download and install the generated `.apk` from the EAS build link once finished.

### C. Build Android APK Locally (Requires Android Studio / JDK 17 or 21 / Android SDK)
> **JDK Version Requirement:** Local Android Gradle builds require **JDK 17 or JDK 21** (for example `JAVA_HOME` pointing to JDK 17). JDK 25+ is not supported by Android Gradle Plugin — if your PC uses JDK 25, install/select JDK 17 for `JAVA_HOME` or use **Option B (EAS Cloud Build)** above.

```powershell
cd "$env:USERPROFILE\Desktop\ResQTrackMobile"
npx expo prebuild --platform android
cd android

# Fast installable debug APK (no release keystore needed):
.\gradlew assembleDebug

# Release APK (requires signing config in android/app/build.gradle):
.\gradlew assembleRelease
```

The built APKs will be located at:
```text
Debug APK:   %USERPROFILE%\Desktop\ResQTrackMobile\android\app\build\outputs\apk\debug\app-debug.apk
Release APK: %USERPROFILE%\Desktop\ResQTrackMobile\android\app\build\outputs\apk\release\app-release.apk
```

---

## 7. Camera & GPS Secure-Context Requirement (`getUserMedia` / Geolocation)

Even when `expo-camera`, `expo-location`, and `"usesCleartextTraffic": true` are configured in `app.json`, Android System WebView **blocks browser `navigator.mediaDevices.getUserMedia()` (Live Camera biometrics / incident photo) and `navigator.geolocation` (GPS)** over insecure plain `http://192.168.x.x` LAN IPs.

Use either option below when testing live Camera & GPS inside the mobile WebView:

### Option 1: Wireless Phone Testing Over HTTPS Tunnel (Full Camera + GPS)
Expose port `1998` over HTTPS (for example using Cloudflare Quick Tunnel on the Docker PC):
```powershell
cloudflared tunnel --url http://localhost:1998
```
Copy the generated `https://*.trycloudflare.com` URL into `PORTAL_URL` in `App.tsx` (no `usesCleartextTraffic` required).

### Option 2: USB Phone Testing via `adb reverse` (No Tunnel Needed)
Connect your Android phone with **USB Debugging** enabled, run:
```powershell
adb reverse tcp:1998 tcp:1998
adb reverse tcp:1997 tcp:1997
adb reverse tcp:1996 tcp:1996
adb reverse tcp:1999 tcp:1999
```
Then set `PORTAL_URL = 'http://localhost:1998'` in `App.tsx` (Android WebView treats `http://localhost` as a Secure Context so Camera and GPS work over USB).
