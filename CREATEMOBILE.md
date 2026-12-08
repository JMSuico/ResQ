# ResQTrack Mobile WebView App Guide (`CREATEMOBILE.md`)

Step-by-step guide to creating, configuring, running, and building a **React Native WebView** mobile app (Expo + `react-native-webview`) that wraps the ResQTrack web portals (`:1998` Civilian, `:1997` Responders, or `:1996` Admin).

---

## 1. Which Folder to Open

1. Open **PowerShell** (or **VS Code Terminal**) at the **parent Desktop folder** so the mobile app sits cleanly alongside the web/backend repository (not inside `Project system ENGINE`):
   ```powershell
   cd "C:\Users\provu\Desktop"
   ```
2. After Step 2 creates `ResQTrackMobile`, open this folder in VS Code / Antigravity / terminal:
   ```text
   C:\Users\provu\Desktop\ResQTrackMobile
   ```

---

## 2. Create the React Native (Expo) Project & Install WebView

Run these commands inside `C:\Users\provu\Desktop`:

```powershell
# 1. Create a TypeScript Expo project
npx create-expo-app@latest ResQTrackMobile --template blank-typescript

# 2. Enter the new mobile project folder
cd "C:\Users\provu\Desktop\ResQTrackMobile"

# 3. Install WebView + Camera & GPS permission packages
npx expo install react-native-webview expo-camera expo-location
```

---

## 3. Find Your PC's LAN IP (For Local Testing on a Real Phone)

Your phone cannot reach `localhost` on your PC. Find your PC's Wi-Fi IPv4 address (for example `192.168.1.100`):

```powershell
ipconfig
```

Look for **IPv4 Address** under your active Wi-Fi adapter. Use that IP with your target ResQTrack portal port:
- Civilian Portal: `http://<YOUR_PC_IP>:1998`
- Responders Portal (RHU / FIRE / PNP): `http://<YOUR_PC_IP>:1997`
- Admin Command Portal: `http://<YOUR_PC_IP>:1996/admin/login`

Make sure ResQTrack Docker containers are running first from `C:\Users\provu\Desktop\INCIDENT AI SYSTEM DETECTION`:

```powershell
cd "C:\Users\provu\Desktop\INCIDENT AI SYSTEM DETECTION"
docker compose up -d
```

---

## 4. Configure Camera & GPS Permissions (`app.json`)

Open `C:\Users\provu\Desktop\ResQTrackMobile\app.json` and add `plugins` and `android` permissions inside `"expo"`:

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

Open `C:\Users\provu\Desktop\ResQTrackMobile\App.tsx` and replace its contents with:

```tsx
import { useEffect } from 'react';
import { SafeAreaView, StatusBar, StyleSheet } from 'react-native';
import { WebView } from 'react-native-webview';
import { Camera } from 'expo-camera';
import * as Location from 'expo-location';

// Replace with your PC LAN IP (dev) or HTTPS domain (production)
const PORTAL_URL = 'http://192.168.1.100:1998';

export default function App() {
  useEffect(() => {
    void Camera.requestCameraPermissionsAsync();
    void Location.requestForegroundPermissionsAsync();
  }, []);

  return (
    <SafeAreaView style={styles.container}>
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
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F7F1EA' }
});
```

---

## 6. Run & Build Commands

Run all commands inside `C:\Users\provu\Desktop\ResQTrackMobile`:

### A. Test Live on Phone (Expo Go) or Emulator
```powershell
cd "C:\Users\provu\Desktop\ResQTrackMobile"
npx expo start
```
Scan the QR code with **Expo Go** on Android/iOS (phone must be on the same Wi-Fi as your PC).

### B. Build Installable Android APK via EAS Cloud Build
```powershell
cd "C:\Users\provu\Desktop\ResQTrackMobile"
npm install -g eas-cli
eas login
eas build:configure
eas build -p android --profile preview
```

### C. Build Android APK Locally (Requires Android Studio / JDK / Android SDK)
```powershell
cd "C:\Users\provu\Desktop\ResQTrackMobile"
npx expo prebuild --platform android
cd android
.\gradlew assembleRelease
```

The built APK will be located at:
```text
C:\Users\provu\Desktop\ResQTrackMobile\android\app\build\outputs\apk\release\app-release.apk
```
